// SV-8: the `starting_plugins` start-up step (server.md; migrations.md
// "Upgrade" step 4). The plugin list built from the first-party plugins, the
// runtime's permission files for every role and `installSkills` written only
// when they changed, and the session reconciler as the scheduler job and the
// R8 recovery hook.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { ROLES } from "../../../src/core/permissions/index.js";
import { commitFile, createMemorySecretStore } from "../../helpers/index.js";
import {
  FIXTURES,
  openServerHarness,
  TEST_TIMEOUT_MS,
  USER_TOKEN,
  waitFor,
} from "./harness.js";

const OPTS = { timeout: TEST_TIMEOUT_MS };
const FAKE_PLEXUS =
  "format_version: 5\nmigrations: [0001-initial, 0002-ref-cache-detail, 0003-watch-cache, 0004-quick-sessions, 0005-one-home]\ngit_commits: true\nhost: fake\nruntime: fake\nplugins:\n  - host-fake\n  - runtime-fake\n";

/** @param {string} id @param {"host" | "runtime"} kind */
const agent = (id, kind) => ({
  id,
  interface: kind,
  dir: FIXTURES,
  entry: { node: "agent.js" },
});

const FAKES = [agent("host-fake", "host"), agent("runtime-fake", "runtime")];

/**
 * The runtime fixture's recorded calls.
 * @param {import("./harness.js").ServerHarness} h
 * @param {string} [plugin]
 * @returns {Promise<{ method: string, params: any }[]>}
 */
async function calls(h, plugin = "runtime-fake") {
  const file = path.join(
    h.rootDir,
    "cache",
    "plexus",
    "plugins",
    plugin,
    "calls.jsonl",
  );
  let text = "";
  try {
    text = await fs.readFile(file, "utf8");
  } catch (err) {
    if (/** @type {any} */ (err)?.code !== "ENOENT") throw err;
  }
  return text
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

/** @param {import("./harness.js").ServerHarness} h @param {string} key */
const stateRow = (h, key) =>
  h.db(
    (db) =>
      /** @type {any} */ (
        db
          .prepare("SELECT * FROM plugin_state WHERE plugin = ? AND key = ?")
          .get("runtime-fake", key)
      ) ?? null,
  );

/**
 * Calls a command over HTTP as the user.
 * @param {number} port @param {string} name @param {Record<string, unknown>} args
 */
async function call(port, name, args) {
  const res = await fetch(`http://127.0.0.1:${port}/api/cmd/${name}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${USER_TOKEN}`,
      "X-Plexus-Client": "other",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
  });
  return /** @type {any} */ (await res.json());
}

test(
  "plan:SV-8-1 with no options.plugins the server starts the first-party plugins plexus.yaml enables",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await commitFile(
      h.configDir,
      "plexus.yaml",
      "format_version: 5\nmigrations: [0001-initial, 0002-ref-cache-detail, 0003-watch-cache, 0004-quick-sessions, 0005-one-home]\ngit_commits: true\nhost: orca\nplugins:\n  - host-orca\n  - host-claude-code\n",
      "seed plugins",
    );
    const server = await h.start({ secrets: createMemorySecretStore() });
    const states = Object.fromEntries(
      server.supervisor.list().map((/** @type {any} */ p) => [p.id, p.state]),
    );
    for (const id of [
      "host-orca",
      "host-claude-code",
      "runtime-claude-code",
      "integration-github",
      "integration-jira",
      "integration-confluence",
      "integration-slack",
    ]) {
      assert.ok(id in states, `${id} is a known plugin`);
    }
    assert.equal(states["host-orca"], "ready");
    // Listed but not the host `host:` selects.
    assert.equal(states["host-claude-code"], "disabled");
    // Not listed in `plugins:`.
    assert.equal(states["integration-github"], "disabled");
    assert.equal(states["runtime-claude-code"], "disabled");
  },
);

test(
  "plan:SV-8-2 with no plugins: in plexus.yaml no first-party plugin starts",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    const server = await h.start({ secrets: createMemorySecretStore() });
    const list = server.supervisor.list();
    assert.ok(list.length >= 6);
    for (const p of list) assert.equal(p.state, "disabled", p.id);
  },
);

test(
  "plan:SV-8-3 permission files exist for every role after start and are not rewritten on a second start",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await commitFile(h.configDir, "plexus.yaml", FAKE_PLEXUS, "seed");
    const opts = { secrets: createMemorySecretStore(), plugins: FAKES };
    const first = await h.start(opts);
    const files = ROLES.map((role) =>
      h.abs(`.plexus/permissions/runtime-fake/${role}/settings.json`),
    );
    for (const [i, file] of files.entries()) {
      assert.equal(
        await fs.readFile(file, "utf8"),
        `${JSON.stringify({ role: ROLES[i] })}\n`,
      );
    }
    await first.close();
    const old = new Date("2020-01-01T00:00:00Z");
    for (const file of files) await fs.utimes(file, old, old);

    await h.start(opts);
    for (const file of files) {
      assert.equal((await fs.stat(file)).mtimeMs, old.getTime(), file);
    }
    const roles = (await calls(h))
      .filter((c) => c.method === "permissions")
      .map((c) => c.params.role);
    assert.deepEqual(roles.slice(0, ROLES.length).sort(), [...ROLES].sort());
  },
);

test(
  "plan:SV-8-4 installSkills is called once with the resolved skills and not again when unchanged",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await commitFile(h.configDir, "plexus.yaml", FAKE_PLEXUS, "seed");
    const opts = { secrets: createMemorySecretStore(), plugins: FAKES };
    const first = await h.start(opts);
    const installs = (await calls(h)).filter(
      (c) => c.method === "installSkills",
    );
    assert.equal(installs.length, 1);
    const { skills, mcp_command } = installs[0].params;
    assert.deepEqual(mcp_command, ["plexus", "mcp"]);
    const names = skills.map((/** @type {any} */ s) => s.name);
    assert.ok(names.includes("inbox"), names.join(","));
    assert.deepEqual(names, [...names].sort());
    for (const s of skills) {
      assert.equal(s.path, h.abs(`.plexus/cache/skills/${s.name}`));
      assert.match(
        await fs.readFile(path.join(s.path, "SKILL.md"), "utf8"),
        new RegExp(`name: ${s.name}`),
      );
    }
    const row = await stateRow(h, "core.skills");
    assert.match(row?.value ?? "", /^"?[0-9a-f]{64}"?$/);
    await first.close();

    const second = await h.start(opts);
    assert.equal(
      (await calls(h)).filter((c) => c.method === "installSkills").length,
      1,
    );
    await second.close();

    // A changed skill reaches the runtime at the next start.
    await commitFile(
      h.configDir,
      "custom/skills/triage/SKILL.md",
      "---\nname: triage\ndescription: Sort the inbox.\n---\n\n# Triage\n",
      "seed skill",
    );
    await h.start(opts);
    const again = (await calls(h)).filter((c) => c.method === "installSkills");
    assert.equal(again.length, 2);
    assert.ok(
      again[1].params.skills.some(
        (/** @type {any} */ s) => s.name === "triage",
      ),
    );
  },
);

test(
  "plan:SV-8-5 a runtime plugin that fails does not fail the start",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await commitFile(
      h.configDir,
      "plexus.yaml",
      "format_version: 5\nmigrations: [0001-initial, 0002-ref-cache-detail, 0003-watch-cache, 0004-quick-sessions, 0005-one-home]\ngit_commits: true\nhost: fake\nruntime: broken\nplugins:\n  - host-fake\n  - runtime-broken\n",
      "seed",
    );
    const opts = {
      secrets: createMemorySecretStore(),
      plugins: [agent("host-fake", "host"), agent("runtime-broken", "runtime")],
    };
    const server = await h.start(opts);
    assert.equal(server.state(), "running");
    const made = await calls(h, "runtime-broken");
    assert.ok(made.some((c) => c.method === "permissions"));
    assert.ok(made.some((c) => c.method === "installSkills"));
    const row = await h.db((db) =>
      db.prepare("SELECT * FROM plugin_state WHERE key = 'core.skills'").get(),
    );
    assert.equal(row, undefined);
    assert.ok(h.logged.some((l) => /runtime-broken/.test(l.message)));
  },
);

/**
 * A `lost` session on `host-fake` whose host still lists it.
 * @param {import("./harness.js").ServerHarness} h
 * @param {string} id
 */
async function seedLostSession(h, id) {
  await h.db((db) =>
    db
      .prepare(
        `INSERT INTO sessions (id, role, name, host, runtime, host_ref, report_to, credential, token_sha256, state, created_at, started_at, last_seen_at)
         VALUES (?, 'orchestrator', 'orc', 'host-fake', 'runtime-fake', '{"id":"ref-1"}', 'user', 'agent', ?, 'lost', ?, ?, ?)`,
      )
      .run(
        id,
        "a".repeat(64),
        h.clock.nowMs(),
        h.clock.nowMs(),
        h.clock.nowMs(),
      ),
  );
}

/** @param {import("./harness.js").ServerHarness} h @param {string} id */
const sessionState = (h, id) =>
  h.db(
    (db) =>
      /** @type {any} */ (
        db.prepare("SELECT state FROM sessions WHERE id = ?").get(id)
      )?.state,
  );

test(
  "plan:SV-8-6 the recovery hook reconciles sessions at start-up",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await commitFile(h.configDir, "plexus.yaml", FAKE_PLEXUS, "seed");
    const id = "01HZZZZZZZZZZZZZZZZZZZZZZ1";
    await seedLostSession(h, id);
    await h.start({ secrets: createMemorySecretStore(), plugins: FAKES });
    assert.equal(await sessionState(h, id), "live");
  },
);

test(
  "plan:SV-8-7 core:sessions-reconcile is the reconciler's scheduler job",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await commitFile(h.configDir, "plexus.yaml", FAKE_PLEXUS, "seed");
    const server = await h.start({
      secrets: createMemorySecretStore(),
      plugins: FAKES,
      // Only the job: the recovery hook does nothing here.
      recovery: { reconcile: () => {} },
    });
    const id = "01HZZZZZZZZZZZZZZZZZZZZZZ2";
    await seedLostSession(h, id);
    const res = await call(server.port, "schedule.run", {
      id: "core:sessions-reconcile",
    });
    // The scheduler may already be running the job from its startup pass.
    assert.ok(
      res.ok === true || res.error?.code === "conflict",
      JSON.stringify(res),
    );
    await waitFor(
      async () => (await sessionState(h, id)) === "live",
      "the reconcile job",
    );
  },
);

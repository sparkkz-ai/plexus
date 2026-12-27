// SV-7 server assembly: the running server uses every merged module. Each
// test starts the real server on temporary folders at 127.0.0.1 port 0 and
// calls commands over HTTP with the test credential source.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { knownSecrets } from "../../src/core/secrets/index.js";
import {
  openServerHarness,
  pluginDef,
  TEST_TIMEOUT_MS,
  USER_TOKEN,
} from "../core/server/harness.js";
import { commitFile } from "../helpers/index.js";

const OPTS = { timeout: TEST_TIMEOUT_MS };
const FIXTURES = fileURLToPath(new URL("./fixtures/", import.meta.url));
const BRIEF = "# Brief\n\n## Goal\n\nUpdate the lockfile.\n";

/**
 * Calls a command over HTTP as the user.
 * @param {number} port
 * @param {string} name
 * @param {Record<string, unknown>} [args]
 * @returns {Promise<{ ok: boolean, result?: any, error?: any }>}
 */
async function call(port, name, args = {}) {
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

/**
 * Calls a command and asserts it succeeded.
 * @param {number} port
 * @param {string} name
 * @param {Record<string, unknown>} [args]
 */
async function ok(port, name, args = {}) {
  const body = await call(port, name, args);
  assert.equal(body.ok, true, `${name}: ${JSON.stringify(body)}`);
  return body.result;
}

/** A secret store in memory, with the shape of SV-3's. */
function memorySecrets(initial = {}) {
  /** @type {Map<string, string>} */
  const values = new Map(Object.entries(initial));
  return {
    backend: /** @type {const} */ ("env"),
    async get(/** @type {string} */ account) {
      return values.get(account) ?? null;
    },
    async set(/** @type {string} */ account, /** @type {string} */ value) {
      values.set(account, value);
    },
    async delete(/** @type {string} */ account) {
      values.delete(account);
    },
    async has(/** @type {string} */ account) {
      return values.has(account);
    },
    async status(/** @type {string} */ account) {
      return {
        present: values.has(account),
        backend: /** @type {const} */ ("env"),
      };
    },
  };
}

/**
 * An integration plugin of the assembly fixture.
 * @param {string} id
 * @param {string[]} [secrets]
 */
function integration(id, secrets) {
  return {
    id,
    interface: /** @type {const} */ ("integration"),
    dir: FIXTURES,
    entry: { node: "integration.js" },
    ...(secrets ? { secrets } : {}),
  };
}

test("plan:SV-7-1 job and run commands answer with data", OPTS, async (t) => {
  const h = await openServerHarness(t);
  const server = await h.start({ secrets: memorySecrets() });
  const list = await ok(server.port, "job.list");
  assert.deepEqual(
    list.items.map((/** @type {any} */ j) => j.id),
    ["node22"],
  );
  const board = await ok(server.port, "board.show");
  assert.ok(board);
  const created = await ok(server.port, "run.create", {
    job: "node22",
    brief: BRIEF,
  });
  assert.equal(created.run, "1");
  const runs = await ok(server.port, "run.list", { job: "node22" });
  assert.equal(runs.items.length, 1);
  const reminders = await ok(server.port, "reminder.list");
  assert.ok(Array.isArray(reminders.items));
});

test("plan:SV-7-2 job types come from the layer resolver", OPTS, async (t) => {
  const h = await openServerHarness(t);
  await commitFile(
    h.configDir,
    "custom/job-types/bug.yaml",
    "name: bug\ntitle: Bug\nsections:\n  - name: Repro\n    mode: replace\n",
    "seed job type",
  );
  const server = await h.start({ secrets: memorySecrets() });
  const { types } = await ok(server.port, "jobType.list");
  const byName = Object.fromEntries(
    types.map((/** @type {any} */ x) => [x.name, x]),
  );
  assert.equal(byName.task.layer, "core");
  assert.equal(byName.bug.layer, "user");
  assert.ok(byName.bug.sections.includes("Repro"));
  await ok(server.port, "job.create", {
    id: "fix-it",
    title: "Fix it",
    type: "bug",
  });
  const job = await ok(server.port, "job.show", { id: "fix-it" });
  assert.equal(job.type, "bug");
});

test(
  "plan:SV-7-3 inbox commands answer and accept creates a job",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    // An installed package that declares the agent-run source pack/digest.
    await h.put(
      ".plexus/packages/pack/plexus-extension.yaml",
      [
        "id: pack",
        "version: 1.0.0",
        "requires:",
        '  plexus: "*"',
        "schedules:",
        "  - id: digest",
        "    role: poll",
        "    skill: inbox",
        "    prompt: Digest.",
        "    interval: 1h",
        "",
      ].join("\n"),
    );
    await commitFile(
      h.configDir,
      "plexus.yaml",
      "format_version: 5\nmigrations: [0001-initial, 0002-ref-cache-detail, 0003-watch-cache, 0004-quick-sessions, 0005-one-home]\ngit_commits: true\npackages:\n  - id: pack\n",
      "seed packages",
    );
    const server = await h.start({ secrets: memorySecrets() });
    const empty = await ok(server.port, "inbox.list");
    assert.deepEqual(empty.items, []);
    const added = await ok(server.port, "inbox.add", {
      source: "pack/digest",
      key: "k1",
      title: "Look at this",
      refs: [{ system: "github", kind: "issue", id: "o/r#1", role: "related" }],
    });
    const item = added.item;
    const accepted = await ok(server.port, "inbox.accept", {
      id: item.id,
      create: { id: "look-at-this" },
    });
    assert.equal(accepted.job.id, "look-at-this");
    assert.equal(accepted.job.title, "Look at this");
    assert.equal(accepted.job.refs[0].role, "primary");
    const job = await ok(server.port, "job.show", { id: "look-at-this" });
    assert.equal(job.id, "look-at-this");
  },
);

test(
  "plan:BD1-types core ships ticket, fyi, alert and review, and inbox.accept creates them",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await h.put(
      ".plexus/packages/pack/plexus-extension.yaml",
      'id: pack\nversion: 1.0.0\nrequires:\n  plexus: "*"\nschedules:\n  - id: digest\n    role: poll\n    skill: inbox\n    prompt: Digest.\n    interval: 1h\n',
    );
    await commitFile(
      h.configDir,
      "plexus.yaml",
      "format_version: 5\nmigrations: [0001-initial, 0002-ref-cache-detail, 0003-watch-cache, 0004-quick-sessions, 0005-one-home]\ngit_commits: true\npackages:\n  - id: pack\n",
      "seed packages",
    );
    const server = await h.start({ secrets: memorySecrets() });
    const { types } = await ok(server.port, "jobType.list");
    const byName = Object.fromEntries(
      types.map((/** @type {any} */ x) => [x.name, x]),
    );
    for (const name of ["task", "ticket", "fyi", "alert", "review"]) {
      assert.equal(byName[name]?.layer, "core", name);
    }
    assert.ok(byName.alert.sections.includes("Investigation"));
    assert.ok(byName.review.sections.includes("Report"));
    for (const type of ["ticket", "fyi", "alert", "review"]) {
      const { item } = await ok(server.port, "inbox.add", {
        source: "pack/digest",
        key: `k-${type}`,
        title: `A ${type}`,
      });
      const accepted = await ok(server.port, "inbox.accept", {
        id: item.id,
        create: { id: `a-${type}`, type },
      });
      assert.equal(accepted.job.type, type);
      const job = await ok(server.port, "job.show", { id: `a-${type}` });
      assert.equal(job.type, type);
    }
  },
);

test("plan:SV-7-4 secret commands use the secret store", OPTS, async (t) => {
  const h = await openServerHarness(t);
  const secrets = memorySecrets();
  const server = await h.start({ secrets });
  await ok(server.port, "secret.set", { name: "jira_token", value: "v-1" });
  assert.equal(await secrets.get("secret:jira_token"), "v-1");
  const listed = await ok(server.port, "secret.list");
  assert.ok(Array.isArray(listed.secrets));
});

test(
  "plan:SV-7-5 a plugin receives its secret from the secret store",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    const server = await h.start({
      secrets: memorySecrets({ "secret:github_token": "tok-123" }),
      plugins: [integration("integration-github", ["github_token"])],
    });
    const { plugins } = await ok(server.port, "plugin.list");
    assert.equal(plugins[0].state, "ready");
  },
);

test("plan:SV-7-6 schedule commands use the scheduler", OPTS, async (t) => {
  const h = await openServerHarness(t);
  const server = await h.start({ secrets: memorySecrets() });
  const listed = await ok(server.port, "schedule.list");
  const ids = listed.schedules.map((/** @type {any} */ e) => e.id);
  assert.ok(ids.includes("core:archive"), JSON.stringify(ids));
});

test(
  "plan:SV-7-7 outbox and policy commands answer with data",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    const server = await h.start({
      secrets: memorySecrets(),
      plugins: [pluginDef("integration-good")],
    });
    const outbox = await ok(server.port, "outbox.list");
    assert.deepEqual(outbox.items, []);
    const policy = await ok(server.port, "policy.show");
    assert.deepEqual(
      policy.outlets.map((/** @type {any} */ o) => o.outlet),
      ["good"],
    );
  },
);

test("plan:SV-7-8 session commands are wired", OPTS, async (t) => {
  const h = await openServerHarness(t);
  const server = await h.start({ secrets: memorySecrets() });
  const body = await call(server.port, "session.register", {
    role: "poll",
    env: {},
  });
  assert.equal(body.ok, false);
  assert.equal(body.error.code, "usage");
});

test(
  "plan:SV-7-9 ref.get reaches integration-github by its real id",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    const server = await h.start({
      secrets: memorySecrets({ "secret:github_token": "tok-123" }),
      plugins: [integration("integration-github", ["github_token"])],
    });
    const ref = {
      system: "github",
      kind: "issue",
      id: "o/r#7",
      role: "related",
    };
    const { items } = await ok(server.port, "ref.get", { refs: [ref] });
    assert.equal(items[0].error, null);
    assert.equal(items[0].title, "Title of o/r#7");
    assert.equal(items[0].url, "https://example.test/issue/o/r#7");
  },
);

test(
  "plan:SV-7-10 recovery hooks run at start-up in spec order",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    const first = await h.start({ secrets: memorySecrets() });
    await ok(first.port, "run.create", { job: "node22", brief: BRIEF });
    await first.close();
    const firstSeq = await h.db((db) =>
      Number(
        /** @type {any} */ (
          db.prepare("SELECT COALESCE(MAX(seq), 0) AS n FROM events").get()
        ).n,
      ),
    );

    const rel = "jobs/node22/runs/1/run.json";
    const record = JSON.parse(/** @type {string} */ (await h.read(rel)));
    await commitFile(
      h.dataDir,
      rel,
      `${JSON.stringify(
        {
          ...record,
          status: "running",
          session: "01JQ0000000000000000000000",
          placement: { kind: "folder", path: path.join(h.rootDir, "work") },
          started: "2027-03-03T10:02:40+00:00",
        },
        null,
        2,
      )}\n`,
      "a run left running",
    );
    // The first server's scheduler wrote the entry's row.
    const since = Date.parse("2027-03-03T09:58:00Z");
    await h.db((db) =>
      db
        .prepare(
          "UPDATE schedules SET running_since = ?, last_started_at = ? WHERE id = ?",
        )
        .run(since, since, "core:size-report"),
    );
    // An action left in `sending` (R4).
    const action = "01JQ0000000000000000000001";
    await h.db((db) =>
      db
        .prepare(
          `INSERT INTO actions (id, integration, action, target, content, summary, state,
             content_sha256, drafted_by, created_at, updated_at, submitted_at, approval)
           VALUES (?, 'good', 'comment', '{}', '{}', 'Hi', 'sending', ?, 'user', ?, ?, ?, ?)`,
        )
        .run(
          action,
          "a".repeat(64),
          since,
          since,
          since,
          JSON.stringify({ by: "user", via: "tray", at: since }),
        ),
    );

    const second = await h.start({ secrets: memorySecrets() });
    await second.close();
    const events = await h.db(
      (db) =>
        /** @type {{ type: string }[]} */ (
          db
            .prepare(
              "SELECT type FROM events WHERE seq > ? AND (type IN ('action.state', 'run.status') OR (type = 'schedule.run' AND json_extract(data, '$.entry') = 'core:size-report')) ORDER BY seq",
            )
            .all(firstSeq)
        ),
    );
    assert.deepEqual(
      events.map((e) => e.type),
      ["action.state", "schedule.run", "run.status"],
    );
    const after = JSON.parse(/** @type {string} */ (await h.read(rel)));
    assert.equal(after.status, "abandoned");
    const sent = await h.db(
      (db) =>
        /** @type {{ state: string, error: string }} */ (
          db
            .prepare("SELECT state, error FROM actions WHERE id = ?")
            .get(action)
        ),
    );
    assert.equal(sent.state, "failed");
    assert.equal(JSON.parse(sent.error).code, "interrupted");
  },
);

test(
  "plan:SV-7-11 SCR-044 plugin.disable persists across a restart",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await commitFile(
      h.configDir,
      "plexus.yaml",
      "format_version: 5\nmigrations: [0001-initial, 0002-ref-cache-detail, 0003-watch-cache, 0004-quick-sessions, 0005-one-home]\ngit_commits: true\nplugins:\n  - integration-good\n",
      "seed plugins",
    );
    const plugins = [pluginDef("integration-good")];
    const first = await h.start({ secrets: memorySecrets(), plugins });
    const disabled = await ok(first.port, "plugin.disable", {
      id: "integration-good",
    });
    assert.equal(disabled.state, "disabled");
    await first.close();
    const yaml = /** @type {string} */ (
      await h.read("plexus.yaml", h.configDir)
    );
    assert.doesNotMatch(yaml, /integration-good/);
    assert.equal(await h.status(h.configDir), "");

    const second = await h.start({ secrets: memorySecrets(), plugins });
    const listed = await ok(second.port, "plugin.list");
    assert.equal(listed.plugins[0].state, "disabled");
    const enabled = await ok(second.port, "plugin.enable", {
      id: "integration-good",
    });
    assert.equal(enabled.state, "ready");
    await second.close();
    const again = /** @type {string} */ (
      await h.read("plexus.yaml", h.configDir)
    );
    assert.match(again, /- integration-good/);
    assert.equal(await h.status(h.configDir), "");

    const third = await h.start({ secrets: memorySecrets(), plugins });
    const relisted = await ok(third.port, "plugin.list");
    assert.equal(relisted.plugins[0].state, "ready");
  },
);

test(
  "plan:SV-7-12 the server log redacts known secret values",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    knownSecrets.add("sv7-leaky-value");
    const server = await h.start({
      secrets: memorySecrets(),
      handlers: {
        "job.list": () => {
          throw new Error("boom sv7-leaky-value");
        },
      },
    });
    const body = await call(server.port, "job.list");
    assert.equal(body.ok, false);
    const lines = h.logged.map((l) => l.message).join("\n");
    assert.match(lines, /boom \[redacted\]/);
    assert.doesNotMatch(lines, /sv7-leaky-value/);
  },
);

test(
  "plan:SV-7-13 session.start writes the runtime's permission files",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await commitFile(
      h.configDir,
      "plexus.yaml",
      "format_version: 5\nmigrations: [0001-initial, 0002-ref-cache-detail, 0003-watch-cache, 0004-quick-sessions, 0005-one-home]\ngit_commits: true\nhost: fake\nruntime: fake\nplugins:\n  - host-fake\n  - runtime-fake\n",
      "seed host and runtime",
    );
    /** @param {string} id @param {"host" | "runtime"} kind */
    const agent = (id, kind) => ({
      id,
      interface: kind,
      dir: FIXTURES,
      entry: { node: "agent.js" },
    });
    const server = await h.start({
      secrets: memorySecrets(),
      plugins: [agent("host-fake", "host"), agent("runtime-fake", "runtime")],
    });
    const started = await ok(server.port, "session.start", {
      role: "job_orchestrator",
      job: "node22",
      placement: { kind: "folder", path: path.join(h.rootDir, "work") },
    });
    assert.equal(started.session.state, "starting");
    assert.equal(
      await h.read(
        ".plexus/permissions/runtime-fake/job_orchestrator/settings.json",
      ),
      '{"role":"x"}\n',
    );
  },
);

test(
  "plan:SV-7-14 auth.whoami shows the session's times in settings.timezone",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await commitFile(
      h.configDir,
      "plexus.yaml",
      "format_version: 5\nmigrations: [0001-initial, 0002-ref-cache-detail, 0003-watch-cache, 0004-quick-sessions, 0005-one-home]\ngit_commits: true\nhost: fake\nruntime: fake\nplugins:\n  - host-fake\n  - runtime-fake\n",
      "seed host and runtime",
    );
    await commitFile(
      h.configDir,
      "config/settings.yaml",
      "timezone: Pacific/Auckland\n",
      "seed timezone",
    );
    /** @param {string} id @param {"host" | "runtime"} kind */
    const agent = (id, kind) => ({
      id,
      interface: kind,
      dir: FIXTURES,
      entry: { node: "agent.js" },
    });
    // The real credential source, so the session's own token authenticates.
    const server = await h.start({
      credentials: undefined,
      secrets: memorySecrets({ "user-token": USER_TOKEN }),
      plugins: [agent("host-fake", "host"), agent("runtime-fake", "runtime")],
    });
    const started = await ok(server.port, "session.start", {
      role: "job_orchestrator",
      job: "node22",
      placement: { kind: "folder", path: path.join(h.rootDir, "work") },
    });
    assert.match(started.session.started, /\+1[23]:00$/);
    const spawn = JSON.parse(
      await fs.readFile(
        path.join(
          h.rootDir,
          "cache",
          "plexus",
          "plugins",
          "host-fake",
          "spawn.json",
        ),
        "utf8",
      ),
    );
    const res = await fetch(
      `http://127.0.0.1:${server.port}/api/cmd/auth.whoami`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${spawn.env.PLEXUS_TOKEN}`,
          "X-Plexus-Client": "other",
          "Content-Type": "application/json",
        },
        body: "{}",
      },
    );
    const who = /** @type {any} */ (await res.json());
    assert.equal(who.ok, true, JSON.stringify(who));
    assert.equal(who.result.session.started, started.session.started);
  },
);

test(
  "plan:WT-1-fragments role.show includes the selected host's and runtime's first-party fragments",
  OPTS,
  async (t) => {
    for (const [host, other] of [
      ["orca", "Claude Code"],
      ["claude-code", "Orca"],
    ]) {
      const h = await openServerHarness(t);
      await commitFile(
        h.configDir,
        "plexus.yaml",
        // Both hosts enabled for orca; no `plugins:` at all for claude-code,
        // where the selected host and runtime still count.
        `format_version: 5\nmigrations: [0001-initial, 0002-ref-cache-detail, 0003-watch-cache, 0004-quick-sessions, 0005-one-home]\ngit_commits: true\nhost: ${host}\nruntime: claude-code\n${host === "orca" ? "plugins:\n  - host-orca\n  - host-claude-code\n  - runtime-claude-code\n" : ""}`,
        "seed host and runtime",
      );
      const server = await h.start({ secrets: memorySecrets(), plugins: [] });
      const worker = await ok(server.port, "role.show", { role: "worker" });
      const name = host === "orca" ? "Orca" : "Claude Code";
      assert.match(worker.text, new RegExp(`^## Host: ${name}$`, "m"));
      assert.doesNotMatch(worker.text, new RegExp(`^## Host: ${other}$`, "m"));
      assert.match(worker.text, /^## Runtime: Claude Code$/m);
      if (host === "orca") {
        assert.match(worker.text, /plexus session register --role worker/);
      }
      const orch = await ok(server.port, "role.show", {
        role: "orchestrator",
      });
      assert.match(orch.text, new RegExp(`^## Host: ${name}$`, "m"));
    }
  },
);

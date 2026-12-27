// FU-17: the runtime's agent files (permission files and skills) are
// regenerated in a running server after `host.use`, `package.add`,
// `package.remove`, `plugin.enable` and (MCP-4) an applied proposal that
// changes `agent_mcp` (runtime.md 4.3 and 5), and
// `host.status` reports the host plugin's manifest `whoami_env`.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import YAML from "yaml";
import { activePackages } from "../../../src/core/assembler/assembly.js";
import {
  corePolicy,
  PROFILES,
  profileRole,
  ROLES,
} from "../../../src/core/permissions/index.js";
import { createTestCredentialSource } from "../../../src/core/registry/credentials.js";
import { FIRST_PARTY_DIR } from "../../../src/core/server/plugins.js";
import { commitFile, createMemorySecretStore } from "../../helpers/index.js";
import {
  FIXTURES,
  openServerHarness,
  TEST_TIMEOUT_MS,
  USER_TOKEN,
} from "./harness.js";

const OPTS = { timeout: TEST_TIMEOUT_MS };

/** @param {string} id @param {"host" | "runtime" | "integration"} kind */
const agent = (id, kind) => ({
  id,
  interface: kind,
  dir: FIXTURES,
  entry: { node: "agent.js" },
});

/**
 * @param {string} host @param {string} runtime @param {string[]} plugins
 */
const plexusYaml = (host, runtime, plugins) =>
  `format_version: 5\nmigrations: [0001-initial, 0002-ref-cache-detail, 0003-watch-cache, 0004-quick-sessions, 0005-one-home]\ngit_commits: true\nhost: ${host}\nruntime: ${runtime}\nplugins:\n${plugins
    .map((p) => `  - ${p}\n`)
    .join("")}`;

/**
 * The calls a fixture plugin recorded, by method.
 * @param {import("./harness.js").ServerHarness} h
 * @param {string} plugin @param {string} method
 * @returns {Promise<any[]>}
 */
async function calls(h, plugin, method) {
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
    .map((l) => JSON.parse(l))
    .filter((c) => c.method === method)
    .map((c) => c.params);
}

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

/**
 * Writes a package with one deny rule and one skill, and adds it through
 * `package.inspect` and `package.add`.
 * @param {import("./harness.js").ServerHarness} h @param {number} port
 */
async function addPackage(h, port) {
  const dir = path.join(h.rootDir, "team-rules");
  await fs.mkdir(path.join(dir, "skills", "notes"), { recursive: true });
  await fs.writeFile(
    path.join(dir, "plexus-extension.yaml"),
    [
      "id: team-rules",
      "version: 1.0.0",
      "requires:",
      '  plexus: ">=0.0.0"',
      "skills: [skills/notes]",
      "agent_policy:",
      "  - action: { shell: [gh, pr, merge] }",
      "    effect: deny",
      "",
    ].join("\n"),
  );
  await fs.writeFile(
    path.join(dir, "skills", "notes", "SKILL.md"),
    "---\nname: notes\ndescription: Write notes.\n---\n\n# Notes\n",
  );
  const plan = await call(port, "package.inspect", { source: dir });
  assert.equal(plan.ok, true, JSON.stringify(plan));
  const added = await call(port, "package.add", {
    source: dir,
    confirm: plan.result.plan_sha256,
  });
  assert.equal(added.ok, true, JSON.stringify(added));
}

/** @param {import("./harness.js").ServerHarness} h */
const workerFile = (h) =>
  fs.readFile(
    h.abs(".plexus/permissions/runtime-policy/worker/settings.json"),
    "utf8",
  );

const POLICY_PLEXUS = plexusYaml("fake", "policy", [
  "host-fake",
  "runtime-policy",
]);
const POLICY_PLUGINS = [
  agent("host-fake", "host"),
  agent("runtime-policy", "runtime"),
];

test(
  "plan:FU-17-1 host.use regenerates the agent files once and the new host counts as selected",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await commitFile(
      h.configDir,
      "plexus.yaml",
      plexusYaml("fake", "fake", ["host-fake", "host-other", "runtime-fake"]),
      "seed",
    );
    const server = await h.start({
      secrets: createMemorySecretStore(),
      plugins: [
        agent("host-fake", "host"),
        agent("host-other", "host"),
        agent("runtime-fake", "runtime"),
      ],
    });
    const before = await calls(h, "runtime-fake", "permissions");
    assert.equal(before.length, PROFILES.length);

    const res = await call(server.port, "host.use", { name: "other" });
    assert.equal(res.ok, true, JSON.stringify(res));
    const after = await calls(h, "runtime-fake", "permissions");
    assert.equal(after.length, 2 * PROFILES.length);
    assert.deepEqual(
      after
        .slice(PROFILES.length)
        .map((p) => p.role)
        .sort(),
      PROFILES.map(profileRole).sort(),
    );

    const disable = await call(server.port, "plugin.disable", {
      id: "host-other",
    });
    assert.equal(disable.ok, false, JSON.stringify(disable));
    assert.equal(disable.error.code, "conflict");
  },
);

test(
  "behaviour:DR-13 doctor in a running server names the agent files the runtime refused",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await commitFile(
      h.configDir,
      "plexus.yaml",
      plexusYaml("fake", "broken", ["host-fake", "runtime-broken"]),
      "seed",
    );
    const server = await h.start({
      secrets: createMemorySecretStore(),
      plugins: [agent("host-fake", "host"), agent("runtime-broken", "runtime")],
    });
    const res = await call(server.port, "doctor.run", {
      only: ["plugin_state"],
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    const messages = res.result.findings.map(
      (/** @type {any} */ f) => f.message,
    );
    assert.ok(
      messages.includes(
        "runtime-broken: installing skills failed: unavailable: broken",
      ),
      messages.join("\n"),
    );
  },
);

test(
  "plan:FU-17-2 package.add regenerates the agent files once and the permission files take the package's policy",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await commitFile(h.configDir, "plexus.yaml", POLICY_PLEXUS, "seed");
    const server = await h.start({
      secrets: createMemorySecretStore(),
      plugins: POLICY_PLUGINS,
    });
    const first = await workerFile(h);
    assert.doesNotMatch(first, /"merge"/);

    await addPackage(h, server.port);
    const perms = await calls(h, "runtime-policy", "permissions");
    assert.equal(perms.length, 2 * PROFILES.length);
    assert.match(await workerFile(h), /"gh","pr","merge"/);
    const installs = await calls(h, "runtime-policy", "installSkills");
    assert.equal(installs.length, 2);
    assert.ok(
      installs[1].skills.some((/** @type {any} */ s) => s.name === "notes"),
    );
  },
);

test(
  "plan:FU-17-3 package.remove regenerates the agent files once and the package's policy leaves the permission files",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await commitFile(h.configDir, "plexus.yaml", POLICY_PLEXUS, "seed");
    const server = await h.start({
      secrets: createMemorySecretStore(),
      plugins: POLICY_PLUGINS,
    });
    await addPackage(h, server.port);
    assert.match(await workerFile(h), /"merge"/);

    const res = await call(server.port, "package.remove", {
      id: "team-rules",
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    const perms = await calls(h, "runtime-policy", "permissions");
    assert.equal(perms.length, 3 * PROFILES.length);
    assert.doesNotMatch(await workerFile(h), /"merge"/);
    const installs = await calls(h, "runtime-policy", "installSkills");
    assert.equal(installs.length, 3);
    assert.ok(
      !installs[2].skills.some((/** @type {any} */ s) => s.name === "notes"),
    );
  },
);

test(
  "plan:FU-17-4 plugin.enable regenerates the agent files once",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await commitFile(
      h.configDir,
      "plexus.yaml",
      plexusYaml("fake", "fake", ["host-fake"]),
      "seed",
    );
    const server = await h.start({
      secrets: createMemorySecretStore(),
      plugins: [agent("host-fake", "host"), agent("runtime-fake", "runtime")],
    });
    assert.equal((await calls(h, "runtime-fake", "permissions")).length, 0);

    const res = await call(server.port, "plugin.enable", {
      id: "runtime-fake",
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    const perms = await calls(h, "runtime-fake", "permissions");
    assert.equal(perms.length, PROFILES.length);
    for (const role of ROLES) {
      assert.equal(
        await fs.readFile(
          h.abs(`.plexus/permissions/runtime-fake/${role}/settings.json`),
          "utf8",
        ),
        `${JSON.stringify({ role })}\n`,
      );
    }
  },
);

test(
  "plan:FU-17-5 host.status reports the host plugin's manifest whoami_env",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await commitFile(
      h.configDir,
      "plexus.yaml",
      plexusYaml("orca", "claude-code", ["host-orca"]),
      "seed",
    );
    const manifest = YAML.parse(
      await fs.readFile(
        path.join(FIRST_PARTY_DIR, "host-orca", "plexus-extension.yaml"),
        "utf8",
      ),
    );
    const expected = manifest.plugins[0].whoami_env;
    assert.ok(expected.length > 0);
    const server = await h.start({ secrets: createMemorySecretStore() });
    const res = await call(server.port, "host.status", {});
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.deepEqual(res.result.capabilities.whoami_env, expected);
  },
);

const GH_PLEXUS = plexusYaml("fake", "policy", [
  "host-fake",
  "runtime-policy",
  "integration-github",
]);

test(
  "iter:first-party-policy-1 an enabled first-party plugin's agent_policy reaches the worker permission files",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await commitFile(h.configDir, "plexus.yaml", GH_PLEXUS, "seed");
    await h.start({
      secrets: createMemorySecretStore(),
      plugins: POLICY_PLUGINS,
    });
    const worker = JSON.parse(await workerFile(h));
    const shells = worker.policy
      .filter((/** @type {any} */ r) => r.action?.shell?.[0] === "gh")
      .map((/** @type {any} */ r) => r.action.shell.join(" "));
    assert.equal(shells.length, 15, JSON.stringify(shells));
    const effect = (/** @type {string} */ cmd) =>
      worker.policy.find(
        (/** @type {any} */ r) => r.action?.shell?.join(" ") === cmd,
      )?.effect;
    assert.equal(effect("gh pr create"), "allow");
    assert.equal(effect("gh pr merge"), "deny");
  },
);

test(
  "iter:first-party-policy-2 a first-party plugin that is not enabled adds no agent_policy",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await commitFile(h.configDir, "plexus.yaml", POLICY_PLEXUS, "seed");
    await h.start({
      secrets: createMemorySecretStore(),
      plugins: POLICY_PLUGINS,
    });
    assert.doesNotMatch(await workerFile(h), /"gh"/);
  },
);

test("iter:first-party-policy-3 a package that is both first-party and installed counts once", () => {
  const rule = { action: { shell: ["gh", "pr", "create"] }, effect: "deny" };
  const first = {
    id: "integration-github",
    dir: "/bundled",
    manifest: { agent_policy: [rule] },
  };
  const installed = [
    {
      id: "integration-github",
      dir: "/installed",
      manifest: { agent_policy: [rule] },
    },
    { id: "team-rules", dir: "/team", manifest: {} },
  ];
  const active = activePackages([first], installed);
  assert.deepEqual(
    active.map((p) => [p.id, p.dir]),
    [
      ["integration-github", "/installed"],
      ["team-rules", "/team"],
    ],
  );
  const policy = corePolicy(
    "worker",
    active.map((p) => ({ id: p.id, agent_policy: p.manifest.agent_policy })),
  );
  assert.equal(
    policy.filter(
      (r) => /** @type {any} */ (r.action).shell?.join(" ") === "gh pr create",
    ).length,
    1,
  );
});

test(
  "plan:MCP-4-15 an applied proposal that changes agent_mcp regenerates the permission files once",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await commitFile(h.configDir, "plexus.yaml", POLICY_PLEXUS, "seed");
    const session = "01JQP00000000000000000MCP4";
    const token = "pxa_test-mcp4-token";
    const at = h.clock.nowMs();
    await h.db((db) =>
      db
        .prepare(
          `INSERT INTO sessions (id, role, job, run, name, host, runtime, host_ref, report_to, credential,
             token_sha256, state, created_at, started_at, last_seen_at)
           VALUES (?, 'job_orchestrator', 'node22', NULL, 'jo', 'host-fake', 'runtime-policy', ?, 'user', 'agent', ?, 'live', ?, ?, ?)`,
        )
        .run(
          session,
          JSON.stringify({ host: "fake", id: "h-jo", name: "jo" }),
          "0".repeat(64),
          at,
          at,
          at,
        ),
    );
    const server = await h.start({
      secrets: createMemorySecretStore(),
      plugins: POLICY_PLUGINS,
      credentials: createTestCredentialSource({
        tokens: new Map([
          [USER_TOKEN, { credential: "user" }],
          [token, { credential: "agent", session, role: "job_orchestrator" }],
        ]),
        sessions: new Map([[session, { state: "live" }]]),
      }),
    });
    assert.doesNotMatch(await workerFile(h), /"stash"/);
    await h.put(
      "jobs/node22/notes/proposals/grant/plexus.yaml",
      `${POLICY_PLEXUS}agent_mcp:\n  worker:\n    stash: {access: write}\n`,
    );
    const res = await fetch(
      `http://127.0.0.1:${server.port}/api/cmd/config.propose`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "X-Plexus-Client": "cli",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "grant",
          reason: "Let workers use Stash",
        }),
      },
    );
    const proposed = /** @type {any} */ (await res.json());
    assert.equal(proposed.ok, true, JSON.stringify(proposed));
    const before = (await calls(h, "runtime-policy", "permissions")).length;
    assert.equal(before, PROFILES.length);

    const applied = await call(server.port, "config.applyProposal", {
      id: proposed.result.id,
      confirm: proposed.result.sha256,
    });
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.equal(
      (await calls(h, "runtime-policy", "permissions")).length,
      2 * PROFILES.length,
    );
    const worker = JSON.parse(await workerFile(h));
    assert.deepEqual(
      worker.policy.filter(
        (/** @type {any} */ r) => r.action.mcp === "stash" && !r.action.tool,
      ),
      [{ action: { mcp: "stash" }, effect: "allow" }],
    );
    const mcpAll = worker.policy.find(
      (/** @type {any} */ r) => r.action.mcp === "*",
    );
    assert.deepEqual(mcpAll.action.except, ["plexus", "stash"]);
  },
);

test(
  "iter:DIRECT-WORK-11 policy.set changes the worker permission file and its instructions together",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await commitFile(h.configDir, "plexus.yaml", GH_PLEXUS, "seed");
    const server = await h.start({
      secrets: createMemorySecretStore(),
      plugins: [...POLICY_PLUGINS, agent("integration-github", "integration")],
    });
    const push = async () =>
      JSON.parse(await workerFile(h))
        .policy.filter(
          (/** @type {any} */ r) => r.action?.shell?.join(" ") === "git push",
        )
        .map((/** @type {any} */ r) => r.effect);
    const text = async () => {
      const res = await call(server.port, "role.show", { role: "worker" });
      assert.equal(res.ok, true, JSON.stringify(res));
      return res.result.text;
    };
    assert.deepEqual(await push(), ["allow"]);
    assert.match(await text(), /- github push: `git push`/);

    const res = await call(server.port, "policy.set", {
      outlet: "github",
      mode: "deny",
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.ok(res.result.outlets[0].directable.includes("push"));
    assert.ok((await push()).every((/** @type {string} */ e) => e === "deny"));
    assert.match(await text(), /## Direct work\n\nNone:/);
  },
);

// SE-1c: the core permission policy and the permission files (plugin
// runtime.md 4).

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createPlugin } from "../../../plugins/runtime-claude-code/src/plugin.js";
import {
  corePolicy,
  createPermissions,
  MCP_COMMAND,
  PLEXUS_COMMAND,
  STATE_KEY,
} from "../../../src/core/permissions/index.js";
import { openStateDb } from "../../../src/core/store/state/index.js";
import {
  createClock,
  createIdGenerator,
  createTempFolders,
} from "../../helpers/index.js";
import { fakeDef, setup } from "../supervisor/harness.js";

const OPTS = { timeout: 60000 };
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROLES = [
  "orchestrator",
  "job_orchestrator",
  "worker",
  "poll",
  "reviewer",
];

/** The rules of the runtime.md 4.1 table, in table order. */
const J = ["jobs/*", "archive/*/*"];
const OWNED = [
  ".git/**",
  ".gitignore",
  ".plexus/**",
  "STATE.md",
  "actions/**",
  "journal/**",
  ...J.flatMap((j) =>
    [
      "job.md",
      "charter.md",
      "history.md",
      "runs/*/brief.md",
      "runs/*/report.md",
      "runs/*/run.json",
    ].map((p) => `${j}/${p}`),
  ),
];
const WORKSPACE = [
  "jobs/*/notes/**",
  "jobs/*/runs/*/work/**",
  "jobs/*/runs/*/attachments/**",
];
const ALL_DENY = [
  { action: { write: "**", folder: "config" }, effect: "deny" },
  ...OWNED.map((p) => ({ action: { write: p }, effect: "deny" })),
  { action: { read: ".plexus/agent.token" }, effect: "deny" },
  { action: { read: "sessions/**", folder: "cache" }, effect: "deny" },
  { action: { read_secret_store: true }, effect: "deny" },
  { action: { shell: ["git", "push"] }, effect: "deny" },
  ...["open", "init", "restore", "uninstall"].map((c) => ({
    action: { shell: ["plexus", c] },
    effect: "deny",
  })),
  { action: { shell: ["plexus", "start", "--break-lock"] }, effect: "deny" },
];
const WORKSPACE_ALLOW = WORKSPACE.map((p) => ({
  action: { write: p },
  effect: "allow",
}));
const MCP_DENY = { action: { mcp: "*", except: ["plexus"] }, effect: "deny" };
const MCP_ASK = { action: { mcp: "*", except: ["plexus"] }, effect: "ask" };

/** @param {any[]} rules @param {string} effect */
const withEffect = (rules, effect) => rules.filter((r) => r.effect === effect);
/** @param {string} text */
const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");
/** @param {string} dir */
const claudeRoot = (dir) =>
  /^[A-Za-z]:/.test(dir)
    ? `//${dir[0].toLowerCase()}${dir.slice(2).replace(/\\/g, "/")}`
    : `/${dir}`;

/**
 * Temporary folders, a state database and the permissions module over the
 * given plugin caller.
 * @param {any} t
 * @param {{ call(id: string, method: string, params?: any): Promise<any> }} plugins
 * @param {{ packages?: any[] }} [o]
 */
async function harness(t, plugins, o = {}) {
  // Not given `t`: the database must close before the folder is removed.
  const folders = await createTempFolders();
  const clock = createClock("2026-01-01T00:00:00.000Z");
  const state = openStateDb({
    dbPath: path.join(folders.dataDir, ".plexus", "state.db"),
    clock,
    idGenerator: createIdGenerator({ clock }),
  });
  t.after(async () => {
    try {
      if (!state.closed) await state.close();
    } finally {
      await folders.cleanup();
    }
  });
  /** @type {{ id: string, method: string, params: any }[]} */
  const calls = [];
  let packages = o.packages ?? [];
  const cacheDir = path.join(folders.rootDir, "cache", "plexus");
  const perms = createPermissions({
    dataDir: folders.dataDir,
    configDir: folders.configDir,
    cacheDir,
    state,
    packages: () => packages,
    plugins: {
      async call(id, method, params) {
        calls.push({ id, method, params: structuredClone(params) });
        return plugins.call(id, method, params);
      },
    },
  });
  /** @param {string} runtime @param {string} role @param {string} [name] */
  const launchDir = (runtime, role, name = "") =>
    path.join(folders.dataDir, ".plexus", "permissions", runtime, role, name);
  /** @param {string} runtime */
  const stateRow = (runtime) => {
    const row = /** @type {any} */ (
      state.db
        .prepare("SELECT value FROM plugin_state WHERE plugin = ? AND key = ?")
        .get(runtime, STATE_KEY)
    );
    return row ? JSON.parse(row.value) : undefined;
  };
  return {
    ...folders,
    cacheDir,
    state,
    calls,
    perms,
    launchDir,
    stateRow,
    /** @param {any[]} p */
    setPackages: (p) => {
      packages = p;
    },
  };
}

/** The real runtime-claude-code plugin, in process, with an empty home. */
async function claudePlugins(/** @type {any} */ t) {
  const home = await createTempFolders(t);
  const plugin = /** @type {any} */ (
    createPlugin({ homedir: () => home.rootDir })
  );
  await plugin.init({ config: {}, plugin_dir: path.join(home.rootDir, "pd") });
  return {
    /** @param {string} _id @param {string} method @param {any} params */
    call: (_id, method, params) => plugin[method](params),
  };
}

test(
  "plan:SE-1c-1 the runtime.md 4.1 table becomes the core policy of each role",
  OPTS,
  () => {
    const writers = ["orchestrator", "job_orchestrator", "worker"];
    for (const role of ROLES) {
      const asks = role === "orchestrator" || role === "job_orchestrator";
      const expected = [
        ...ALL_DENY,
        asks ? MCP_ASK : MCP_DENY,
        ...(writers.includes(role) ? WORKSPACE_ALLOW : []),
      ];
      assert.deepEqual(corePolicy(role), expected, role);
    }
    assert.equal(corePolicy("worker").length, 32);
    assert.throws(() => corePolicy("user"));
    // A poll run's mcp_read: its servers join the MCP deny's except, and each
    // tool is an {mcp, tool} allow. Other roles ignore it.
    const reads = [
      { server: "wiki", tools: ["search", "read_page"] },
      { server: "plugin:chat:chat", tools: ["read"] },
    ];
    assert.deepEqual(corePolicy("poll", [], reads), [
      ...ALL_DENY,
      {
        action: { mcp: "*", except: ["plexus", "wiki", "plugin:chat:chat"] },
        effect: "deny",
      },
      { action: { mcp: "wiki", tool: "search" }, effect: "allow" },
      { action: { mcp: "wiki", tool: "read_page" }, effect: "allow" },
      { action: { mcp: "plugin:chat:chat", tool: "read" }, effect: "allow" },
    ]);
    for (const role of ROLES.filter((r) => r !== "poll"))
      assert.deepEqual(corePolicy(role, [], reads), corePolicy(role), role);
  },
);

test(
  "plan:SE-1c-2 no package allow reaches any role, and only mcp_read's {mcp, tool} allows reach poll and reviewer",
  OPTS,
  () => {
    const packages = [
      {
        id: "pkg-a",
        agent_policy: [
          { action: { write: "jobs/**" }, effect: "allow" },
          { action: { mcp: "wiki", tool: "edit" }, effect: "allow" },
          { action: { mcp: "wiki" }, effect: "allow" },
          { action: { shell: ["gh", "pr", "create"] }, effect: "deny" },
        ],
      },
    ];
    const reads = [{ server: "wiki", tools: ["search"] }];
    for (const role of ["poll", "reviewer"]) {
      const policy = corePolicy(role, packages, reads);
      assert.deepEqual(
        withEffect(policy, "allow"),
        role === "poll"
          ? [{ action: { mcp: "wiki", tool: "search" }, effect: "allow" }]
          : [],
        role,
      );
      assert.ok(
        policy.some((r) => r.effect === "deny" && r.action.shell?.[0] === "gh"),
      );
    }
    // A package rule never allows, in any role (runtime.md 4.1).
    assert.deepEqual(
      withEffect(corePolicy("worker", packages), "allow"),
      WORKSPACE_ALLOW,
    );
  },
);

test(
  "plan:SE-1c-3 a deny beats an allow for a path both cover",
  OPTS,
  async (t) => {
    const packages = [
      {
        id: "pkg-notes",
        agent_policy: [
          { action: { write: "jobs/*/notes/**" }, effect: "deny" },
        ],
      },
    ];
    const policy = corePolicy("worker", packages);
    const deny = policy.findIndex(
      (r) => r.effect === "deny" && r.action.write === "jobs/*/notes/**",
    );
    const allow = policy.findIndex(
      (r) => r.effect === "allow" && r.action.write === "jobs/*/notes/**",
    );
    assert.ok(deny >= 0 && allow >= 0);
    // Every deny and ask comes before every allow, so a first-match runtime
    // also lets the deny win.
    const rank = { deny: 0, ask: 1, allow: 2 };
    const ranks = policy.map((r) => rank[/** @type {"deny"} */ (r.effect)]);
    assert.deepEqual(
      ranks,
      [...ranks].sort((a, b) => a - b),
    );

    const h = await harness(t, await claudePlugins(t), { packages });
    await h.perms.permissionsFor({
      runtime: "runtime-claude-code",
      role: "worker",
    });
    const settings = JSON.parse(
      await fs.readFile(
        h.launchDir("runtime-claude-code", "worker", "settings.json"),
        "utf8",
      ),
    );
    const rule = `Edit(${claudeRoot(h.dataDir)}/jobs/*/notes/**)`;
    assert.ok(settings.permissions.deny.includes(rule));
    assert.ok(!settings.permissions.allow.includes(rule));
    assert.ok(
      settings.permissions.allow.includes(
        `Edit(${claudeRoot(h.dataDir)}/jobs/*/runs/*/work/**)`,
      ),
    );
  },
);

test(
  "plan:SE-1c-4 package agent_policy rules apply to their roles, all roles by default",
  OPTS,
  () => {
    const packages = [
      {
        id: "integration-github",
        agent_policy: [
          { action: { shell: ["gh", "pr", "create"] }, effect: "deny" },
          {
            action: { shell: ["gh", "pr", "merge"] },
            effect: "ask",
            roles: ["worker"],
          },
        ],
      },
      { id: "pkg-empty" },
    ];
    for (const role of ROLES) {
      const policy = corePolicy(role, packages);
      assert.ok(
        policy.some(
          (r) =>
            r.effect === "deny" &&
            JSON.stringify(r.action) === '{"shell":["gh","pr","create"]}',
        ),
        role,
      );
      const merge = policy.filter((r) => r.action.shell?.[2] === "merge");
      assert.deepEqual(
        merge,
        role === "worker"
          ? [{ action: { shell: ["gh", "pr", "merge"] }, effect: "ask" }]
          : [],
        role,
      );
      // Rules carry only action and effect (runtime.schema.json policyRule).
      for (const r of policy) {
        assert.deepEqual(Object.keys(r), ["action", "effect"]);
      }
    }
  },
);

test(
  "plan:SE-1c-5 runtime-fake: permissionsFor calls permissions and writes the launch files",
  OPTS,
  async (t) => {
    const s = await setup(t, { plugins: [fakeDef("runtime")] });
    await s.supervisor.start("runtime-fake");
    const h = await harness(t, s.supervisor);
    const out = await h.perms.permissionsFor({
      runtime: "runtime-fake",
      role: "worker",
    });

    const file = h.launchDir("runtime-fake", "worker", "policy.json");
    assert.deepEqual(out, {
      permission_argv: ["--policy", file],
      folder_files: [],
    });
    assert.deepEqual(
      JSON.parse(await fs.readFile(file, "utf8")),
      corePolicy("worker"),
    );

    const call = h.calls.find((c) => c.method === "permissions");
    assert.equal(call?.id, "runtime-fake");
    assert.deepEqual(call?.params, {
      role: "worker",
      policy: corePolicy("worker"),
      plexus_command: PLEXUS_COMMAND,
      mcp_command: MCP_COMMAND,
      data_dir: h.dataDir,
      config_dir: h.configDir,
      cache_dir: h.cacheDir,
    });
    assert.deepEqual(PLEXUS_COMMAND, ["plexus"]);
    assert.deepEqual(MCP_COMMAND, ["plexus", "mcp"]);

    const poll = await h.perms.permissionsFor({
      runtime: "runtime-fake",
      role: "poll",
    });
    assert.deepEqual(poll.permission_argv, [
      "--policy",
      h.launchDir("runtime-fake", "poll", "policy.json"),
    ]);
  },
);

test(
  "plan:SE-1c-6 launch files are written, and rewritten only when their content changes",
  OPTS,
  async (t) => {
    const s = await setup(t, { plugins: [fakeDef("runtime")] });
    await s.supervisor.start("runtime-fake");
    const h = await harness(t, s.supervisor);
    const file = h.launchDir("runtime-fake", "worker", "policy.json");
    await h.perms.permissionsFor({ runtime: "runtime-fake", role: "worker" });
    const old = new Date("2020-01-01T00:00:00.000Z");
    await fs.utimes(file, old, old);

    await h.perms.permissionsFor({ runtime: "runtime-fake", role: "worker" });
    assert.equal((await fs.stat(file)).mtimeMs, old.getTime(), "unchanged");

    h.setPackages([
      {
        id: "integration-github",
        agent_policy: [
          { action: { shell: ["gh", "pr", "create"] }, effect: "deny" },
        ],
      },
    ]);
    await h.perms.permissionsFor({ runtime: "runtime-fake", role: "worker" });
    assert.notEqual((await fs.stat(file)).mtimeMs, old.getTime(), "rewritten");
    const written = JSON.parse(await fs.readFile(file, "utf8"));
    assert.ok(
      written.some((/** @type {any} */ r) => r.action.shell?.[0] === "gh"),
    );
    const names = await fs.readdir(h.launchDir("runtime-fake", "worker"));
    assert.deepEqual(names, ["policy.json"], "no temporary files left");
  },
);

test(
  "plan:SE-1c-7 runtime-claude-code: the runtime result passes through, folder files carry replace_if",
  OPTS,
  async (t) => {
    const plugins = await claudePlugins(t);
    const h = await harness(t, plugins);
    const runtime = "runtime-claude-code";
    const direct = await plugins.call(runtime, "permissions", {
      role: "worker",
      policy: corePolicy("worker"),
      plexus_command: PLEXUS_COMMAND,
      mcp_command: MCP_COMMAND,
      data_dir: h.dataDir,
      config_dir: h.configDir,
      cache_dir: h.cacheDir,
    });

    const first = await h.perms.permissionsFor({ runtime, role: "worker" });
    const settings = h.launchDir(runtime, "worker", "settings.json");
    const mcp = h.launchDir(runtime, "worker", "mcp.json");
    assert.deepEqual(first.permission_argv, [
      "--settings",
      settings,
      "--strict-mcp-config",
      "--mcp-config",
      mcp,
    ]);
    for (const f of direct.launch.files) {
      assert.equal(
        await fs.readFile(h.launchDir(runtime, "worker", f.name), "utf8"),
        f.content,
      );
    }
    const folder = direct.folder[0];
    assert.deepEqual(first.folder_files, [
      { path: folder.path, content: folder.content, replace_if: [] },
    ]);
    assert.deepEqual(h.stateRow(runtime), {
      [folder.path]: [sha256(folder.content)],
    });

    // The same content again: the earlier hash may be replaced.
    const second = await h.perms.permissionsFor({ runtime, role: "worker" });
    assert.deepEqual(second.folder_files[0].replace_if, [
      sha256(folder.content),
    ]);

    // Another role writes the same path with other content: every earlier hash
    // of that path is passed, and the new one is recorded.
    const orch = await h.perms.permissionsFor({
      runtime,
      role: "orchestrator",
    });
    assert.equal(orch.folder_files[0].path, folder.path);
    assert.notEqual(orch.folder_files[0].content, folder.content);
    assert.deepEqual(orch.folder_files[0].replace_if, [sha256(folder.content)]);
    assert.deepEqual(h.stateRow(runtime), {
      [folder.path]: [
        sha256(folder.content),
        sha256(orch.folder_files[0].content),
      ].sort(),
    });
    const again = await h.perms.permissionsFor({ runtime, role: "worker" });
    assert.deepEqual(
      again.folder_files[0].replace_if,
      h.stateRow(runtime)[folder.path],
    );

    // Poll and reviewer only read: every Edit is denied, none allowed.
    for (const role of ["poll", "reviewer"]) {
      await h.perms.permissionsFor({ runtime, role });
      const doc = JSON.parse(
        await fs.readFile(h.launchDir(runtime, role, "settings.json"), "utf8"),
      );
      assert.ok(doc.permissions.deny.includes("Edit(//**)"), role);
      assert.ok(
        !doc.permissions.allow.some((/** @type {string} */ r) =>
          r.startsWith("Edit("),
        ),
        role,
      );
    }
  },
);

test(
  "plan:SE-1c-8 a runtime failure or an unsafe file name rejects and writes nothing",
  OPTS,
  async (t) => {
    /** @type {any} */
    let answer = { ok: false, code: "unavailable", reason: "down" };
    const h = await harness(t, { call: async () => answer });
    await assert.rejects(
      h.perms.permissionsFor({ runtime: "runtime-x", role: "worker" }),
      /unavailable/,
    );
    answer = {
      ok: true,
      launch: { files: [{ name: "../escape.json", content: "{}" }], argv: [] },
      folder: [],
      unmapped: [],
    };
    await assert.rejects(
      h.perms.permissionsFor({ runtime: "runtime-x", role: "worker" }),
    );
    answer = {
      ok: true,
      launch: { files: [], argv: ["--settings", "{file:missing.json}"] },
      folder: [],
      unmapped: [],
    };
    await assert.rejects(
      h.perms.permissionsFor({ runtime: "runtime-x", role: "worker" }),
    );
    answer = {
      ok: true,
      launch: { files: [], argv: [] },
      folder: [{ path: "../outside/settings.json", content: "{}" }],
      unmapped: [],
    };
    await assert.rejects(
      h.perms.permissionsFor({ runtime: "runtime-x", role: "worker" }),
    );
    assert.equal(h.stateRow("runtime-x"), undefined);
    await assert.rejects(
      fs.stat(path.join(h.dataDir, ".plexus", "permissions")),
      { code: "ENOENT" },
    );
    await assert.rejects(
      fs.stat(path.join(h.dataDir, ".plexus", "escape.json")),
      { code: "ENOENT" },
    );
  },
);

test(
  "plan:POLL-MCP-2 mcp_read becomes MCP rules for role poll only, and each list has its own launch file",
  OPTS,
  async (t) => {
    const s = await setup(t, { plugins: [fakeDef("runtime")] });
    await s.supervisor.start("runtime-fake");
    const h = await harness(t, s.supervisor);
    const a = [{ server: "wiki", tools: ["search"] }];
    const b = [{ server: "wiki", tools: ["search", "read_page"] }];
    const runtime = "runtime-fake";
    const permissionsParams = () =>
      h.calls.filter((c) => c.method === "permissions").map((c) => c.params);

    const pa = await h.perms.permissionsFor({
      runtime,
      role: "poll",
      mcp_read: a,
    });
    const pb = await h.perms.permissionsFor({
      runtime,
      role: "poll",
      mcp_read: b,
    });
    const none = await h.perms.permissionsFor({ runtime, role: "poll" });
    const worker = await h.perms.permissionsFor({
      runtime,
      role: "worker",
      mcp_read: a,
    });

    const [ca, cb, cn, cw] = permissionsParams();
    assert.deepEqual(ca.policy, corePolicy("poll", [], a));
    assert.deepEqual(cb.policy, corePolicy("poll", [], b));
    assert.deepEqual(cn.policy, corePolicy("poll"));
    assert.deepEqual(cw.policy, corePolicy("worker"), "only role poll");
    for (const c of [ca, cb, cn, cw]) assert.equal("allow_mcp" in c, false);

    assert.notEqual(pa.permission_argv[1], pb.permission_argv[1]);
    assert.notEqual(pa.permission_argv[1], none.permission_argv[1]);
    assert.equal(
      none.permission_argv[1],
      h.launchDir(runtime, "poll", "policy.json"),
    );
    assert.equal(
      worker.permission_argv[1],
      h.launchDir(runtime, "worker", "policy.json"),
    );
    for (const p of [pa, pb]) await fs.access(p.permission_argv[1]);

    const again = await h.perms.permissionsFor({
      runtime,
      role: "poll",
      mcp_read: a,
    });
    assert.deepEqual(again.permission_argv, pa.permission_argv);
  },
);

test(
  "plan:POLL-MCP-3 a poll schedule's mcp_read gives the same Claude Code files through the policy as it did through allow_mcp",
  OPTS,
  async () => {
    // The golden file is the runtime's output for this input before the
    // change, when the list reached the runtime as the parameter allow_mcp.
    const golden = JSON.parse(
      await fs.readFile(
        path.join(HERE, "fixtures", "poll-mcp-read.golden.json"),
        "utf8",
      ),
    );
    const reads = [
      { server: "kit-project", tools: ["get_issue", "list_issues"] },
      { server: "kit-home", tools: ["search"] },
    ];
    const home = path.join(
      HERE,
      "..",
      "..",
      "plugins",
      "runtime-claude-code",
      "home",
    );
    const plugin = createPlugin({ homedir: () => home, env: {} });
    await plugin.init({ config: {} });
    const r = await plugin.permissions({
      role: "poll",
      policy: corePolicy("poll", [], reads),
      plexus_command: [...PLEXUS_COMMAND],
      mcp_command: [...MCP_COMMAND],
      data_dir: "/kit/data",
      config_dir: "/kit/config",
      cache_dir: "/kit/cache",
    });
    assert.equal(r.ok, true);
    assert.deepEqual({ launch: r.launch, folder: r.folder }, golden);
  },
);

test(
  "behaviour:YOLO-01 the worker-yolo profile has no Plexus deny or ask, and its files go in their own folder",
  OPTS,
  async (t) => {
    const github = {
      id: "integration-github",
      agent_policy: [
        { action: { shell: ["gh", "pr", "create"] }, effect: "deny" },
        { action: { mcp: "github", tool: "create_issue" }, effect: "deny" },
        { action: { shell: ["gh", "api"] }, effect: "ask" },
      ],
    };
    /** @type {import("../../../src/core/permissions/policy.js").AgentMcp} */
    const grants = { worker: { github: { access: "read" } } };
    for (const policy of [
      corePolicy("worker-yolo"),
      corePolicy("worker-yolo", [github], [], grants),
    ]) {
      assert.deepEqual(policy, WORKSPACE_ALLOW);
    }

    const s = await setup(t, { plugins: [fakeDef("runtime")] });
    await s.supervisor.start("runtime-fake");
    const h = await harness(t, s.supervisor, { packages: [github] });
    const out = await h.perms.permissionsFor({
      runtime: "runtime-fake",
      role: "worker",
      profile: "worker-yolo",
    });
    const file = h.launchDir("runtime-fake", "worker-yolo", "policy.json");
    assert.deepEqual(out.permission_argv, ["--policy", file]);
    assert.deepEqual(
      JSON.parse(await fs.readFile(file, "utf8")),
      WORKSPACE_ALLOW,
    );
    const call = h.calls.find((c) => c.method === "permissions");
    assert.equal(call?.params.role, "worker", "the runtime sees role worker");
    // The standard worker's files are unchanged beside it.
    await h.perms.permissionsFor({ runtime: "runtime-fake", role: "worker" });
    const worker = JSON.parse(
      await fs.readFile(
        h.launchDir("runtime-fake", "worker", "policy.json"),
        "utf8",
      ),
    );
    assert.ok(worker.some((/** @type {any} */ r) => r.effect === "deny"));
    await assert.rejects(
      h.perms.permissionsFor({
        runtime: "runtime-fake",
        role: "orchestrator",
        profile: "worker-yolo",
      }),
      /not one of role orchestrator/,
    );
  },
);

test(
  "behaviour:YOLO-06 runtime-claude-code writes the worker-yolo profile with no deny or ask and loads every MCP server",
  OPTS,
  async () => {
    const home = path.join(
      HERE,
      "..",
      "..",
      "plugins",
      "runtime-claude-code",
      "home",
    );
    const plugin = createPlugin({ homedir: () => home, env: {} });
    await plugin.init({ config: {} });
    const params = {
      role: "worker",
      plexus_command: [...PLEXUS_COMMAND],
      mcp_command: [...MCP_COMMAND],
      data_dir: "/kit/data",
      config_dir: "/kit/config",
      cache_dir: "/kit/cache",
    };
    const yolo = await plugin.permissions({
      ...params,
      policy: corePolicy("worker-yolo"),
    });
    assert.equal(yolo.ok, true);
    assert.deepEqual(yolo.launch.argv, ["--settings", "{file:settings.json}"]);
    assert.deepEqual(
      yolo.launch.files.map((/** @type {any} */ f) => f.name),
      ["settings.json"],
    );
    for (const text of [yolo.launch.files[0].content, yolo.folder[0].content]) {
      const { permissions, ...rest } = JSON.parse(text);
      assert.deepEqual(permissions.deny, []);
      assert.deepEqual(permissions.ask, []);
      assert.ok(permissions.allow.includes("Bash(plexus:*)"));
      assert.ok(permissions.allow.includes("Edit(//kit/data/jobs/*/notes/**)"));
      assert.deepEqual(rest, {}, "project MCP servers keep the default");
    }
    // A standard worker still gets the MCP deny and its strict MCP config.
    const worker = await plugin.permissions({
      ...params,
      policy: corePolicy("worker"),
    });
    assert.ok(worker.launch.argv.includes("--strict-mcp-config"));
  },
);

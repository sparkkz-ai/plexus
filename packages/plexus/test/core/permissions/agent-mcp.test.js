// MCP-4: plexus.yaml `agent_mcp` (data config.md section 2): validation, the
// policy that turns grants into MCP rules (plugin runtime.md 4.1), the
// Claude Code rules for a full config in both forms, and the `agent_mcp`
// doctor check (behaviour doctor.md).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { validateManifest } from "plexus-plugin-testkit";
import { createPlugin } from "../../../plugins/runtime-claude-code/src/plugin.js";
import { ConfigError, loadPlexusYaml } from "../../../src/core/config/index.js";
import { checkAgentMcp } from "../../../src/core/doctor/extra.js";
import * as permissions from "../../../src/core/permissions/index.js";
import { FIRST_PARTY_DIR } from "../../../src/core/server/plugins.js";
import { createTempFolders } from "../../helpers/index.js";

const OPTS = { timeout: 120000 };
// The tests pass plain objects, as plexus.yaml gives them.
/** @type {(role: string, packages?: any[], mcpRead?: any[], agentMcp?: any) => any[]} */
const corePolicy = permissions.corePolicy;
/** @type {(role: string, agentMcp?: any, packages?: any[]) => any[]} */
const mcpGrants = permissions.mcpGrants;
const HEAD =
  "format_version: 3\nmigrations: [0001-initial, 0002-ref-cache-detail, 0003-watch-cache]\nhost: fake\nruntime: claude-code\nplugins: [host-fake, runtime-claude-code]\n";

/** The intended config of design 2.2. */
const FULL = {
  worker: {
    github: { access: "read" },
    atlassian: { access: "read" },
    "plugin:slack:slack": { access: "read" },
    glean: {
      access: "read",
      allow: [
        "chat",
        "company_search",
        "people_profile_search",
        "read_documents",
      ],
    },
    stash: { access: "write" },
  },
};

/** @param {string} id */
function firstParty(id) {
  const r = validateManifest(path.join(FIRST_PARTY_DIR, id));
  assert.ok(r.ok, JSON.stringify(r.problems));
  return {
    id,
    agent_policy: /** @type {any} */ (r.manifest).agent_policy ?? [],
  };
}

const INTEGRATIONS = () =>
  ["integration-github", "integration-jira", "integration-slack"].map(
    firstParty,
  );

/**
 * A package that denies one tool of one server.
 * @param {string} mcp @param {string} tool @param {string[]} [roles]
 */
const denying = (mcp, tool, roles) => ({
  id: "team",
  agent_policy: [
    { action: { mcp, tool }, effect: "deny", ...(roles ? { roles } : {}) },
  ],
});

/** @param {any[]} policy */
const mcpRules = (policy) => policy.filter((r) => "mcp" in r.action);

// --- Validation -----------------------------------------------------------

/**
 * @param {import("node:test").TestContext} t @param {string} body
 */
async function load(t, body) {
  const { configDir } = await createTempFolders(t);
  fs.writeFileSync(path.join(configDir, "plexus.yaml"), HEAD + body);
  return loadPlexusYaml(configDir);
}

const REFUSED = [
  [
    "ask under worker",
    "agent_mcp:\n  worker:\n    github: {access: read, ask: [create_issue]}\n",
    "plexus.yaml: agent_mcp.worker.github.ask needs a person; worker runs unattended",
  ],
  [
    "ask under reviewer",
    "agent_mcp:\n  reviewer:\n    github: {access: read, ask: [create_issue]}\n",
    "plexus.yaml: agent_mcp.reviewer.github.ask needs a person; reviewer runs unattended",
  ],
  [
    "access write under reviewer",
    "agent_mcp:\n  reviewer:\n    stash: {access: write}\n",
    "plexus.yaml: agent_mcp.reviewer.stash.access must be read; reviewers only read",
  ],
  [
    "allow with access write",
    "agent_mcp:\n  worker:\n    stash: {access: write, allow: [search]}\n",
    "plexus.yaml: agent_mcp.worker.stash.allow applies only to access read",
  ],
  [
    "a tool both allowed and denied",
    "agent_mcp:\n  worker:\n    glean: {access: read, allow: [chat], deny: [chat]}\n",
    "plexus.yaml: agent_mcp.worker.glean chat is both allowed and denied",
  ],
];

for (const [what, body, message] of REFUSED) {
  test(`plan:MCP-4-1 plexus.yaml refuses agent_mcp with ${what}`, async (t) => {
    await assert.rejects(load(t, body), (err) => {
      assert.ok(err instanceof ConfigError);
      assert.equal(err.message, message);
      assert.equal(err.layer, "plexus.yaml");
      return true;
    });
  });
}

const SCHEMA_REFUSED = [
  ["a poll key", "agent_mcp:\n  poll:\n    github: {access: read}\n"],
  ["the plexus server", "agent_mcp:\n  worker:\n    plexus: {access: write}\n"],
  [
    "the plexus plugin server",
    "agent_mcp:\n  worker:\n    plugin:plexus:plexus: {access: read}\n",
  ],
  ["no access", "agent_mcp:\n  worker:\n    github: {deny: [x]}\n"],
  [
    "a wildcard tool",
    "agent_mcp:\n  worker:\n    github: {access: read, deny: [create_*]}\n",
  ],
  [
    "an unknown key",
    "agent_mcp:\n  worker:\n    github: {access: read, tools: [x]}\n",
  ],
];

for (const [what, body] of SCHEMA_REFUSED) {
  test(`plan:MCP-4-2 plexus.yaml schema refuses agent_mcp with ${what}`, async (t) => {
    await assert.rejects(load(t, body), (err) => {
      assert.ok(err instanceof ConfigError);
      assert.match(err.message, /^plexus\.yaml: agent_mcp/);
      return true;
    });
  });
}

test("plan:MCP-4-3 plexus.yaml takes the full agent_mcp config, and agent_mcp defaults to {}", async (t) => {
  const yaml = [
    "agent_mcp:",
    "  worker:",
    "    github: {access: read}",
    "    atlassian: {access: read}",
    "    plugin:slack:slack: {access: read}",
    "    glean: {access: read, allow: [chat, company_search, people_profile_search, read_documents]}",
    "    stash: {access: write}",
    "  job_orchestrator:",
    "    github: {access: read, ask: [create_pull_request]}",
    "",
  ].join("\n");
  const plexus = await load(t, yaml);
  assert.deepEqual(plexus.agent_mcp.worker, FULL.worker);
  assert.deepEqual((await load(t, "")).agent_mcp, {});
});

// --- Policy ---------------------------------------------------------------

test("plan:MCP-4-4 no agent_mcp keeps the MCP rules of the 4.1 table", () => {
  const pkgs = [denying("github", "create_issue")];
  for (const role of ["worker", "reviewer", "orchestrator"]) {
    assert.deepEqual(
      corePolicy(role, pkgs, [], {}),
      corePolicy(role, pkgs),
      role,
    );
  }
  assert.deepEqual(mcpRules(corePolicy("worker", pkgs)), [
    { action: { mcp: "*", except: ["plexus"] }, effect: "deny" },
    { action: { mcp: "github", tool: "create_issue" }, effect: "deny" },
  ]);
});

test("plan:MCP-4-5 a read grant excepts the server, allows it whole and keeps the package write denies", () => {
  const policy = corePolicy("worker", [denying("github", "create_issue")], [], {
    worker: { github: { access: "read", deny: ["merge_pull_request"] } },
  });
  assert.deepEqual(mcpRules(policy), [
    { action: { mcp: "*", except: ["plexus", "github"] }, effect: "deny" },
    {
      action: { mcp: "github", tool: "merge_pull_request" },
      effect: "deny",
    },
    { action: { mcp: "github", tool: "create_issue" }, effect: "deny" },
    { action: { mcp: "github" }, effect: "allow" },
  ]);
});

test("plan:MCP-4-6 a read grant with allow allows only those tools", () => {
  const policy = corePolicy("reviewer", [], [], {
    reviewer: { glean: { access: "read", allow: ["chat", "search"] } },
  });
  assert.deepEqual(mcpRules(policy), [
    { action: { mcp: "*", except: ["plexus", "glean"] }, effect: "deny" },
    { action: { mcp: "glean", tool: "chat" }, effect: "allow" },
    { action: { mcp: "glean", tool: "search" }, effect: "allow" },
  ]);
});

test("plan:MCP-4-7 a write grant allows the server whole; package write denies still hold", () => {
  const grants = {
    worker: { stash: { access: "write" }, github: { access: "write" } },
  };
  const policy = corePolicy(
    "worker",
    [denying("github", "create_issue")],
    [],
    grants,
  );
  assert.deepEqual(mcpRules(policy), [
    {
      action: { mcp: "*", except: ["plexus", "stash", "github"] },
      effect: "deny",
    },
    { action: { mcp: "github", tool: "create_issue" }, effect: "deny" },
    { action: { mcp: "stash" }, effect: "allow" },
    { action: { mcp: "github" }, effect: "allow" },
  ]);
});

test("plan:MCP-4-8 a read grant with no write list and no allow fails closed", () => {
  const grants = { worker: { glean: { access: "read" } } };
  assert.deepEqual(mcpRules(corePolicy("worker", [], [], grants)), [
    { action: { mcp: "*", except: ["plexus"] }, effect: "deny" },
  ]);
  assert.deepEqual(mcpGrants("worker", grants), [
    {
      server: "glean",
      grant: { access: "read" },
      writes: [],
      applied: false,
    },
  ]);
  // A package deny limited to other roles is no write list for this one.
  const other = [denying("glean", "create_doc", ["orchestrator"])];
  assert.equal(mcpGrants("worker", grants, other)[0].applied, false);
  assert.equal(
    mcpGrants("orchestrator", { orchestrator: grants.worker }, other)[0]
      .applied,
    true,
  );
});

test("plan:MCP-4-9 a coordinator's ask list becomes asks; ask is ignored for unattended roles", () => {
  const grant = {
    github: { access: "read", ask: ["create_pull_request"] },
  };
  const policy = corePolicy(
    "job_orchestrator",
    [denying("github", "create_issue")],
    [],
    { job_orchestrator: grant, worker: grant },
  );
  assert.deepEqual(mcpRules(policy), [
    { action: { mcp: "github", tool: "create_issue" }, effect: "deny" },
    { action: { mcp: "*", except: ["plexus", "github"] }, effect: "ask" },
    {
      action: { mcp: "github", tool: "create_pull_request" },
      effect: "ask",
    },
    { action: { mcp: "github" }, effect: "allow" },
  ]);
  const worker = corePolicy("worker", [denying("github", "create_issue")], [], {
    worker: grant,
  });
  assert.ok(!worker.some((r) => r.effect === "ask"));
});

test("plan:MCP-4-10 grants the config rules refuse, and malformed grants, are not applied", () => {
  const pkgs = [denying("github", "create_issue")];
  const base = (/** @type {string} */ role) =>
    mcpRules(corePolicy(role, pkgs, [], {}));
  const cases = /** @type {[string, any][]} */ ([
    ["reviewer", { reviewer: { stash: { access: "write" } } }],
    ["poll", { poll: { github: { access: "read" } } }],
    ["worker", { worker: { github: "read" } }],
    ["worker", { worker: { github: { access: "all" } } }],
    ["worker", { worker: { github: { access: "read", deny: "x" } } }],
    ["worker", { worker: { plexus: { access: "write" } } }],
    ["worker", { worker: { stash: { access: "write", allow: ["x"] } } }],
    ["worker", { worker: null }],
  ]);
  for (const [role, grants] of cases) {
    assert.deepEqual(
      mcpRules(corePolicy(role, pkgs, [], grants)),
      base(role),
      JSON.stringify(grants),
    );
  }
});

// --- Runtime rules for the full config ------------------------------------

/**
 * A fake home: `~/.claude.json` with four user servers and the Slack plugin
 * enabled with one HTTP server.
 * @param {string} root
 */
function fakeHome(root) {
  const home = path.join(root, "home");
  const cfg = path.join(home, ".claude");
  const put = (/** @type {string} */ file, /** @type {unknown} */ doc) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(doc));
  };
  const servers = {
    github: { type: "http", url: "https://api.example.com/mcp/" },
    atlassian: { type: "http", url: "https://mcp.example.com/v1/sse" },
    glean: { type: "http", url: "https://glean.example.com/mcp" },
    stash: { command: "stash-mcp", args: ["serve"] },
    other: { command: "other-mcp" },
  };
  put(path.join(home, ".claude.json"), { mcpServers: servers });
  const slack = path.join(cfg, "plugins", "cache", "m", "slack", "1.0.0");
  put(path.join(slack, ".claude-plugin", "plugin.json"), { name: "slack" });
  const slackDef = { type: "http", url: "https://slack.example.com/mcp" };
  put(path.join(slack, ".mcp.json"), { mcpServers: { slack: slackDef } });
  put(path.join(cfg, "settings.json"), { enabledPlugins: { "slack@m": true } });
  put(path.join(cfg, "plugins", "installed_plugins.json"), {
    plugins: { "slack@m": [{ installPath: slack }] },
  });
  return { home, servers, slackDef };
}

/**
 * The runtime's answer for one role over a fake home.
 * @param {string} root @param {string} role @param {any[]} policy
 */
async function runtimeFiles(root, role, policy) {
  const { home } = fakeHome(root);
  const plugin = /** @type {any} */ (
    createPlugin({ homedir: () => home, env: {} })
  );
  await plugin.init({ config: {}, plugin_dir: path.join(root, "pd") });
  const res = await plugin.permissions({
    role,
    policy,
    plexus_command: ["plexus"],
    mcp_command: ["plexus", "mcp"],
    data_dir: path.join(root, "data"),
    config_dir: path.join(root, "config"),
    cache_dir: path.join(root, "cache"),
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  return res;
}

/** @param {any} res */
function forms(res) {
  const file = (/** @type {string} */ name) =>
    res.launch.files.find((/** @type {any} */ f) => f.name === name).content;
  return {
    launch: JSON.parse(file("settings.json")).permissions,
    folder: JSON.parse(
      res.folder.find(
        (/** @type {any} */ f) => f.path === ".claude/settings.local.json",
      ).content,
    ).permissions,
    mcp: JSON.parse(file("mcp.json")).mcpServers,
  };
}

const GLEAN_READS = FULL.worker.glean.allow ?? [];

test(
  "plan:MCP-4-11 the full agent_mcp config gives the worker the Claude Code rules of runtime.md 6 in both forms",
  OPTS,
  async (t) => {
    const { rootDir } = await createTempFolders(t);
    const policy = corePolicy("worker", INTEGRATIONS(), [], FULL);
    const res = await runtimeFiles(rootDir, "worker", policy);
    const { launch, folder, mcp } = forms(res);
    const { servers, slackDef } = fakeHome(rootDir);

    for (const [form, s] of [
      ["launch", launch],
      ["folder", folder],
    ]) {
      const has = (/** @type {string[]} */ list, /** @type {string} */ r) =>
        assert.ok(list.includes(r), `${form}: ${r}`);
      const lacks = (/** @type {string[]} */ list, /** @type {string} */ r) =>
        assert.ok(!list.includes(r), `${form}: not ${r}`);
      // Read grants: the server is allowed; its package write tools denied.
      for (const [prefix, write, read] of [
        ["mcp__github", "create_pull_request", "pull_request_read"],
        ["mcp__atlassian", "createJiraIssue", "getJiraIssue"],
        ["mcp__plugin_slack_slack", "slack_send_message", "slack_read_channel"],
      ]) {
        has(s.allow, prefix);
        lacks(s.deny, prefix);
        has(s.deny, `${prefix}__${write}`);
        for (const list of [s.allow, s.deny, s.ask])
          lacks(list, `${prefix}__${read}`);
      }
      // Glean: only the listed tools, never the whole server.
      lacks(s.allow, "mcp__glean");
      lacks(s.deny, "mcp__glean");
      for (const tool of GLEAN_READS) has(s.allow, `mcp__glean__${tool}`);
      // Stash: the whole server, no denies.
      has(s.allow, "mcp__stash");
      assert.ok(
        !s.deny.some((/** @type {string} */ r) => r.startsWith("mcp__stash")),
        form,
      );
      assert.ok(
        !s.ask.some((/** @type {string} */ r) => r.startsWith("mcp__")),
        form,
      );
    }
    // Folder form: every server not granted stays denied.
    assert.ok(folder.deny.includes("mcp__other"));
    // Launch form: only Plexus and the granted servers load, under their own
    // keys and with their definitions copied exactly.
    assert.deepEqual(Object.keys(mcp).sort(), [
      "atlassian",
      "github",
      "glean",
      "plexus",
      "plugin:slack:slack",
      "stash",
    ]);
    for (const name of ["github", "atlassian", "glean", "stash"]) {
      assert.deepEqual(mcp[name], /** @type {any} */ (servers)[name], name);
    }
    assert.deepEqual(mcp["plugin:slack:slack"], slackDef);
    assert.ok(
      !res.unmapped.some((/** @type {any} */ u) =>
        /is not in ~\/\.claude\.json/.test(u.note),
      ),
      JSON.stringify(res.unmapped),
    );
  },
);

test(
  "plan:MCP-4-12 roles without grants keep today's MCP rules beside the full config",
  OPTS,
  async (t) => {
    const { rootDir } = await createTempFolders(t);
    for (const role of ["reviewer", "orchestrator"]) {
      const res = await runtimeFiles(
        rootDir,
        role,
        corePolicy(role, INTEGRATIONS(), [], FULL),
      );
      const before = await runtimeFiles(
        rootDir,
        role,
        corePolicy(role, INTEGRATIONS()),
      );
      assert.deepEqual(res.launch, before.launch, role);
      assert.deepEqual(res.folder, before.folder, role);
    }
  },
);

// --- Doctor ---------------------------------------------------------------

/**
 * A doctor context with the three integrations enabled.
 * @param {string} root @param {Record<string, any>} agentMcp
 */
const context = (root, agentMcp) =>
  /** @type {any} */ ({
    dataDir: path.join(root, "data"),
    configDir: path.join(root, "config"),
    plexus: {
      runtime: "claude-code",
      plugins: [
        "runtime-claude-code",
        "integration-github",
        "integration-jira",
        "integration-slack",
      ],
      agent_mcp: agentMcp,
    },
    packages: [],
  });

test(
  "plan:MCP-4-13 doctor agent_mcp reports a fail-closed grant, each write grant and each read grant without allow",
  OPTS,
  async (t) => {
    const { rootDir } = await createTempFolders(t);
    const file = path.join(rootDir, "config", "plexus.yaml");
    const found = await checkAgentMcp(
      context(rootDir, {
        ...FULL,
        worker: { ...FULL.worker, notion: { access: "read" } },
      }),
      null,
    );
    assert.ok(found.every((f) => f.check === "agent_mcp"));
    assert.deepEqual(
      found.map((f) => [f.severity, f.message, f.fix]),
      [
        [
          "info",
          "agent_mcp.worker.github: tools github adds after its write list is written are allowed",
          null,
        ],
        [
          "info",
          "agent_mcp.worker.atlassian: tools atlassian adds after its write list is written are allowed",
          null,
        ],
        [
          "info",
          "agent_mcp.worker.plugin:slack:slack: tools plugin:slack:slack adds after its write list is written are allowed",
          null,
        ],
        [
          "info",
          "agent_mcp.worker.stash: worker may call every tool of stash without approval",
          null,
        ],
        [
          "error",
          "agent_mcp.worker.notion: no write list and no allow, so the read grant is not applied and notion stays denied",
          `Edit ${file}: agent_mcp.worker.notion.deny or agent_mcp.worker.notion.allow`,
        ],
      ],
    );
    // A coordinator with no grants: no finding.
    assert.deepEqual(await checkAgentMcp(context(rootDir, {}), null), []);
  },
);

test(
  "plan:MCP-4-14 doctor agent_mcp warns, with the server running, about a granted server Claude Code does not have",
  OPTS,
  async (t) => {
    const { rootDir } = await createTempFolders(t);
    const { home } = fakeHome(rootDir);
    const plugin = /** @type {any} */ (
      createPlugin({ homedir: () => home, env: {} })
    );
    await plugin.init({ config: {}, plugin_dir: path.join(rootDir, "pd") });
    const live = {
      call: async (
        /** @type {string} */ id,
        /** @type {string} */ method,
        /** @type {any} */ params,
      ) => {
        assert.equal(id, "runtime-claude-code");
        return plugin[method](params);
      },
      cacheDir: path.join(rootDir, "cache"),
    };
    const grants = {
      worker: {
        stash: { access: "write" },
        "plugin:x:gone": { access: "write" },
      },
    };
    const found = await checkAgentMcp(context(rootDir, grants), live);
    const warns = found.filter((f) => f.severity === "warn");
    const file = path.join(rootDir, "config", "plexus.yaml");
    assert.deepEqual(
      warns.map((f) => [f.message, f.fix]),
      [
        [
          "agent_mcp.worker.plugin:x:gone: plugin:x:gone is not in ~/.claude.json or an enabled plugin",
          `Edit ${file}: agent_mcp.worker.plugin:x:gone (name the server as Claude Code lists it: <name>, or plugin:<plugin>:<server>)`,
        ],
      ],
    );
  },
);

test(
  "behaviour:DR-12 a read grant to glean with no write list: agent_mcp is an error and the worker files deny glean",
  OPTS,
  async (t) => {
    const { rootDir } = await createTempFolders(t);
    const grants = { worker: { glean: { access: "read" } } };
    const found = await checkAgentMcp(context(rootDir, grants), null);
    assert.equal(found.length, 1);
    assert.equal(found[0].severity, "error");
    assert.match(found[0].message, /^agent_mcp\.worker\.glean: /);
    const res = await runtimeFiles(
      rootDir,
      "worker",
      corePolicy("worker", INTEGRATIONS(), [], grants),
    );
    const { folder, launch, mcp } = forms(res);
    assert.ok(folder.deny.includes("mcp__glean"));
    assert.ok(
      !launch.allow.some((/** @type {string} */ r) =>
        r.startsWith("mcp__glean"),
      ),
    );
    assert.deepEqual(Object.keys(mcp), ["plexus"]);
  },
);

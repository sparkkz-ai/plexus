// LY-4: `config.show`, `config.set`, `host.status`, `host.use` and
// `custom.list` (api `commands/config.md`, data `config.md`).

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import YAML from "yaml";
import { SETTINGS_DEFAULTS } from "../../../../src/core/config/index.js";
import { EVENT_TYPES } from "../../../../src/core/events/index.js";
import {
  createInvoke,
  createTestCredentialSource,
  NOT_IMPLEMENTED,
} from "../../../../src/core/registry/index.js";
import {
  createHandlers,
  IMPLEMENTED,
} from "../../../../src/core/server/handlers.js";
import { createIdGenerator } from "../../../helpers/index.js";
import {
  fakePackages,
  fakeSupervisor,
  LOADED,
} from "../../registry/harness.js";
import { openServerHarness, USER_TOKEN } from "../../server/harness.js";
import { openWriteHarness } from "../../store/write/harness.js";

const OPTS = { timeout: 60000 };

const COMMANDS = [
  "config.show",
  "config.set",
  "host.status",
  "host.use",
  "host.setOptions",
  "custom.list",
];

const TOKENS = Object.freeze({
  user: "tok-user",
  agent: "tok-agent",
});

const PLEXUS_YAML = [
  "# My folder.",
  "format_version: 1",
  "migrations: []",
  "host: orca",
  "runtime: claude-code",
  "plugins: [host-orca, host-tmux, runtime-claude-code]",
  "retention:",
  "  logs_days: 30",
  "",
].join("\n");

/** @param {string} text */
const sha = (text) => createHash("sha256").update(text, "utf8").digest("hex");

const PLUGIN_SCHEMA = {
  type: "object",
  required: ["orca_bin"],
  additionalProperties: false,
  properties: {
    orca_bin: { type: "string", default: "orca" },
    agents: {
      type: "object",
      additionalProperties: { type: "string" },
      default: {},
    },
  },
};

const SEND = "# Send\n## Drafting a PR\nWrite a title.\n## Notes\nOld.\n";

/** Core, package and user layers for `custom.list`. */
function layers() {
  return [
    {
      id: "core",
      type: "core",
      version: "1.0.3",
      protected: [],
      roles: [{ name: "worker", text: "# Worker\n", path: "roles/worker.md" }],
      skills: [{ name: "send", text: SEND, path: "skills/send/SKILL.md" }],
      fragments: [],
      jobTypes: [],
    },
    {
      id: "example-team-pack",
      type: "package",
      version: "2.0.0",
      skills: [
        {
          name: "release-notes",
          text: "# Release notes\n",
          path: "skills/release-notes/SKILL.md",
        },
      ],
    },
    {
      id: "user",
      type: "user",
      version: null,
      skills: [
        {
          name: "release-notes",
          text: "# Mine\n",
          path: "custom/skills/release-notes/SKILL.md",
        },
      ],
    },
  ];
}

/**
 * The write path harness with `invoke` over the real handler table and the
 * config commands wired.
 * @param {import("node:test").TestContext} t
 */
async function open(t) {
  const w = await openWriteHarness(t);
  await w.put("plexus.yaml", PLEXUS_YAML, w.configDir);
  await w.gitOut(w.configDir, ["add", "plexus.yaml"]);
  await w.gitOut(w.configDir, ["commit", "-q", "-m", "seed plexus.yaml"]);
  /** @type {Record<string, any>} */
  const plexus = YAML.parse(PLEXUS_YAML);
  /** @type {Record<string, any>} */
  let settings = structuredClone(SETTINGS_DEFAULTS);
  /** @type {string[]} */
  const hostChanges = [];
  const idGen = createIdGenerator({ clock: w.clock, seed: 8000000 });
  const credentials = createTestCredentialSource({
    tokens: new Map([
      [TOKENS.user, { credential: "user" }],
      [TOKENS.agent, { credential: "agent" }],
    ]),
  });
  /** @type {Record<string, { state: string, capabilities: any }>} */
  const plugins = {
    "host-orca": {
      state: "ready",
      capabilities: {
        spawn: "cli",
        wake: "live",
        completion_push: true,
        focus: "workspace",
        runtime_launch: "agent",
        runtimes: ["claude-code"],
      },
    },
    "host-tmux": {
      state: "ready",
      capabilities: { spawn: "cli", wake: "live", completion_push: false },
    },
    "runtime-claude-code": { state: "ready", capabilities: {} },
  };
  const pluginCaller = {
    ids: () => Object.keys(plugins),
    info: (/** @type {string} */ id) => ({ id, state: plugins[id].state }),
    async call(
      /** @type {string} */ id,
      /** @type {string} */ method,
      /** @type {any} */ _params,
    ) {
      if (method !== "describe") return { ok: false, code: "unsupported" };
      return { ok: true, capabilities: plugins[id].capabilities };
    },
  };
  const handlers = createHandlers({
    registry: LOADED,
    supervisor: fakeSupervisor({}),
    packages: fakePackages(),
    config: {
      configDir: w.configDir,
      env: { PLEXUS_CONFIG__SERVER__PORT: "7499", HOME: "/nowhere" },
      packageDefaults: () => [
        {
          packageId: "example-team-pack",
          pluginId: "integration-github",
          defaults: { org: "example-org" },
        },
      ],
      plexus: () => plexus,
      pluginSchema: async (/** @type {string} */ id) =>
        id === "host-orca" ? PLUGIN_SCHEMA : null,
      setPlexus(next) {
        for (const key of Object.keys(plexus)) delete plexus[key];
        Object.assign(plexus, next);
      },
      setSettings(next) {
        settings = next;
      },
      state: w.state,
      plugins: pluginCaller,
      whoamiEnv: (id) =>
        id === "host-orca"
          ? ["ORCA_AGENT_SESSION_ID", "ORCA_TERMINAL_HANDLE"]
          : [],
      layers: async () => /** @type {any} */ (layers()),
      hostChanged(host) {
        hostChanges.push(host);
      },
    },
  });
  const invoke = createInvoke({
    registry: LOADED,
    credentials,
    handlers,
    state: w.state,
    writePath: w.wp,
    ids: () => idGen.next(),
  });
  const h = {
    w,
    plexus,
    plugins,
    hostChanges,
    settings: () => settings,
    /**
     * @param {string} name
     * @param {unknown} input
     * @param {keyof typeof TOKENS} [who]
     * @returns {Promise<any>}
     */
    call(name, input, who = "user") {
      return invoke(name, input, { transport: "http", token: TOKENS[who] });
    },
    /**
     * @param {string} name
     * @param {unknown} input
     * @param {keyof typeof TOKENS} [who]
     * @returns {Promise<any>}
     */
    async ok(name, input, who = "user") {
      const res = await h.call(name, input, who);
      assert.equal(res.ok, true, `${name}: ${JSON.stringify(res)}`);
      return res.result;
    },
    /**
     * @param {number} [since]
     * @returns {any[]}
     */
    events(since = 0) {
      return w
        .all(
          "SELECT seq, type, actor, data FROM events WHERE seq > ? ORDER BY seq",
          since,
        )
        .map((e) => ({ ...e, data: JSON.parse(e.data) }));
    },
    lastSeq() {
      return Number(
        w.all("SELECT COALESCE(MAX(seq), 0) AS n FROM events")[0].n,
      );
    },
    /** @param {string} id @param {string} host @param {string} state */
    addSession(id, host, state) {
      w.state.db
        .prepare(
          `INSERT INTO sessions (id, role, name, host, runtime, report_to, credential,
             token_sha256, state, created_at, ended_at)
           VALUES (?, 'orchestrator', ?, ?, 'runtime-claude-code', 'user', 'agent', ?, ?, 0, ?)`,
        )
        .run(
          id,
          id.toLowerCase(),
          host,
          sha(id),
          state,
          state === "ended" ? 0 : null,
        );
    },
  };
  return h;
}

/** @param {any} res @param {string} code */
function refused(res, code) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, code, JSON.stringify(res));
}

test("plan:LY-4-1 the config commands are wired, not stubs", OPTS, () => {
  for (const name of COMMANDS) {
    assert.ok(IMPLEMENTED.includes(name), name);
    assert.ok(!NOT_IMPLEMENTED.includes(name), name);
  }
});

test(
  "plan:LY-4-2 config.show gives merged values with their layers",
  OPTS,
  async (t) => {
    const h = await open(t);
    await h.w.put(
      "config/settings.yaml",
      "timezone: Pacific/Auckland\njobs:\n  archive_after_days: 7\n",
      h.w.configDir,
    );
    await h.w.put(
      "config/local.yaml",
      "jobs:\n  archive_after_days: 3\n",
      h.w.configDir,
    );
    for (const who of /** @type {const} */ (["agent", "user"])) {
      const all = (await h.ok("config.show", {}, who)).values;
      assert.deepEqual(all.timezone, {
        value: "Pacific/Auckland",
        layer: "user",
      });
      assert.deepEqual(all["jobs.archive_after_days"], {
        value: 3,
        layer: "local",
      });
      assert.deepEqual(all["jobs.default_type"], {
        value: "task",
        layer: "core",
      });
      assert.deepEqual(all["server.port"], { value: 7499, layer: "env" });
      assert.deepEqual(all["plugins.integration-github.org"], {
        value: "example-org",
        layer: "package:example-team-pack",
      });
      assert.deepEqual(all["retention.logs_days"], {
        value: 30,
        layer: "plexus.yaml",
      });
      assert.deepEqual(all["retention.attachments_days"], {
        value: 90,
        layer: "core",
      });
      assert.deepEqual(all["proposals.custom"], {
        value: "ask",
        layer: "core",
      });
      assert.deepEqual(all.host, { value: "orca", layer: "plexus.yaml" });
    }
    assert.deepEqual(
      await h.ok("config.show", { key: "retention.attachments_days" }),
      {
        values: {
          "retention.attachments_days": { value: 90, layer: "core" },
        },
      },
    );
    const jobs = await h.ok("config.show", { key: "jobs" });
    assert.deepEqual(Object.keys(jobs.values).sort(), [
      "jobs.archive_after_days",
      "jobs.default_type",
    ]);
    refused(await h.call("config.show", { key: "nope.nothing" }), "not_found");
  },
);

test(
  "plan:UI3-3 config.set checks a plugins.<id> value against the plugin's schema at the key being set",
  OPTS,
  async (t) => {
    const h = await open(t);
    const bad = await h.call("config.set", {
      key: "plugins.host-orca.agents",
      value: { "claude-code": 5 },
    });
    assert.equal(bad.ok, false, JSON.stringify(bad));
    assert.equal(bad.error.code, "invalid");
    assert.match(
      bad.error.message,
      /^plugins\.host-orca\.agents\.claude-code /,
    );
    assert.deepEqual(
      bad.error.details.errors.map((/** @type {any} */ e) => e.key),
      ["plugins.host-orca.agents.claude-code"],
    );
    assert.equal(h.settings().plugins?.["host-orca"], undefined);
    const wrongType = await h.call("config.set", {
      key: "plugins.host-orca.orca_bin",
      value: 3,
    });
    assert.equal(wrongType.error.code, "invalid");
    // A failure elsewhere in the subtree does not stop an unrelated key.
    const ok = await h.call("config.set", {
      key: "plugins.host-orca.agents",
      value: { "claude-code": "claude" },
    });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.deepEqual(h.settings().plugins["host-orca"].agents, {
      "claude-code": "claude",
    });
  },
);

test(
  "plan:LY-4-3 config.set writes the user layer and commits it",
  OPTS,
  async (t) => {
    const h = await open(t);
    await h.w.put(
      "config/settings.yaml",
      "# Mine.\ntimezone: UTC\n",
      h.w.configDir,
    );
    await h.w.gitOut(h.w.configDir, ["add", "config/settings.yaml"]);
    await h.w.gitOut(h.w.configDir, ["commit", "-q", "-m", "seed settings"]);
    const seq = h.lastSeq();
    const res = await h.ok("config.set", {
      key: "jobs.archive_after_days",
      value: 21,
    });
    assert.deepEqual(res, {
      key: "jobs.archive_after_days",
      value: 21,
      layer: "user",
    });
    const text = String(await h.w.read("config/settings.yaml", h.w.configDir));
    assert.match(text, /^# Mine\.\n/);
    assert.deepEqual(YAML.parse(text), {
      timezone: "UTC",
      jobs: { archive_after_days: 21 },
    });
    const ev = h.events(seq);
    assert.equal(ev.length, 1);
    assert.equal(ev[0].type, "config.changed");
    assert.equal(ev[0].actor, "user");
    assert.deepEqual(ev[0].data, {
      file: "config/settings.yaml",
      keys: ["jobs.archive_after_days"],
    });
    assert.equal(h.settings().jobs.archive_after_days, 21);
    assert.deepEqual(
      (await h.ok("config.show", { key: "jobs.archive_after_days" })).values,
      { "jobs.archive_after_days": { value: 21, layer: "user" } },
    );
    await h.w.fire();
    assert.equal(await h.w.status(h.w.configDir), "");
    assert.match(
      (await h.w.subjects(h.w.configDir))[0],
      /^plexus: config\.set/,
    );

    // null removes the key from the layer.
    await h.ok("config.set", { key: "timezone", value: null });
    const after = YAML.parse(
      String(await h.w.read("config/settings.yaml", h.w.configDir)),
    );
    assert.deepEqual(after, { jobs: { archive_after_days: 21 } });
    assert.deepEqual((await h.ok("config.show", { key: "timezone" })).values, {
      timezone: { value: "system", layer: "core" },
    });
  },
);

test(
  "plan:LY-4-4 config.set writes the local layer, which git ignores",
  OPTS,
  async (t) => {
    const h = await open(t);
    const res = await h.ok("config.set", {
      key: "jobs.default_type",
      value: "bugfix",
      layer: "local",
    });
    assert.deepEqual(res, {
      key: "jobs.default_type",
      value: "bugfix",
      layer: "local",
    });
    assert.deepEqual(
      YAML.parse(String(await h.w.read("config/local.yaml", h.w.configDir))),
      { jobs: { default_type: "bugfix" } },
    );
    const before = await h.w.subjects(h.w.configDir);
    await h.w.fire();
    assert.deepEqual(await h.w.subjects(h.w.configDir), before);
    assert.deepEqual(h.w.logged, []);
    assert.equal(await h.w.status(h.w.configDir), "");
  },
);

test(
  "plan:LY-4-5 config.set writes proposals.custom and retention keys to plexus.yaml",
  OPTS,
  async (t) => {
    const h = await open(t);
    const seq = h.lastSeq();
    assert.deepEqual(
      await h.ok("config.set", { key: "proposals.custom", value: "auto" }),
      { key: "proposals.custom", value: "auto", layer: "plexus.yaml" },
    );
    assert.deepEqual(
      await h.ok("config.set", {
        key: "retention.mail_days",
        value: 14,
        layer: "user",
      }),
      { key: "retention.mail_days", value: 14, layer: "plexus.yaml" },
    );
    const text = String(await h.w.read("plexus.yaml", h.w.configDir));
    assert.match(text, /^# My folder\.\n/);
    const parsed = YAML.parse(text);
    assert.equal(parsed.proposals.custom, "auto");
    assert.deepEqual(parsed.retention, { logs_days: 30, mail_days: 14 });
    assert.equal(parsed.host, "orca");
    assert.equal(h.plexus.proposals.custom, "auto");
    assert.equal(h.plexus.retention.mail_days, 14);
    assert.deepEqual(
      h.events(seq).map((e) => e.data),
      [
        { file: "plexus.yaml", keys: ["proposals.custom"] },
        { file: "plexus.yaml", keys: ["retention.mail_days"] },
      ],
    );
    await h.w.fire();
    assert.equal(await h.w.status(h.w.configDir), "");

    // null removes it; the default applies again.
    await h.ok("config.set", { key: "proposals.custom", value: null });
    assert.equal(
      YAML.parse(String(await h.w.read("plexus.yaml", h.w.configDir))).proposals
        ?.custom,
      undefined,
    );
    assert.equal(h.plexus.proposals.custom, "ask");
  },
);

test("plan:LY-4-6 config.set refusals", OPTS, async (t) => {
  const h = await open(t);
  const plexusText = await h.w.read("plexus.yaml", h.w.configDir);
  const seq = h.lastSeq();
  const cases = [
    { key: "nope", value: 1 },
    { key: "server.colour", value: "red" },
    { key: "server.port", value: 80 },
    { key: "timezone", value: 7 },
    { key: "proposals.custom", value: "sometimes" },
    { key: "retention.logs_days", value: 0 },
    { key: "retention.forever_days", value: 3 },
    { key: "send_policy", value: {} },
    { key: "send_policy.github.mode", value: "auto" },
    { key: "reviewers.code", value: { skill: "x" } },
    { key: "plugins", value: [] },
    { key: "packages", value: [] },
    { key: "host", value: "tmux" },
    { key: "runtime", value: "x" },
    { key: "format_version", value: 2 },
    { key: "migrations", value: [] },
    { key: "git_commits", value: false },
    { key: "proposals", value: { custom: "auto" } },
    { key: "retention", value: { logs_days: 5 } },
    { key: "proposals.custom", value: "auto", layer: "local" },
    { key: "retention.logs_days", value: 5, layer: "local" },
  ];
  for (const input of cases) {
    refused(await h.call("config.set", input), "invalid");
  }
  assert.equal(await h.w.read("plexus.yaml", h.w.configDir), plexusText);
  assert.equal(await h.w.read("config/settings.yaml", h.w.configDir), null);
  assert.equal(await h.w.read("config/local.yaml", h.w.configDir), null);
  assert.equal(h.lastSeq(), seq);
});

test(
  "plan:LY-4-7 only the user credential changes config or the host",
  OPTS,
  async (t) => {
    const h = await open(t);
    const plexusText = await h.w.read("plexus.yaml", h.w.configDir);
    const seq = h.lastSeq();
    for (const who of /** @type {const} */ (["agent"])) {
      refused(
        await h.call(
          "config.set",
          { key: "proposals.custom", value: "auto" },
          who,
        ),
        "forbidden",
      );
      refused(
        await h.call("config.set", { key: "timezone", value: "UTC" }, who),
        "forbidden",
      );
      refused(await h.call("host.use", { name: "tmux" }, who), "forbidden");
    }
    assert.equal(await h.w.read("plexus.yaml", h.w.configDir), plexusText);
    assert.equal(await h.w.read("config/settings.yaml", h.w.configDir), null);
    assert.equal(h.plexus.proposals, undefined);
    assert.equal(h.lastSeq(), seq);
    assert.deepEqual(h.hostChanges, []);
  },
);

test(
  "plan:LY-4-8 host.status names the host, runtime and capabilities",
  OPTS,
  async (t) => {
    const h = await open(t);
    for (const who of /** @type {const} */ (["agent", "user"])) {
      assert.deepEqual(await h.ok("host.status", {}, who), {
        host: "host-orca",
        name: "Orca",
        runtime: "runtime-claude-code",
        capabilities: {
          spawn: "cli",
          wake: "live",
          completion_push: true,
          focus: "workspace",
          whoami_env: ["ORCA_AGENT_SESSION_ID", "ORCA_TERMINAL_HANDLE"],
        },
        start_options: [],
        state: "ready",
      });
    }
    h.plugins["host-orca"].state = "failed";
    const res = await h.ok("host.status", {});
    assert.equal(res.state, "failed");
  },
);

test(
  "iter:HOST-OPTIONS-7 host.setOptions saves values in plexus.yaml for every project or one; null takes one back",
  OPTS,
  async (t) => {
    const h = await open(t);
    h.plugins["host-orca"].capabilities.start_options = [
      {
        id: "surface",
        label: "Open as",
        choices: [
          { id: "chat", label: "Chat" },
          { id: "terminal", label: "Terminal" },
        ],
        default: "chat",
      },
    ];
    const set = (/** @type {any} */ args) => h.call("host.setOptions", args);
    refused(await set({ options: { surface: "x" } }), "invalid");
    refused(await set({ options: { colour: "red" } }), "invalid");
    refused(
      await set({ options: { surface: "chat" }, project: "nope" }),
      "not_found",
    );
    let res = await h.ok("host.setOptions", {
      options: { surface: "terminal" },
    });
    assert.equal(res.start_options[0].value, "terminal");
    assert.equal(res.start_options[0].from, "user");
    assert.match(
      await h.w.read("plexus.yaml", h.w.configDir),
      /start_options:\n {2}orca:\n {4}defaults:\n {6}surface: terminal/,
    );
    const status = await h.ok("host.status", {});
    assert.equal(status.start_options[0].value, "terminal");
    res = await h.ok("host.setOptions", { options: { surface: null } });
    assert.equal(res.start_options[0].from, "host");
  },
);

test("plan:LY-4-9 host.use selects the host plugin", OPTS, async (t) => {
  const h = await open(t);
  const plexusText = await h.w.read("plexus.yaml", h.w.configDir);
  const seq = h.lastSeq();
  refused(await h.call("host.use", { name: "screen" }), "not_found");

  h.addSession("01JQ8M2Z7V5K3N2R8T6W4Y1A9C", "host-orca", "live");
  h.addSession("01JQ8M2Z7V5K3N2R8T6W4Y1A9D", "host-orca", "ended");
  h.addSession("01JQ8M2Z7V5K3N2R8T6W4Y1A9E", "host-tmux", "live");
  const busy = await h.call("host.use", { name: "tmux" });
  refused(busy, "conflict");
  assert.deepEqual(busy.error.details.sessions, ["01JQ8M2Z7V5K3N2R8T6W4Y1A9C"]);
  assert.equal(await h.w.read("plexus.yaml", h.w.configDir), plexusText);
  assert.equal(h.lastSeq(), seq);

  h.w.state.db
    .prepare(
      "UPDATE sessions SET state = 'ended', ended_at = 0 WHERE host = 'host-orca'",
    )
    .run();
  assert.deepEqual(await h.ok("host.use", { name: "tmux" }), {
    host: "host-tmux",
  });
  const text = String(await h.w.read("plexus.yaml", h.w.configDir));
  assert.match(text, /^# My folder\.\n/);
  assert.equal(YAML.parse(text).host, "tmux");
  assert.equal(h.plexus.host, "tmux");
  assert.deepEqual(h.hostChanges, ["host-tmux"]);
  const ev = h.events(seq);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].type, "config.changed");
  assert.deepEqual(ev[0].data, { file: "plexus.yaml", keys: ["host"] });
  assert.equal((await h.ok("host.status", {})).host, "host-tmux");
  await h.w.fire();
  assert.equal(await h.w.status(h.w.configDir), "");
  assert.match((await h.w.subjects(h.w.configDir))[0], /^plexus: host\.use/);
});

test(
  "plan:LY-4-10 custom.list shows resources, and by name the built-in text",
  OPTS,
  async (t) => {
    const h = await open(t);
    for (const who of /** @type {const} */ (["agent", "user"])) {
      const res = await h.ok("custom.list", {}, who);
      assert.deepEqual(
        res.resources.map((/** @type {any} */ r) => [
          r.kind,
          r.name,
          r.layer,
          r.path,
          r.overrides,
        ]),
        [
          ["role", "worker", "core", "roles/worker.md", null],
          ["skill", "send", "core", "skills/send/SKILL.md", null],
          [
            "skill",
            "release-notes",
            "user",
            "custom/skills/release-notes/SKILL.md",
            "example-team-pack",
          ],
        ],
      );
      assert.equal(res.resources[1].sha256, sha(SEND));
      assert.ok(
        res.resources.every(
          (/** @type {any} */ r) => !r.built_in_changed && !("text" in r),
        ),
      );
      // The text the user's file replaces, not the user's own.
      const [mine, ...more] = (
        await h.ok("custom.list", { name: "release-notes" }, who)
      ).resources;
      assert.deepEqual(more, []);
      assert.equal(mine.layer, "user");
      assert.equal(mine.sha256, sha("# Mine\n"));
      assert.equal(mine.text, "# Release notes\n");
      const send = await h.ok("custom.list", { name: "send" }, who);
      assert.equal(send.resources[0].text, SEND);
      const none = await h.call("custom.list", { name: "nope" }, who);
      assert.equal(none.error.code, "not_found");
    }
  },
);

test("api:R5", OPTS, async (t) => {
  const h = await open(t);
  /** @type {[string, Record<string, unknown>][]} */
  const steps = [
    ["config.set", { key: "timezone", value: "UTC" }],
    ["config.set", { key: "server.port", value: 7421, layer: "local" }],
    ["config.set", { key: "retention.cache_days", value: 10 }],
    ["host.use", { name: "tmux" }],
  ];
  for (const [name, input] of steps) {
    const seq = h.lastSeq();
    const res = await h.call(name, input);
    assert.equal(res.ok, true, JSON.stringify(res));
    const events = h.events(seq);
    assert.equal(events.length, 1, name);
    assert.equal(res.rev, seq + events.length);
    assert.equal(events[0].type, "config.changed");
    assert.ok(EVENT_TYPES.includes(events[0].type));
  }
  await h.w.fire();
});

test(
  "plan:LY-4-11 config.set refuses a value that makes the merged settings invalid",
  OPTS,
  async (t) => {
    const h = await open(t);
    const local = "schedules:\n  core:archive:\n    interval: 1h\n";
    await h.w.put("config/local.yaml", local, h.w.configDir);
    const seq = h.lastSeq();
    const subjects = await h.w.subjects(h.w.configDir);
    refused(
      await h.call("config.set", {
        key: "schedules.core:archive.cron",
        value: "0 3 * * *",
        layer: "user",
      }),
      "invalid",
    );
    await h.w.fire();
    assert.equal(await h.w.read("config/settings.yaml", h.w.configDir), null);
    assert.equal(await h.w.read("config/local.yaml", h.w.configDir), local);
    assert.deepEqual(await h.w.subjects(h.w.configDir), subjects);
    assert.equal(h.lastSeq(), seq);
    await h.ok("config.show", {});
  },
);

test(
  "plan:LY-4-12 the config commands answer through the running server",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    const server = await h.start();
    /** @param {string} name @param {unknown} body */
    const post = async (name, body) => {
      const res = await fetch(
        `http://127.0.0.1:${server.port}/api/cmd/${name}`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${USER_TOKEN}`,
            "content-type": "application/json",
            "x-plexus-client": "tray",
          },
          body: JSON.stringify(body),
        },
      );
      return /** @type {any} */ (await res.json());
    };
    const shown = await post("config.show", { key: "timezone" });
    assert.equal(shown.ok, true, JSON.stringify(shown));
    assert.equal(shown.result.values.timezone.value, "UTC");
    const set = await post("config.set", {
      key: "timezone",
      value: "Pacific/Auckland",
    });
    assert.equal(set.ok, true, JSON.stringify(set));
    const after = await post("config.show", { key: "timezone" });
    assert.equal(after.result.values.timezone.value, "Pacific/Auckland");
  },
);

test(
  "plan:NO-REVIEWER-5 config.set writes to files with the keys of reviewer mode",
  OPTS,
  async (t) => {
    const h = await open(t);
    await h.w.put(
      "plexus.yaml",
      `${PLEXUS_YAML}reviewers:\n  code: {skill: review-outward}\n`,
      h.w.configDir,
    );
    await h.ok("config.set", { key: "proposals.custom", value: "auto" });
    assert.match(
      String(await h.w.read("plexus.yaml", h.w.configDir)),
      /custom: auto/,
    );
    await h.w.put(
      "config/settings.yaml",
      "review: {decision_timeout_minutes: 5}\n",
      h.w.configDir,
    );
    await h.ok("config.set", { key: "timezone", value: "UTC" });
    assert.equal(
      await h.w.read("config/settings.yaml", h.w.configDir),
      "timezone: UTC\n",
    );
  },
);

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { defaultDataDir } from "../../../src/core/config/data-dir.js";
import {
  ConfigError,
  directActions,
  loadConfig,
  loadPlexusYaml,
  loadSettings,
  PLEXUS_YAML_DEFAULTS,
  parseEnvOverrides,
  resolveConfigDir,
  resolveDataDir,
  SETTINGS_DEFAULTS,
  sendModeFor,
  sendPolicyFor,
} from "../../../src/core/config/index.js";
import { createTempFolders } from "../../helpers/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLE_DIR = path.join(
  __dirname,
  "../../fixtures/examples",
  "config-folder",
);
// Platform whose path rules match the temporary folders this test run creates.
const LOCAL_PLATFORM = path.sep === "\\" ? "win32" : "linux";

const MINIMAL_PLEXUS = [
  "format_version: 1",
  "migrations: [0001-initial]",
  "host: orca",
  "runtime: claude-code",
  "plugins: [host-orca, runtime-claude-code]",
  "",
].join("\n");

/**
 * @param {string} dir
 * @param {Record<string, string>} files relative path → content
 */
async function writeFiles(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, ...rel.split("/"));
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content);
  }
}

/**
 * @param {import("node:test").TestContext} t
 * @param {Record<string, string>} files
 */
async function configFolder(t, files) {
  const folders = await createTempFolders(t);
  await fs.mkdir(folders.configDir, { recursive: true });
  await writeFiles(folders.configDir, files);
  return folders;
}

/**
 * @param {import("node:test").TestContext} t
 * @param {string} extra additional plexus.yaml lines
 */
async function plexusWith(t, extra) {
  const { configDir } = await configFolder(t, {
    "plexus.yaml": MINIMAL_PLEXUS + extra,
  });
  return loadPlexusYaml(configDir);
}

/**
 * @param {import("node:test").TestContext} t
 * @param {{settings?: string, local?: string, env?: Record<string, string>, packageDefaults?: any[]}} opts
 */
async function settingsWith(t, opts = {}) {
  /** @type {Record<string, string>} */
  const files = { "plexus.yaml": MINIMAL_PLEXUS };
  if (opts.settings !== undefined)
    files["config/settings.yaml"] = opts.settings;
  if (opts.local !== undefined) files["config/local.yaml"] = opts.local;
  const { configDir } = await configFolder(t, files);
  return loadSettings({
    configDir,
    env: opts.env ?? {},
    packageDefaults: opts.packageDefaults,
  });
}

/**
 * @param {() => Promise<unknown>} fn
 * @param {{key?: string, layer?: string}} [expect]
 */
async function rejectsConfig(fn, expect = {}) {
  await assert.rejects(fn, (err) => {
    assert.ok(err instanceof ConfigError, `expected ConfigError, got ${err}`);
    if (expect.key !== undefined) assert.equal(err.key, expect.key);
    if (expect.layer !== undefined) assert.equal(err.layer, expect.layer);
    return true;
  });
}

// §2 plexus.yaml keys

test("data:config-format_version", async (t) => {
  const p = await plexusWith(t, "");
  assert.equal(p.format_version, 1);
  const { configDir } = await configFolder(t, {
    "plexus.yaml": MINIMAL_PLEXUS.replace("format_version: 1\n", ""),
  });
  await rejectsConfig(() => loadPlexusYaml(configDir), {
    key: "format_version",
    layer: "plexus.yaml",
  });
});

test("data:config-migrations", async (t) => {
  const p = await plexusWith(t, "");
  assert.deepEqual(p.migrations, ["0001-initial"]);
  const { configDir } = await configFolder(t, {
    "plexus.yaml": MINIMAL_PLEXUS.replace("migrations: [0001-initial]\n", ""),
  });
  await rejectsConfig(() => loadPlexusYaml(configDir), { key: "migrations" });
});

test("data:config-host", async (t) => {
  const p = await plexusWith(t, "");
  assert.equal(p.host, "orca");
  const { configDir } = await configFolder(t, {
    "plexus.yaml": MINIMAL_PLEXUS.replace("host: orca", "host: other"),
  });
  await rejectsConfig(() => loadPlexusYaml(configDir), { key: "host" });
});

test("data:config-runtime", async (t) => {
  const p = await plexusWith(t, "");
  assert.equal(p.runtime, "claude-code");
  const { configDir } = await configFolder(t, {
    "plexus.yaml": MINIMAL_PLEXUS.replace(
      "runtime: claude-code",
      "runtime: codex",
    ),
  });
  await rejectsConfig(() => loadPlexusYaml(configDir), { key: "runtime" });
});

test("data:config-plugins", async (t) => {
  const p = await plexusWith(t, "");
  assert.deepEqual(p.plugins, ["host-orca", "runtime-claude-code"]);
  const { configDir } = await configFolder(t, {
    "plexus.yaml": MINIMAL_PLEXUS.replace(
      "plugins: [host-orca, runtime-claude-code]\n",
      "",
    ),
  });
  await rejectsConfig(() => loadPlexusYaml(configDir), { key: "plugins" });
});

test("data:config-packages", async (t) => {
  assert.deepEqual(PLEXUS_YAML_DEFAULTS.packages, []);
  assert.deepEqual((await plexusWith(t, "")).packages, []);
  const p = await plexusWith(
    t,
    "packages: [pack-a, {id: pack-b, source: pack-b@1.0.0, version: 1.0.0}]\n",
  );
  assert.deepEqual(p.packages, [
    "pack-a",
    { id: "pack-b", source: "pack-b@1.0.0", version: "1.0.0" },
  ]);
});

test("data:config-send_policy", async (t) => {
  assert.deepEqual(PLEXUS_YAML_DEFAULTS.send_policy, {});
  const p = await plexusWith(t, "");
  assert.deepEqual(p.send_policy, {});
  assert.deepEqual(sendPolicyFor(p, "github"), {
    mode: "ask",
    actions: {},
    chat_approval: false,
  });
});

test("data:config-send_policy.mode", async (t) => {
  const p = await plexusWith(
    t,
    "send_policy:\n  github: {chat_approval: true}\n",
  );
  assert.equal(p.send_policy.github.mode, "ask");
  assert.equal(sendModeFor(p, "github", "comment"), "ask");
  const q = await plexusWith(t, "send_policy:\n  github: {mode: auto}\n");
  assert.equal(sendModeFor(q, "github", "comment"), "auto");
});

test("data:config-send_policy.actions", async (t) => {
  const p = await plexusWith(t, "send_policy:\n  github: {mode: auto}\n");
  assert.deepEqual(p.send_policy.github.actions, {});
  const q = await plexusWith(
    t,
    "send_policy:\n  github: {mode: auto, actions: {push: ask}}\n",
  );
  assert.equal(sendModeFor(q, "github", "push"), "ask");
  assert.equal(sendModeFor(q, "github", "comment"), "auto");
});

test("data:config-send_policy.chat_approval", async (t) => {
  const p = await plexusWith(t, "send_policy:\n  github: {mode: auto}\n");
  assert.equal(p.send_policy.github.chat_approval, false);
  const q = await plexusWith(
    t,
    "send_policy:\n  github: {chat_approval: true}\n",
  );
  assert.equal(q.send_policy.github.chat_approval, true);
});

test("data:config-send_policy.auto_when", async (t) => {
  const p = await plexusWith(t, "send_policy:\n  github: {mode: ask}\n");
  assert.equal(p.send_policy.github.auto_when, undefined);
  const q = await plexusWith(
    t,
    [
      "send_policy:",
      "  github:",
      "    auto_when:",
      "      - name: push-own-branch",
      "        action: push",
      '        target: {repo: ["example-org/*"], branch: ["iter/*", "fix/**"]}',
      "        jobs: [plexus-dev]",
      "        until: 2027-12-31T00:00:00Z",
      "        require: []",
      "      - {name: pr, action: pr.create, require: [pushed_by_job]}",
      "      - {name: both, action: push, require: [plexus_worktree, pushed_by_job]}",
      "",
    ].join("\n"),
  );
  assert.deepEqual(q.send_policy.github.auto_when, [
    {
      name: "push-own-branch",
      action: "push",
      target: { repo: ["example-org/*"], branch: ["iter/*", "fix/**"] },
      jobs: ["plexus-dev"],
      until: "2027-12-31T00:00:00Z",
      require: [],
    },
    { name: "pr", action: "pr.create", require: ["pushed_by_job"] },
    {
      name: "both",
      action: "push",
      require: ["plexus_worktree", "pushed_by_job"],
    },
  ]);
  // Rules do not change the mode itself.
  assert.equal(sendModeFor(q, "github", "push"), "ask");

  const bad = [
    "[{name: a, action: push}, {name: a, action: pr.create}]",
    "[{action: push}]",
    "[{name: a}]",
    '[{name: a, action: ""}]',
    '[{name: "", action: push}]',
    "[{name: a, action: push, colour: red}]",
    "[{name: a, action: push, target: {repo: example-org/app}}]",
    "[{name: a, action: push, target: {repo: [1]}}]",
    "[{name: a, action: push, jobs: plexus-dev}]",
    "[{name: a, action: push, until: tomorrow}]",
    "[{name: a, action: push, until: 2027-12-31}]",
    "[{name: a, action: push, require: [owned]}]",
    "[{name: a, action: push, require: [plexus_worktree, plexus_worktree]}]",
    "[{name: a, action: push, require: plexus_worktree}]",
    "{name: a, action: push}",
  ];
  for (const rules of bad) {
    const { configDir } = await configFolder(t, {
      "plexus.yaml": `${MINIMAL_PLEXUS}send_policy:\n  github:\n    auto_when: ${rules}\n`,
    });
    await rejectsConfig(() => loadPlexusYaml(configDir), {
      layer: "plexus.yaml",
    });
  }
  const { configDir } = await configFolder(t, {
    "plexus.yaml": `${MINIMAL_PLEXUS}send_policy:\n  github:\n    auto_when: [{name: a, action: push}, {name: a, action: push}]\n`,
  });
  await rejectsConfig(() => loadPlexusYaml(configDir), {
    key: "send_policy.github.auto_when",
  });
});

test("data:config-proposals.custom", async (t) => {
  assert.equal((await plexusWith(t, "")).proposals.custom, "ask");
  assert.equal(
    (await plexusWith(t, "proposals: {custom: auto}\n")).proposals.custom,
    "auto",
  );
});

test("data:config-git_commits", async (t) => {
  assert.equal((await plexusWith(t, "")).git_commits, true);
  assert.equal(
    (await plexusWith(t, "git_commits: false\n")).git_commits,
    false,
  );
});

for (const [key, def] of /** @type {const} */ ([
  ["attachments_days", 90],
  ["logs_days", 90],
  ["cache_days", 30],
  ["mail_days", 90],
  ["events_days", 90],
  ["inbox_days", 90],
  ["sessions_days", 90],
])) {
  test(`data:config-retention.${key}`, async (t) => {
    assert.equal(PLEXUS_YAML_DEFAULTS.retention[key], def);
    assert.equal((await plexusWith(t, "")).retention[key], def);
    const p = await plexusWith(t, `retention: {${key}: 5}\n`);
    assert.equal(p.retention[key], 5);
    const { configDir } = await configFolder(t, {
      "plexus.yaml": `${MINIMAL_PLEXUS}retention: {${key}: 0}\n`,
    });
    await rejectsConfig(() => loadPlexusYaml(configDir), {
      key: `retention.${key}`,
      layer: "plexus.yaml",
    });
  });
}

test("data:config-plexus-yaml-unknown-key", async (t) => {
  const { configDir } = await configFolder(t, {
    "plexus.yaml": `${MINIMAL_PLEXUS}surprise: 1\n`,
  });
  await rejectsConfig(() => loadPlexusYaml(configDir), {
    key: "surprise",
    layer: "plexus.yaml",
  });
});

test("data:config-plexus-yaml-missing", async (t) => {
  const { configDir } = await configFolder(t, {});
  await rejectsConfig(() => loadPlexusYaml(configDir), {
    layer: "plexus.yaml",
  });
});

// §3 settings keys

/** @type {Array<[string, unknown, string, unknown]>} key, default, yaml override, overridden value */
const SETTINGS_CASES = [
  ["timezone", "system", "timezone: Europe/London\n", "Europe/London"],
  [
    "working_hours",
    null,
    'working_hours: {days: [mon], start: "22:00", end: "06:00"}\n',
    { days: ["mon"], start: "22:00", end: "06:00" },
  ],
  ["server.port", 7420, "server: {port: 8000}\n", 8000],
  ["jobs.archive_after_days", 14, "jobs: {archive_after_days: 0}\n", 0],
  ["jobs.default_type", "task", "jobs: {default_type: review}\n", "review"],
  [
    "board.columns",
    [],
    "board:\n  columns:\n    - {id: r, title: R, match: {type: [review]}}\n",
    [{ id: "r", title: "R", match: { type: ["review"] } }],
  ],
  ["backup.warn_after_days", 7, "backup: {warn_after_days: 3}\n", 3],
  ["storage.warn_size_gb", 2, "storage: {warn_size_gb: 0.5}\n", 0.5],
  ["sessions.start_timeout", "10m", "sessions: {start_timeout: 5m}\n", "5m"],
  ["sessions.lost_after", "24h", "sessions: {lost_after: 2h}\n", "2h"],
  ["delivery.overdue_after", "15m", "delivery: {overdue_after: 30m}\n", "30m"],
  ["delivery.renotice_after", "15m", "delivery: {renotice_after: 1h}\n", "1h"],
  ["delivery.renotice_after", "15m", "delivery: {renotice_after: 0}\n", 0],
  [
    "delivery.renotice_after",
    "15m",
    "delivery: {renotice_after: null}\n",
    null,
  ],
  ["delivery.renotice_max", 8, "delivery: {renotice_max: 3}\n", 3],
  ["git.author_name", "Plexus", "git: {author_name: Me}\n", "Me"],
  [
    "git.author_email",
    "plexus@localhost",
    "git: {author_email: me@example.com}\n",
    "me@example.com",
  ],
  ["logs.max_file_mb", 20, "logs: {max_file_mb: 50}\n", 50],
  [
    "schedules",
    {},
    "schedules:\n  core:archive: {enabled: false}\n",
    { "core:archive": { enabled: false } },
  ],
];

/**
 * @param {any} obj
 * @param {string} key
 */
function at(obj, key) {
  return key.split(".").reduce((o, k) => o?.[k], obj);
}

for (const [key, def, yaml, value] of SETTINGS_CASES) {
  test(`data:config-${key}`, async (t) => {
    assert.deepEqual(at(SETTINGS_DEFAULTS, key), def);
    const base = await settingsWith(t);
    assert.deepEqual(at(base.settings, key), def);
    assert.equal(base.sources[key], "core");
    const set = await settingsWith(t, { settings: yaml });
    assert.deepEqual(at(set.settings, key), value);
    if (key !== "schedules") {
      assert.equal(set.sources[key], "config/settings.yaml");
    }
  });
}

test("data:config-settings-plugins", async (t) => {
  assert.deepEqual(SETTINGS_DEFAULTS.plugins, {});
  const r = await settingsWith(t, {
    settings: "plugins:\n  integration-github: {user: a, repos: [x]}\n",
    local: "plugins:\n  integration-github: {user: b}\n",
    packageDefaults: [
      {
        packageId: "pack",
        pluginId: "integration-github",
        defaults: { user: "default", poll: true },
      },
    ],
  });
  assert.deepEqual(r.settings.plugins["integration-github"], {
    user: "b",
    repos: ["x"],
    poll: true,
  });
  assert.equal(r.sources["plugins.integration-github.poll"], "package pack");
  assert.equal(
    r.sources["plugins.integration-github.repos"],
    "config/settings.yaml",
  );
  assert.equal(
    r.sources["plugins.integration-github.user"],
    "config/local.yaml",
  );
});

test("data:config-settings-unknown-key", async (t) => {
  await rejectsConfig(() => settingsWith(t, { settings: "surprise: 1\n" }), {
    key: "surprise",
    layer: "config/settings.yaml",
  });
  await rejectsConfig(
    () => settingsWith(t, { local: "server: {port: 80}\n" }),
    { key: "server.port", layer: "config/local.yaml" },
  );
});

test("data:config-layering-order", async (t) => {
  const r = await settingsWith(t, {
    settings:
      "server: {port: 7500}\ntimezone: Europe/London\nbackup: {warn_after_days: 3}\n",
    local: "server: {port: 7600}\ntimezone: UTC\n",
    env: { PLEXUS_CONFIG__SERVER__PORT: "7700" },
  });
  assert.equal(r.settings.server.port, 7700);
  assert.equal(r.sources["server.port"], "environment");
  assert.equal(r.settings.timezone, "UTC");
  assert.equal(r.sources.timezone, "config/local.yaml");
  assert.equal(r.settings.backup.warn_after_days, 3);
  assert.equal(r.sources["backup.warn_after_days"], "config/settings.yaml");
  assert.equal(r.settings.logs.max_file_mb, 20);
  assert.equal(r.sources["logs.max_file_mb"], "core");
});

test("plan:BD1-rows board.rows is a settings key: valid rows load, a bad section is refused", async (t) => {
  const ok = await settingsWith(t, {
    settings:
      "board:\n  rows:\n    - id: r\n      title: R\n      collapsed: true\n      sections:\n        - {id: s, title: S, match: {type: [review], status: [todo]}}\n",
  });
  assert.equal(ok.settings.board.rows[0].collapsed, true);
  assert.deepEqual(ok.settings.board.rows[0].sections[0].match, {
    type: ["review"],
    status: ["todo"],
  });
  assert.equal(ok.settings.board.rows[0].sections[0].match.status.length, 1);
  await rejectsConfig(() =>
    settingsWith(t, {
      settings:
        "board:\n  rows:\n    - id: r\n      title: R\n      sections:\n        - {id: s, title: S, match: {color: [red]}}\n",
    }),
  );
});

test("data:config-layering-replace-whole", async (t) => {
  const r = await settingsWith(t, {
    settings:
      'working_hours: {days: [mon, tue], start: "08:00", end: "17:00"}\nboard:\n  columns:\n    - {id: a, title: A, match: {type: [x]}}\n    - {id: b, title: B, match: {type: [y]}}\n',
    local:
      "working_hours: null\nboard:\n  columns:\n    - {id: c, title: C, match: {type: [z]}}\n",
  });
  assert.equal(r.settings.working_hours, null);
  assert.equal(r.sources.working_hours, "config/local.yaml");
  assert.deepEqual(
    r.settings.board.columns.map((/** @type {any} */ c) => c.id),
    ["c"],
  );
});

// §5 environment variables

test("data:config-PLEXUS_CONFIG_DIR", () => {
  for (const platform of ["darwin", "linux"]) {
    assert.equal(
      resolveConfigDir({
        env: { PLEXUS_CONFIG_DIR: "/srv/plexus-config" },
        platform,
        home: "/home/u",
      }),
      "/srv/plexus-config",
    );
  }
  assert.equal(
    resolveConfigDir({
      env: { PLEXUS_CONFIG_DIR: "D:\\plexus\\config", APPDATA: "C:\\x" },
      platform: "win32",
      home: "C:\\Users\\u",
    }),
    "D:\\plexus\\config",
  );
  assert.throws(
    () =>
      resolveConfigDir({
        env: { PLEXUS_CONFIG_DIR: "relative/dir" },
        platform: "linux",
        home: "/home/u",
      }),
    ConfigError,
  );
});

test("data:config-PLEXUS_DATA", async (t) => {
  const { configDir, rootDir } = await configFolder(t, {
    "location.json": JSON.stringify({ data: path.join(path.sep, "elsewhere") }),
  });
  const dataPath = path.join(rootDir, "env-data");
  const r = await resolveDataDir({
    env: { PLEXUS_DATA: dataPath },
    platform: LOCAL_PLATFORM,
    home: path.join(rootDir, "home"),
    configDir,
  });
  assert.deepEqual(r, { path: dataPath, source: "PLEXUS_DATA" });
  await rejectsConfig(() =>
    resolveDataDir({
      env: { PLEXUS_DATA: "relative" },
      platform: LOCAL_PLATFORM,
      home: path.join(rootDir, "home"),
      configDir,
    }),
  );
});

test("data:config-PLEXUS_TOKEN", async (t) => {
  const r = await settingsWith(t, { env: { PLEXUS_TOKEN: "abc" } });
  assert.deepEqual(r.settings, SETTINGS_DEFAULTS);
  assert.deepEqual(parseEnvOverrides({ PLEXUS_TOKEN: "abc" }), {});
});

test("data:config-PLEXUS_CONFIG__PATH", async (t) => {
  assert.deepEqual(
    parseEnvOverrides({
      PLEXUS_CONFIG__SERVER__PORT: "7421",
      PLEXUS_CONFIG__TIMEZONE: "Europe/Paris",
      PLEXUS_CONFIG__WORKING_HOURS:
        '{days: [mon], start: "09:00", end: "17:00"}',
      PLEXUS_CONFIG__STORAGE__WARN_SIZE_GB: "1.5",
      HOME: "/ignored",
    }),
    {
      server: { port: 7421 },
      timezone: "Europe/Paris",
      working_hours: { days: ["mon"], start: "09:00", end: "17:00" },
      storage: { warn_size_gb: 1.5 },
    },
  );
  const r = await settingsWith(t, {
    env: { PLEXUS_CONFIG__JOBS__ARCHIVE_AFTER_DAYS: "3" },
  });
  assert.equal(r.settings.jobs.archive_after_days, 3);
  assert.equal(r.sources["jobs.archive_after_days"], "environment");
  // A key that does not exist fails.
  assert.throws(
    () => parseEnvOverrides({ PLEXUS_CONFIG__SERVER__HOST: "x" }),
    ConfigError,
  );
  // plugins.<id> and schedules.<entry-id> keys cannot be overridden.
  assert.throws(
    () => parseEnvOverrides({ PLEXUS_CONFIG__PLUGINS__HOST_ORCA__X: "1" }),
    ConfigError,
  );
  // Block collections are not accepted; only scalars and flow collections.
  assert.throws(
    () => parseEnvOverrides({ PLEXUS_CONFIG__SERVER: "port: 7000" }),
    ConfigError,
  );
  // An invalid override value fails, naming the key and the environment layer.
  await rejectsConfig(
    () => settingsWith(t, { env: { PLEXUS_CONFIG__SERVER__PORT: "80" } }),
    { key: "server.port", layer: "environment" },
  );
});

test("data:config-PLEXUS_SECRET_NAME", async (t) => {
  const r = await settingsWith(t, { env: { PLEXUS_SECRET_GITHUB: "s3cret" } });
  assert.deepEqual(r.settings, SETTINGS_DEFAULTS);
  assert.ok(!JSON.stringify(r).includes("s3cret"));
});

// S2: plexus.yaml is not layered

test("data:config-plexus-yaml-not-layered", async (t) => {
  const { configDir } = await configFolder(t, {
    "plexus.yaml": MINIMAL_PLEXUS,
    "config/local.yaml": "server: {port: 7421}\n",
  });
  // GIT_COMMITS is not a settings key, so the override fails start-up.
  await rejectsConfig(() =>
    loadConfig({
      env: {
        PLEXUS_CONFIG_DIR: configDir,
        PLEXUS_CONFIG__GIT_COMMITS: "false",
      },
      platform: LOCAL_PLATFORM,
      home: path.join(configDir, "..", "home"),
    }),
  );

  const { configDir: dir2 } = await configFolder(t, {
    "plexus.yaml": MINIMAL_PLEXUS,
    "config/local.yaml": "git_commits: false\n",
  });
  await rejectsConfig(
    () =>
      loadConfig({
        env: { PLEXUS_CONFIG_DIR: dir2 },
        platform: LOCAL_PLATFORM,
        home: path.join(dir2, "..", "home"),
      }),
    { key: "git_commits", layer: "config/local.yaml" },
  );

  const { configDir: dir3 } = await configFolder(t, {
    "plexus.yaml": MINIMAL_PLEXUS,
  });
  const ok = await loadConfig({
    env: { PLEXUS_CONFIG_DIR: dir3, PLEXUS_CONFIG__SERVER__PORT: "7999" },
    platform: LOCAL_PLATFORM,
    home: path.join(dir3, "..", "home"),
  });
  assert.equal(ok.plexus.git_commits, true);
  assert.equal(ok.settings.server.port, 7999);
  assert.equal("server" in ok.plexus, false);
});

// S15: data folder discovery

test("data:config-discovery-order", async (t) => {
  const { configDir, rootDir } = await configFolder(t, {});
  const home = path.join(rootDir, "home");
  const fromLocation = path.join(rootDir, "located");
  const fromEnv = path.join(rootDir, "env");
  const base = { platform: LOCAL_PLATFORM, home, configDir };

  assert.deepEqual(await resolveDataDir({ ...base, env: {} }), {
    path: path.join(home, "plexus", "data"),
    source: "default",
  });

  await fs.writeFile(
    path.join(configDir, "location.json"),
    JSON.stringify({ data: fromLocation }),
  );
  assert.deepEqual(await resolveDataDir({ ...base, env: {} }), {
    path: fromLocation,
    source: "location.json",
  });

  assert.deepEqual(
    await resolveDataDir({ ...base, env: { PLEXUS_DATA: fromEnv } }),
    { path: fromEnv, source: "PLEXUS_DATA" },
  );

  await fs.writeFile(path.join(configDir, "location.json"), "{not json");
  await rejectsConfig(() => resolveDataDir({ ...base, env: {} }), {
    layer: "location.json",
  });
  await fs.writeFile(
    path.join(configDir, "location.json"),
    JSON.stringify({ data: "relative/path" }),
  );
  await rejectsConfig(() => resolveDataDir({ ...base, env: {} }), {
    key: "data",
    layer: "location.json",
  });
});

// §6 config folder per OS

test("data:config-config-dir-darwin", () => {
  assert.equal(
    resolveConfigDir({ env: {}, platform: "darwin", home: "/Users/u" }),
    "/Users/u/Library/Application Support/plexus",
  );
});

test("data:config-config-dir-win32", () => {
  assert.equal(
    resolveConfigDir({
      env: { APPDATA: "C:\\Users\\u\\AppData\\Roaming" },
      platform: "win32",
      home: "C:\\Users\\u",
    }),
    "C:\\Users\\u\\AppData\\Roaming\\plexus",
  );
  assert.throws(
    () =>
      resolveConfigDir({ env: {}, platform: "win32", home: "C:\\Users\\u" }),
    ConfigError,
  );
});

test("data:config-config-dir-linux", () => {
  assert.equal(
    resolveConfigDir({ env: {}, platform: "linux", home: "/home/u" }),
    "/home/u/.config/plexus",
  );
  assert.equal(
    resolveConfigDir({
      env: { XDG_CONFIG_HOME: "/xdg" },
      platform: "linux",
      home: "/home/u",
    }),
    "/xdg/plexus",
  );
});

test("data:config-data-dir-default-per-os", async (t) => {
  const { configDir } = await configFolder(t, {});
  const absent = path.join(configDir, "absent");
  assert.equal(
    (
      await resolveDataDir({
        env: {},
        platform: "win32",
        home: "C:\\Users\\u",
        configDir: absent,
      })
    ).path,
    "C:\\Users\\u\\plexus\\data",
  );
  assert.equal(
    (
      await resolveDataDir({
        env: {},
        platform: "darwin",
        home: "/Users/u",
        configDir: absent,
      })
    ).path,
    "/Users/u/plexus/data",
  );
});

test("iter:DATA-DEFAULT-1 an install in ~/plexus-data stays there, and data is not put inside a checkout at ~/plexus", async (t) => {
  const { rootDir } = await configFolder(t, {});
  const home = path.join(rootDir, "home");
  const old = path.join(home, "plexus-data");
  const now = path.join(home, "plexus", "data");
  assert.equal(defaultDataDir(home), now);
  // An empty folder of that name is no data folder.
  await fs.mkdir(old, { recursive: true });
  assert.equal(defaultDataDir(home), now);
  await fs.mkdir(path.join(old, ".git"));
  assert.equal(defaultDataDir(home), old);
  await fs.rm(old, { recursive: true });
  await fs.mkdir(path.join(home, "plexus", ".git"), { recursive: true });
  assert.equal(defaultDataDir(home), old);
});

// Example config folder

test("data:config-example-folder", async () => {
  const r = await loadConfig({
    env: { PLEXUS_CONFIG_DIR: EXAMPLE_DIR },
    platform: LOCAL_PLATFORM,
    home: path.join(EXAMPLE_DIR, "no-home"),
  });
  assert.equal(r.configDir, EXAMPLE_DIR);
  assert.equal(r.dataDir, path.normalize("/home/dev/plexus-data"));
  assert.equal(r.dataDirSource, "location.json");
  assert.equal(r.plexus.host, "orca");
  assert.equal(r.plexus.retention.cache_days, 30);
  assert.equal(r.plexus.retention.attachments_days, 90);
  assert.equal(sendModeFor(r.plexus, "github", "push"), "ask");
  assert.equal(sendModeFor(r.plexus, "github", "comment"), "auto");
  assert.equal(sendModeFor(r.plexus, "github", "merge"), "ask");
  assert.equal(r.settings.server.port, 7421);
  assert.equal(r.sources["server.port"], "config/local.yaml");
  assert.equal(r.settings.timezone, "Europe/London");
  assert.equal(r.settings.jobs.default_type, "task");
  assert.equal(r.settings.board.columns.length, 2);
  assert.deepEqual(r.settings.schedules["poll:integration-github"], {
    interval: "10m",
    working_hours: true,
  });
  assert.equal(r.settings.plugins["integration-github"].user, "example-dev");
  assert.equal(
    r.settings.plugins["host-orca"].worktree_root,
    "/home/dev/src/worktrees",
  );
});

test("plan:FU-6-2 PLEXUS_CONFIG__PLUGINS and PLEXUS_CONFIG__SCHEDULES cannot override a whole id-keyed map (SCR-009)", () => {
  for (const [name, key] of [
    ["PLEXUS_CONFIG__PLUGINS", "plugins"],
    ["PLEXUS_CONFIG__SCHEDULES", "schedules"],
  ]) {
    assert.throws(
      () => parseEnvOverrides({ [name]: "{}" }),
      (/** @type {any} */ err) =>
        err instanceof ConfigError &&
        err.key === key &&
        err.layer === "environment",
      name,
    );
  }
});

test("plan:NO-REVIEWER-1 a plexus.yaml with reviewer mode still loads: review means ask, never auto, and the other keys are ignored", async (t) => {
  const p = await plexusWith(
    t,
    "send_policy:\n  github: {mode: review, reviewer: code}\n  slack: {mode: auto, actions: {post: review, react: auto}}\nreviewers:\n  code: {skill: review-outward, tier: deep}\nagent_mcp:\n  reviewer:\n    stash: {access: write}\n",
  );
  assert.equal(sendModeFor(p, "github", "comment"), "ask");
  assert.equal(sendModeFor(p, "slack", "post"), "ask");
  assert.equal(sendModeFor(p, "slack", "react"), "auto");
  assert.equal(sendModeFor(p, "slack", "other"), "auto");
  assert.equal("reviewer" in p.send_policy.github, false);
  assert.equal("reviewers" in p, false);
  assert.deepEqual(p.agent_mcp, {});
});

test("plan:NO-REVIEWER-2 a settings file with the removed review block still loads", async (t) => {
  const { configDir } = await configFolder(t, {
    "config/settings.yaml":
      "timezone: UTC\nreview: {decision_timeout_minutes: 5}\n",
  });
  const r = await loadSettings({ configDir, env: {} });
  assert.equal(r.settings.timezone, "UTC");
  assert.equal("review" in r.settings, false);
});

test("iter:DIRECT-WORK-5 the mode of an action: project, outlet, direct default, outlet mode", async (t) => {
  const none = await plexusWith(t, "");
  assert.deepEqual([...directActions(none)].sort(), [
    "github/ci.rerun",
    "github/pr.create",
    "github/push",
  ]);
  assert.equal(sendModeFor(none, "github", "pr.merge"), "ask");
  assert.equal(sendModeFor(none, "slack", "push"), "ask");

  const p = await plexusWith(
    t,
    [
      "send_policy:",
      "  github:",
      "    actions: {push: ask, comment: direct}",
      "    projects:",
      "      apollo: {actions: {push: direct, pr.create: deny}}",
      "",
    ].join("\n"),
  );
  assert.equal(sendModeFor(p, "github", "push"), "ask");
  assert.equal(sendModeFor(p, "github", "push", "apollo"), "direct");
  assert.equal(sendModeFor(p, "github", "push", "other"), "ask");
  assert.deepEqual([...directActions(p)].sort(), [
    "github/ci.rerun",
    "github/comment",
    "github/pr.create",
  ]);
  assert.deepEqual([...directActions(p, "apollo")].sort(), [
    "github/ci.rerun",
    "github/comment",
    "github/push",
  ]);

  const denied = await plexusWith(t, "send_policy:\n  github: {mode: deny}\n");
  assert.equal(sendModeFor(denied, "github", "push"), "deny");
  assert.equal(directActions(denied).size, 0);
  await assert.rejects(
    plexusWith(t, "send_policy:\n  github: {mode: direct}\n"),
  );
});

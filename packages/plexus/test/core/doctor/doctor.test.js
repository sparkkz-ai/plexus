// OP-3a: the doctor framework and its first checks (behaviour `doctor.md`,
// data `operations.md` section 4, API `commands/doctor.md`).

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {
  createDoctorCommands,
  createOfflineDoctor,
  LIVE_CHECKS,
  runDoctor,
} from "../../../src/core/doctor/index.js";
import { REGISTRY } from "../../../src/core/registry/index.js";
import { NOT_IMPLEMENTED } from "../../../src/core/registry/stubs.js";
import { compileCustomSchema } from "../../../src/core/schemas/index.js";
import {
  openStateDb,
  stateDbPath,
} from "../../../src/core/store/state/index.js";
import { GITIGNORE_LINES } from "../../../src/core/write/index.js";
import { runCli } from "../../../src/front/cli/index.js";
import { runGit } from "../../helpers/git.js";
import {
  createClock,
  createTempFolders,
  initGitRepo,
  onlyOn,
  skipOn,
} from "../../helpers/index.js";

const USER_TOKEN_VALUE = `pxu_${"Q".repeat(43)}`;
const JOB_ID = "node22";
const PACKAGE_ID = "example-pack";
const PLUGIN_ID = "integration-example";

const PLEXUS_YAML = `format_version: 5
migrations: [0001-initial, 0002-ref-cache-detail, 0003-watch-cache, 0004-quick-sessions, 0005-one-home]
host: fake
runtime: fake
plugins: [host-fake, runtime-fake]
`;

const JOB_MD = `---
type: task
status: waiting
title: Upgrade the build to Node 22
refs: []
labels: []
waiting_on: CI runner image
rank: a0V
created: 2027-03-02T09:14:00+00:00
ext: {}
---
## Card

Waiting for the CI runner image.
`;

/**
 * A fake secret store: `status` answers from the accounts given.
 * @param {Record<string, string>} values
 */
function fakeSecrets(values) {
  return {
    /** @param {string} account */
    async status(account) {
      return { present: account in values, backend: "env" };
    },
    /** @param {string} account */
    async get(account) {
      return values[account] ?? null;
    },
  };
}

/**
 * A clean installation: both folders git repositories with their
 * `.gitignore` lines, plexus.yaml, `state.db`, the agent file token, and one
 * job; everything committed.
 * @param {import("node:test").TestContext} t
 */
async function install(t) {
  const folders = await createTempFolders(t);
  const { dataDir, configDir } = folders;
  /** @param {string} file @param {string} text */
  const write = async (file, text) => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text);
  };
  await initGitRepo(dataDir);
  await initGitRepo(configDir);
  await write(path.join(configDir, "plexus.yaml"), PLEXUS_YAML);
  await write(
    path.join(configDir, ".gitignore"),
    `${GITIGNORE_LINES.config.join("\n")}\n`,
  );
  await write(
    path.join(dataDir, ".gitignore"),
    `${GITIGNORE_LINES.data.join("\n")}\n`,
  );
  await write(path.join(dataDir, "jobs", JOB_ID, "job.md"), JOB_MD);
  const clock = createClock("2027-03-03T09:00:00.000Z");
  const db = openStateDb({ dbPath: stateDbPath(dataDir), clock });
  // A recent backup, so the clean install has no `backup` finding (OP-3b).
  db.db
    .prepare("INSERT INTO meta (key, value) VALUES ('last_backup_at', ?)")
    .run(String(clock.nowMs()));
  await db.close();
  const token = path.join(dataDir, ".plexus", "agent.token");
  await write(token, `pxa_${"A".repeat(43)}\n`);
  await fs.chmod(token, 0o600);
  for (const dir of [dataDir, configDir]) {
    await runGit(dir, ["add", "-A"]);
    await runGit(dir, ["commit", "-m", "init"]);
  }
  const secrets = fakeSecrets({ "user-token": USER_TOKEN_VALUE });
  /** @param {Record<string, any>} [over] */
  const run = (over = {}) =>
    runDoctor({
      dataDir,
      configDir,
      env: {},
      platform: process.platform,
      nodeVersion: "22.18.0",
      secrets,
      now: () => clock.nowMs(),
      ...over,
    });
  return { ...folders, write, run, secrets };
}

/**
 * Installs a package with one integration plugin that has a config schema;
 * the package declares a secret.
 * @param {Awaited<ReturnType<typeof install>>} f
 */
async function installPackage(f) {
  const dir = path.join(f.dataDir, ".plexus", "packages", PACKAGE_ID);
  await f.write(
    path.join(dir, "plexus-extension.yaml"),
    `id: ${PACKAGE_ID}
version: 1.0.0
secrets: [example_token]
plugins:
  - id: ${PLUGIN_ID}
    interface: integration
    entry: {command: node, args: [plugin.js]}
    config_schema: config.schema.json
`,
  );
  await f.write(
    path.join(dir, "config.schema.json"),
    JSON.stringify({
      type: "object",
      properties: { poll_minutes: { type: "integer", minimum: 1 } },
      additionalProperties: false,
    }),
  );
  await f.write(
    path.join(f.configDir, "plexus.yaml"),
    `${PLEXUS_YAML}packages:\n  - {id: ${PACKAGE_ID}, source: "${PACKAGE_ID}@1.0.0", version: 1.0.0}\n`,
  );
}

/** @param {{ findings: any[] }} r @param {string} check */
const of = (r, check) => r.findings.filter((f) => f.check === check);

/** @param {{ findings: any[] }} r */
const failing = (r) =>
  r.findings.filter((f) => f.severity === "error" || f.severity === "warn");

/**
 * The sha256 of every file under a folder, by relative path.
 * @param {string} root
 */
async function hashes(root) {
  /** @type {Record<string, string>} */
  const out = {};
  /** @param {string} dir */
  async function walk(dir) {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) await walk(abs);
      else if (e.isFile()) {
        out[path.relative(root, abs)] = createHash("sha256")
          .update(await fs.readFile(abs))
          .digest("hex");
      }
    }
  }
  await walk(root);
  return out;
}

/**
 * Runs the CLI with the server stopped and this item's offline doctor.
 * @param {Awaited<ReturnType<typeof install>>} f
 * @param {string[]} argv
 * @param {string} [nodeVersion]
 */
async function cli(f, argv, nodeVersion = "22.18.0") {
  let stdout = "";
  let stderr = "";
  const env = { PLEXUS_DATA: f.dataDir, PLEXUS_CONFIG_DIR: f.configDir };
  const code = await runCli(argv, {
    env,
    homedir: f.rootDir,
    cwd: f.rootDir,
    stdout: { write: (s) => (stdout += s) },
    stderr: { write: (s) => (stderr += s) },
    offlineDoctor: createOfflineDoctor({
      env,
      platform: process.platform,
      home: f.rootDir,
      nodeVersion,
      secrets: f.secrets,
    }),
  });
  return { code, stdout, stderr };
}

test("behaviour:DR-01 Node 20: one node error and exit 9", async (t) => {
  const f = await install(t);
  const r = await f.run({ nodeVersion: "20.11.1" });
  assert.equal(r.ok, false);
  assert.deepEqual(r.findings, [
    {
      check: "node",
      severity: "error",
      message: "Node 20.11.1 is older than 22.18",
      fix: "Install Node 22.18 or later",
    },
  ]);

  const c = await cli(f, ["--json", "doctor"], "20.11.1");
  assert.equal(c.code, 9);
  const findings = JSON.parse(c.stdout).result.findings;
  assert.equal(of({ findings }, "node").length, 1);
  assert.deepEqual(
    findings.map((/** @type {any} */ x) => x.check),
    ["node", "server"],
  );
});

test("behaviour:DR-02 server stopped: offline checks run, live checks skipped, server error, exit 9", async (t) => {
  const f = await install(t);
  // A tracked change shows that the offline checks ran.
  await fs.appendFile(
    path.join(f.dataDir, "jobs", JOB_ID, "job.md"),
    "More.\n",
  );
  const c = await cli(f, ["--json", "doctor"]);
  assert.equal(c.code, 9);
  const result = JSON.parse(c.stdout).result;
  assert.equal(result.ok, false);
  assert.ok(LIVE_CHECKS.length > 0);
  for (const id of LIVE_CHECKS) {
    assert.deepEqual(of(result, id), [
      {
        check: id,
        severity: "info",
        message: "server not running; live check skipped",
        fix: null,
      },
    ]);
  }
  assert.deepEqual(of(result, "server"), [
    {
      check: "server",
      severity: "error",
      message: "Server not running",
      fix: "plexus start",
    },
  ]);
  const git = of(result, "git_uncommitted");
  assert.equal(git.length, 1);
  assert.equal(git[0].severity, "info");
  assert.equal(git[0].fix, "plexus start");
});

test("behaviour:DR-03 a card with status blocked: schema names the file and /status", async (t) => {
  const f = await install(t);
  const card = path.join(f.dataDir, "jobs", JOB_ID, "job.md");
  await fs.writeFile(
    card,
    JOB_MD.replace("status: waiting", "status: blocked"),
  );
  const r = await f.run();
  const schema = of(r, "schema");
  assert.equal(schema.length, 1);
  assert.equal(schema[0].severity, "error");
  assert.match(schema[0].message, /jobs\/node22\/job\.md/);
  assert.match(schema[0].message, /\/status/);
  assert.match(schema[0].fix, /^Edit jobs\/node22\/job\.md: \/status /);
  assert.equal(r.ok, false);
});

test("behaviour:DR-04 a plugin setting in config/local.yaml that fails its schema: config names the key and the file", async (t) => {
  const f = await install(t);
  await installPackage(f);
  await f.write(
    path.join(f.configDir, "config", "local.yaml"),
    `plugins:\n  ${PLUGIN_ID}:\n    poll_minutes: often\n`,
  );
  const r = await f.run({
    secrets: fakeSecrets({
      "user-token": USER_TOKEN_VALUE,
      "secret:example_token": "x",
    }),
  });
  const config = of(r, "config").filter((x) => x.severity === "error");
  assert.equal(config.length, 1);
  const key = `plugins.${PLUGIN_ID}.poll_minutes`;
  assert.match(config[0].message, /config\/local\.yaml/);
  assert.ok(config[0].message.includes(key));
  assert.equal(config[0].fix, `Edit config/local.yaml: ${key}`);
});

test("behaviour:DR-08 doctor leaves both folders and state.db unchanged", async (t) => {
  const f = await install(t);
  await installPackage(f);
  await fs.writeFile(
    path.join(f.dataDir, "jobs", JOB_ID, "job.md"),
    JOB_MD.replace("status: waiting", "status: blocked"),
  );
  await fs.writeFile(path.join(f.configDir, "notes.txt"), "uncommitted\n");
  const before = [await hashes(f.dataDir), await hashes(f.configDir)];
  assert.ok(before[0][path.join(".plexus", "state.db")]);
  await f.run();
  await f.run({ live: {} });
  await cli(f, ["--json", "doctor"]);
  assert.deepEqual(
    [await hashes(f.dataDir), await hashes(f.configDir)],
    before,
  );
});

test("behaviour:DR-09 a missing declared secret is named and no secret value is printed", async (t) => {
  const f = await install(t);
  await installPackage(f);
  const r = await f.run();
  const secrets = of(r, "secrets");
  assert.equal(secrets.length, 1);
  assert.equal(secrets[0].severity, "error");
  assert.match(secrets[0].message, /example_token/);
  assert.equal(secrets[0].fix, "plexus secret set example_token");
  const c = await cli(f, ["--json", "doctor"]);
  assert.match(c.stdout, /example_token/);
  assert.ok(!c.stdout.includes(USER_TOKEN_VALUE));
  assert.ok(!JSON.stringify(r).includes(USER_TOKEN_VALUE));
});

test("behaviour:DR-10 --json findings validate against the registry's Finding schema", async (t) => {
  const f = await install(t);
  await installPackage(f);
  await fs.writeFile(
    path.join(f.dataDir, "jobs", JOB_ID, "job.md"),
    JOB_MD.replace("status: waiting", "status: blocked"),
  );
  await fs.rm(path.join(f.dataDir, ".plexus", "agent.token"));
  const c = await cli(f, ["--json", "doctor"]);
  const result = JSON.parse(c.stdout).result;
  assert.ok(result.findings.length > 5);
  const check = compileCustomSchema(REGISTRY.$defs.Finding);
  for (const finding of result.findings) {
    const v = check(finding);
    assert.ok(v.ok, `${JSON.stringify(finding)}: ${JSON.stringify(v.errors)}`);
  }
});

test("plan:OP-3a-1 a clean install has no failing finding; only and strict", async (t) => {
  const f = await install(t);
  const r = await f.run({ live: {} });
  assert.deepEqual(failing(r), []);
  assert.equal(r.ok, true);

  await f.write(
    path.join(f.configDir, "config", "settings.yaml"),
    "plugins:\n  nowhere:\n    x: 1\n",
  );
  const warned = await f.run({ live: {}, only: ["config"] });
  assert.ok(warned.findings.length > 0);
  assert.ok(warned.findings.every((x) => x.check === "config"));
  assert.equal(of(warned, "config")[0].severity, "warn");
  assert.equal(warned.ok, true);
  const strict = await f.run({ live: {}, only: ["config"], strict: true });
  assert.equal(strict.ok, false);
});

test("plan:OP-3a-2 node: 22.18 or later passes", async (t) => {
  const f = await install(t);
  for (const v of ["22.18.0", "22.20.1", "23.0.0", "24.1.0"]) {
    assert.deepEqual(of(await f.run({ nodeVersion: v }), "node"), [], v);
  }
  for (const v of ["22.12.9", "18.19.0"]) {
    const r = await f.run({ nodeVersion: v });
    assert.equal(r.findings.length, 1, v);
    assert.equal(r.findings[0].check, "node");
  }
});

test("plan:OP-3a-3 format_version: user_version 5 and format_version 6 (MG-06)", async (t) => {
  const f = await install(t);
  await fs.writeFile(
    path.join(f.configDir, "plexus.yaml"),
    PLEXUS_YAML.replace("format_version: 5", "format_version: 6"),
  );
  const r = await f.run();
  const found = of(r, "format_version");
  assert.ok(found.length >= 1);
  assert.ok(found.every((x) => x.severity === "error"));
  assert.ok(found.some((x) => /user_version 5/.test(x.message)));
  assert.equal(r.ok, false);
});

test("plan:OP-3a-4 store: git repositories, .gitignore lines, state.db", async (t) => {
  const f = await install(t);
  await fs.writeFile(
    path.join(f.configDir, ".gitignore"),
    "/config/local.yaml\n",
  );
  let r = await f.run();
  const store = of(r, "store");
  assert.equal(store.length, 1);
  assert.equal(store[0].severity, "error");
  assert.match(store[0].message, /\/location\.json/);
  assert.equal(store[0].fix, "plexus restart");

  await fs.rm(path.join(f.dataDir, ".git"), {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
  r = await f.run();
  assert.ok(
    of(r, "store").some(
      (x) => x.severity === "error" && /not a git repository/.test(x.message),
    ),
  );

  await fs.writeFile(stateDbPath(f.dataDir), "not a database");
  r = await f.run();
  assert.ok(
    of(r, "store").some(
      (x) => /state\.db/.test(x.message) && x.severity === "error",
    ),
  );
});

skipOn(
  ["win32"],
  "plan:OP-3a-5 store: a symbolic link that leaves its folder warns",
  async (t) => {
    const f = await install(t);
    await fs.symlink(f.rootDir, path.join(f.dataDir, "jobs", JOB_ID, "out"));
    const r = await f.run();
    const store = of(r, "store");
    assert.equal(store.length, 1);
    assert.equal(store[0].severity, "warn");
    assert.equal(store[0].fix, `Remove jobs/${JOB_ID}/out`);
  },
);

test("plan:OP-3a-6 secrets: agent file token and user credential", async (t) => {
  const f = await install(t);
  let r = await f.run({ secrets: fakeSecrets({}) });
  assert.deepEqual(
    of(r, "secrets").map((x) => x.fix),
    ["plexus init"],
  );
  await fs.rm(path.join(f.dataDir, ".plexus", "agent.token"));
  r = await f.run();
  assert.deepEqual(
    of(r, "secrets").map((x) => x.fix),
    ["plexus restart"],
  );
  assert.equal(of(r, "secrets")[0].severity, "error");
});

onlyOn(
  ["darwin", "linux"],
  "plan:OP-3a-7 secrets: an agent file token that is not owner-only",
  async (t) => {
    const f = await install(t);
    await fs.chmod(path.join(f.dataDir, ".plexus", "agent.token"), 0o644);
    const r = await f.run();
    assert.deepEqual(
      of(r, "secrets").map((x) => x.fix),
      ["plexus restart"],
    );
  },
);

test("plan:OP-3a-8 config: plexus.yaml, keys of plugins not installed, git_commits false", async (t) => {
  const f = await install(t);
  await fs.appendFile(
    path.join(f.configDir, "plexus.yaml"),
    "git_commits: false\n",
  );
  let r = await f.run();
  assert.deepEqual(
    of(r, "config").map((x) => x.severity),
    ["info"],
  );
  await fs.writeFile(
    path.join(f.configDir, "plexus.yaml"),
    "format_version: 1\n",
  );
  r = await f.run();
  const errors = of(r, "config").filter((x) => x.severity === "error");
  assert.equal(errors.length, 1);
  assert.match(errors[0].fix, /^Edit .*plexus\.yaml/);
});

test("behaviour:DOCTOR-PLUGIN-1 config: plugins.<id> of an enabled first-party plugin is not reported as not installed", async (t) => {
  const f = await install(t);
  await fs.writeFile(
    path.join(f.configDir, "plexus.yaml"),
    `${PLEXUS_YAML.replace("[host-fake, runtime-fake]", "[host-fake, runtime-fake, integration-github]")}`,
  );
  await f.write(
    path.join(f.configDir, "config", "settings.yaml"),
    "plugins:\n  integration-github:\n    me: example-user\n  integration-jira:\n    site: example.com\n",
  );
  const r = await f.run();
  const warns = of(r, "config")
    .filter((x) => x.severity === "warn")
    .map((x) => x.message);
  assert.equal(warns.length, 1);
  assert.match(
    warns[0],
    /plugins\.integration-jira is set but plugin integration-jira is not installed/,
  );
});

test("plan:OP-3a-9 git_uncommitted: only while the server is stopped", async (t) => {
  const f = await install(t);
  await fs.appendFile(path.join(f.configDir, "plexus.yaml"), "# note\n");
  let r = await f.run();
  assert.equal(of(r, "git_uncommitted").length, 1);
  assert.match(of(r, "git_uncommitted")[0].message, /plexus\.yaml/);
  r = await f.run({ live: {} });
  assert.deepEqual(of(r, "git_uncommitted"), []);
  // An untracked file is not a tracked change.
  await runGit(f.configDir, ["checkout", "--", "plexus.yaml"]);
  await fs.writeFile(path.join(f.configDir, "new.txt"), "x\n");
  r = await f.run();
  assert.deepEqual(of(r, "git_uncommitted"), []);
});

test("plan:OP-3a-10 size: the data folder above storage.warn_size_gb", async (t) => {
  const f = await install(t);
  await f.write(
    path.join(f.configDir, "config", "settings.yaml"),
    "storage:\n  warn_size_gb: 0.000001\n",
  );
  const r = await f.run();
  const size = of(r, "size");
  assert.equal(size.length, 1);
  assert.equal(size[0].severity, "warn");
  assert.equal(
    size[0].fix,
    "Lower retention, or compact history from the dashboard",
  );
});

test("plan:OP-3a-11 doctor.run in the server: live findings, no git_uncommitted, no stub", async (t) => {
  const f = await install(t);
  assert.ok(!NOT_IMPLEMENTED.includes("doctor.run"));
  await fs.appendFile(path.join(f.configDir, "plexus.yaml"), "# note\n");
  /** @type {import("../../../src/core/doctor/checks.js").Finding} */
  const live = {
    check: "plugin_protocol",
    severity: "error",
    message: "Plugin x is disabled: protocol_mismatch.",
    fix: "Update plugin x",
  };
  const { "doctor.run": handler } = createDoctorCommands({
    dataDir: f.dataDir,
    configDir: f.configDir,
    env: {},
    platform: process.platform,
    secrets: f.secrets,
    supervisor: { doctorFindings: () => [live] },
  });
  const r = /** @type {any} */ (await handler({}, /** @type {any} */ ({})));
  assert.equal(r.ok, false);
  assert.deepEqual(of(r, "plugin_protocol"), [live]);
  assert.deepEqual(of(r, "git_uncommitted"), []);
  for (const id of LIVE_CHECKS) {
    assert.ok(
      of(r, id).every((x) => x.severity !== "info"),
      id,
    );
  }
  const only = /** @type {any} */ (
    await handler({ only: ["node"] }, /** @type {any} */ ({}))
  );
  assert.deepEqual(only, { ok: true, findings: [] });
});

test("plan:OP-3a-12 the CLI's default offline doctor runs the checks asked for", async (t) => {
  const f = await install(t);
  await fs.writeFile(
    path.join(f.configDir, "plexus.yaml"),
    PLEXUS_YAML.replace("format_version: 5", "format_version: 6"),
  );
  let stdout = "";
  const code = await runCli(["--json", "doctor", "--only", "format_version"], {
    env: { PLEXUS_DATA: f.dataDir, PLEXUS_CONFIG_DIR: f.configDir },
    homedir: f.rootDir,
    cwd: f.rootDir,
    stdout: { write: (s) => (stdout += s) },
    stderr: { write: () => true },
  });
  assert.equal(code, 9);
  const checks = JSON.parse(stdout).result.findings.map(
    (/** @type {any} */ x) => x.check,
  );
  assert.ok(checks.includes("format_version"));
  assert.deepEqual([...new Set(checks)].sort(), ["format_version", "server"]);
});

test("plan:OP-3a-13 an invalid PLEXUS_CONFIG_DIR is a config finding, not a throw", async (t) => {
  const f = await install(t);
  const offline = createOfflineDoctor({
    env: { PLEXUS_DATA: f.dataDir, PLEXUS_CONFIG_DIR: "relative/config" },
    platform: process.platform,
    home: f.rootDir,
    nodeVersion: "22.18.0",
    secrets: f.secrets,
  });
  const findings = await offline({ data: f.dataDir });
  const config = findings.filter((x) => x.check === "config");
  assert.equal(config.length, 1);
  assert.equal(config[0].severity, "error");
  assert.match(config[0].message, /PLEXUS_CONFIG_DIR/);
});

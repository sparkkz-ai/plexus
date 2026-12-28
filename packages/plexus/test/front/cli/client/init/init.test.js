// PK-1a and PK-1b: `plexus init` (api cli.md section 6.1): the folder steps
// 1-3, then the credentials, the server, the login item and the dashboard
// (steps 4-8). The secret store, `plexus start`, `plexus open` and the login
// item are injected; nothing touches the OS store, a browser or login items.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import YAML from "yaml";
import {
  loadPlexusYaml,
  sendModeFor,
} from "../../../../../src/core/config/index.js";
import { USER_TOKEN } from "../../../../../src/core/secrets/index.js";
import { runInit } from "../../../../../src/front/cli/client/init/index.js";
import { runCli } from "../../../../../src/front/cli/index.js";
import {
  createClock,
  createIdGenerator,
  createMemorySecretStore,
  createTempFolders,
  gitLog,
  runGit,
  skipOn,
  startTestServer,
} from "../../../../helpers/index.js";

const FAKE_PID = 4242;

/**
 * Temporary home, data and config folders (both empty) and a runner that
 * captures output. Nothing touches the real home folder or a terminal.
 * @param {import("node:test").TestContext} t
 */
async function setup(t) {
  const folders = await createTempFolders(t);
  const home = path.join(folders.rootDir, "home");
  await fs.mkdir(home, { recursive: true });
  const clock = createClock("2027-03-03T10:00:00.000Z");
  const ids = createIdGenerator({ clock });
  const memory = createMemorySecretStore();
  const secrets = {
    /** @param {string} a */
    get: async (a) => memory.get(a) ?? null,
    /** @param {string} a @param {string} v */
    set: async (a, v) => memory.set(a, v),
    /** @param {string} a */
    has: async (a) => memory.has(a),
    /** @param {string} a */
    delete: async (a) => {
      memory.delete(a);
    },
  };
  let seed = 0;
  /** @param {number} size */
  const randomBytes = (size) => Buffer.alloc(size, ++seed);
  /** @type {{ start: { data: unknown, env: Record<string, unknown> }[], open: { data: unknown }[] }} */
  const calls = { start: [], open: [] };
  /**
   * `plexus start`: a /health server on 127.0.0.1 port 0 and its server.json.
   * @param {Record<string, unknown>} _input
   * @param {any} d
   */
  const start = async (_input, d) => {
    calls.start.push({ data: d.dataFlag, env: d.env });
    const srv = await startTestServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ pid: FAKE_PID }));
    }, t);
    const file = path.join(d.dataFlag, ".plexus", "server.json");
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(
      file,
      JSON.stringify({ pid: FAKE_PID, port: srv.port, version: "1.0.0" }),
    );
    d.stdout.write(`Plexus running at ${srv.baseUrl}\n`);
    return 0;
  };
  /** @param {Record<string, unknown>} _input @param {any} d */
  const open = async (_input, d) => {
    calls.open.push({ data: d.dataFlag });
    return 0;
  };
  /**
   * @param {string[]} argv
   * @param {Record<string, unknown>} [extra]
   */
  async function run(argv, extra = {}) {
    let stdout = "";
    let stderr = "";
    const code = await runCli(argv, {
      env: {},
      cwd: folders.rootDir,
      homedir: home,
      platform: process.platform,
      version: "1.0.0",
      ids: () => ids.next(),
      stdout: { write: (s) => (stdout += s) },
      stderr: { write: (s) => (stderr += s) },
      readStdin: async () => "",
      ...{
        clock,
        isTTY: false,
        prompt: async () => {
          throw new Error("no terminal in tests");
        },
        secrets,
        randomBytes,
        desktop: false,
        // No real login item; tests that need one pass a stub.
        loginItem: undefined,
      },
      clientCommands: {
        init: runInit,
        start,
        open,
        .../** @type {any} */ (extra.clientCommands ?? {}),
      },
      ...Object.fromEntries(
        Object.entries(extra).filter(([k]) => k !== "clientCommands"),
      ),
    });
    return { code, stdout, stderr };
  }
  return { ...folders, home, clock, run, memory, calls };
}

/**
 * Every file under `dir`, with its bytes, keyed by relative path.
 * @param {string} dir
 * @returns {Promise<Map<string, string>>}
 */
async function snapshot(dir) {
  /** @type {Map<string, string>} */
  const out = new Map();
  /** @param {string} d */
  async function walk(d) {
    for (const e of await fs.readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else {
        out.set(
          path.relative(dir, p).split(path.sep).join("/"),
          (await fs.readFile(p)).toString("base64"),
        );
      }
    }
  }
  await walk(dir);
  return out;
}

/** @param {string} dir */
async function head(dir) {
  return (await runGit(dir, ["rev-parse", "HEAD"])).stdout.trim();
}

/** @param {string} file */
async function exists(file) {
  return fs.stat(file).then(
    () => true,
    () => false,
  );
}

test("api:X15 plexus init --yes twice on empty folders", async (t) => {
  const s = await setup(t);
  const argv = ["init", "--yes", "--data", s.dataDir, "--config", s.configDir];

  const first = await s.run(argv);
  assert.equal(first.code, 0, first.stderr);

  // Both folders are git repositories with one init commit and nothing left over.
  for (const dir of [s.dataDir, s.configDir]) {
    const inside = await runGit(dir, ["rev-parse", "--is-inside-work-tree"]);
    assert.equal(inside.stdout.trim(), "true");
    assert.deepEqual(
      (await gitLog(dir)).map((c) => c.subject),
      ["plexus: init"],
    );
    const status = await runGit(dir, ["status", "--porcelain"]);
    assert.equal(status.stdout, "");
  }

  // config/local.yaml is ignored in the config folder.
  const ignored = await runGit(s.configDir, [
    "check-ignore",
    "config/local.yaml",
  ]);
  assert.equal(ignored.stdout.trim(), "config/local.yaml");

  // plexus.yaml: host, runtime, their plugins, send policy ask; it validates.
  const plexus = await loadPlexusYaml(s.configDir);
  assert.equal(plexus.format_version, 1);
  assert.deepEqual(plexus.migrations, ["0001-initial"]);
  assert.ok(plexus.plugins.includes(`host-${plexus.host}`));
  assert.ok(plexus.plugins.includes(`runtime-${plexus.runtime}`));
  assert.ok(plexus.plugins.includes("integration-github"));
  assert.ok(!plexus.plugins.includes("integration-jira"));
  assert.ok(!plexus.plugins.includes("integration-slack"));
  assert.equal(sendModeFor(plexus, "github", "comment"), "ask");
  assert.equal(
    await fs.readFile(
      path.join(s.configDir, "config", "settings.yaml"),
      "utf8",
    ),
    "",
  );
  assert.equal(
    await fs.readFile(path.join(s.dataDir, ".gitignore"), "utf8"),
    "/.plexus/\n/jobs/*/runs/*/attachments/\n/archive/*/*/runs/*/attachments/\n.*.plexus-tmp-*\n",
  );

  const before = {
    data: await snapshot(s.dataDir),
    config: await snapshot(s.configDir),
    heads: [await head(s.dataDir), await head(s.configDir)],
  };
  s.clock.advance(60_000);

  const second = await s.run(argv);
  assert.equal(second.code, 0, second.stderr);

  // The second run changes no file; it only adds its own log.
  const after = {
    data: await snapshot(s.dataDir),
    config: await snapshot(s.configDir),
    heads: [await head(s.dataDir), await head(s.configDir)],
  };
  assert.deepEqual(after.config, before.config);
  assert.deepEqual(after.heads, before.heads);
  for (const [p, bytes] of before.data) {
    assert.equal(after.data.get(p), bytes, p);
  }
  const added = [...after.data.keys()].filter((p) => !before.data.has(p));
  assert.deepEqual(added, [".plexus/logs/init-20270303T100100Z.log"]);

  // Both credentials exist once: the second run minted none and started no
  // second server.
  assert.ok(before.data.has(".plexus/agent.token"));
  assert.deepEqual(s.memory.list(), [USER_TOKEN]);
  assert.match(String(s.memory.get(USER_TOKEN)), /^pxu_[A-Za-z0-9_-]{43}$/);
  assert.equal(s.calls.start.length, 1);
});

test("plan:PK-1a-1 an unattended run from an answers file", async (t) => {
  const s = await setup(t);
  const answers = path.join(s.rootDir, "answers.yaml");
  await fs.writeFile(
    answers,
    YAML.stringify({
      data: s.dataDir,
      config: s.configDir,
      host: "orca",
      runtime: "claude-code",
      login_item: false,
    }),
  );

  const r = await s.run(["init", "--answers", answers]);
  assert.equal(r.code, 0, r.stderr);

  const plexus = await loadPlexusYaml(s.configDir);
  assert.equal(plexus.host, "orca");
  assert.equal(plexus.runtime, "claude-code");
  assert.deepEqual(plexus.plugins, [
    "host-orca",
    "runtime-claude-code",
    "integration-github",
  ]);
  assert.ok(await exists(path.join(s.dataDir, ".git")));

  // location.json points at the data folder.
  const location = JSON.parse(
    await fs.readFile(path.join(s.configDir, "location.json"), "utf8"),
  );
  assert.deepEqual(location, { data: s.dataDir });
  const status = await runGit(s.configDir, ["status", "--porcelain"]);
  assert.equal(status.stdout, "");
});

test("plan:PK-1a-2 a flag on the command line wins over the answers file", async (t) => {
  const s = await setup(t);
  const answers = path.join(s.rootDir, "answers.yaml");
  await fs.writeFile(
    answers,
    YAML.stringify({ data: s.dataDir, config: s.configDir, host: "orca" }),
  );

  const r = await s.run([
    "init",
    "--answers",
    answers,
    "--host",
    "claude-code",
    "--runtime",
    "claude-code",
  ]);
  assert.equal(r.code, 0, r.stderr);
  const plexus = await loadPlexusYaml(s.configDir);
  assert.equal(plexus.host, "claude-code");
});

test("plan:PK-1a-3 without a terminal a missing answer fails the step", async (t) => {
  const s = await setup(t);
  const r = await s.run([
    "init",
    "--data",
    s.dataDir,
    "--config",
    s.configDir,
    "--runtime",
    "claude-code",
  ]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /step 2/);
  assert.match(r.stderr, /host/);
  assert.equal(await exists(path.join(s.configDir, "plexus.yaml")), false);
});

test("plan:PK-1a-4 with a terminal init asks for the host and runtime only", async (t) => {
  const s = await setup(t);
  /** @type {string[]} */
  const asked = [];
  const r = await s.run(
    ["init", "--data", s.dataDir, "--config", s.configDir],
    {
      isTTY: true,
      /** @param {string} q */
      prompt: async (q) => {
        asked.push(q);
        return asked.length === 1 ? "orca" : "";
      },
    },
  );
  assert.equal(r.code, 0, r.stderr);
  assert.equal(asked.length, 2);
  assert.match(asked[0], /host/i);
  assert.match(asked[1], /runtime/i);
  const plexus = await loadPlexusYaml(s.configDir);
  assert.equal(plexus.host, "orca");
  // An empty answer takes the default.
  assert.equal(plexus.runtime, "claude-code");
});

test("plan:PK-1a-5 each step is logged to .plexus/logs/init-<ts>.log", async (t) => {
  const s = await setup(t);
  const data = path.join(s.home, "plexus", "data");
  const r = await s.run([
    "init",
    "--yes",
    "--data",
    data,
    "--config",
    s.configDir,
  ]);
  assert.equal(r.code, 0, r.stderr);

  const text = await fs.readFile(
    path.join(data, ".plexus", "logs", "init-20270303T100000Z.log"),
    "utf8",
  );
  const lines = text
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  for (const l of lines) {
    assert.equal(l.ts, "2027-03-03T10:00:00.000Z");
    assert.ok(["debug", "info", "warn", "error"].includes(l.level));
    assert.equal(typeof l.msg, "string");
  }
  assert.deepEqual(
    [...new Set(lines.map((l) => l.step))],
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
  // location.json names the default folder too, so a new default moves no one.
  assert.deepEqual(
    JSON.parse(
      await fs.readFile(path.join(s.configDir, "location.json"), "utf8"),
    ),
    { data },
  );
});

test("iter:DATA-DEFAULT-2 init without --data uses ~/plexus/data, or the data folder already in ~/plexus-data, and a re-run keeps it", async (t) => {
  for (const existing of [false, true]) {
    const s = await setup(t);
    const old = path.join(s.home, "plexus-data");
    const want = existing ? old : path.join(s.home, "plexus", "data");
    if (existing) {
      await fs.mkdir(old, { recursive: true });
      await runGit(s.home, ["init", "--quiet", old]);
    }
    const argv = ["init", "--yes", "--config", s.configDir];
    const location = async () =>
      JSON.parse(
        await fs.readFile(path.join(s.configDir, "location.json"), "utf8"),
      );
    let r = await s.run(argv);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(await location(), { data: want });
    assert.ok(await exists(path.join(want, ".git")));
    assert.equal(await exists(old), existing);
    s.clock.advance(1000);
    r = await s.run(argv);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(await location(), { data: want });
  }
});

test("plan:PK-1a-6 a re-run repairs a partial install and keeps plexus.yaml", async (t) => {
  const s = await setup(t);
  const argv = ["init", "--yes", "--data", s.dataDir, "--config", s.configDir];
  assert.equal((await s.run(argv)).code, 0);
  // The user edits plexus.yaml; the data folder is lost.
  const file = path.join(s.configDir, "plexus.yaml");
  const edited = `${await fs.readFile(file, "utf8")}git_commits: true\n`;
  await fs.writeFile(file, edited);
  await fs.rm(s.dataDir, { recursive: true, force: true });

  s.clock.advance(1000);
  const r = await s.run(argv);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(await fs.readFile(file, "utf8"), edited);
  assert.ok(await exists(path.join(s.dataDir, ".git")));
  assert.ok(await exists(path.join(s.dataDir, ".gitignore")));
  assert.deepEqual(
    (await gitLog(s.dataDir)).map((c) => c.subject),
    ["plexus: init"],
  );
});

test("plan:PK-1a-7 step 1 stops init on a Node older than 22", async (t) => {
  const s = await setup(t);
  const r = await s.run(
    ["init", "--yes", "--data", s.dataDir, "--config", s.configDir],
    { nodeVersion: "20.11.0" },
  );
  assert.equal(r.code, 1);
  assert.match(r.stderr, /step 1/);
  assert.deepEqual(await fs.readdir(s.configDir), []);
  assert.deepEqual(await fs.readdir(s.dataDir), []);
});

test("plan:PK-1a-8 an unknown host fails the step and names the installed ones", async (t) => {
  const s = await setup(t);
  const r = await s.run([
    "init",
    "--yes",
    "--data",
    s.dataDir,
    "--config",
    s.configDir,
    "--host",
    "nope",
  ]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /step 2/);
  assert.match(r.stderr, /orca/);
  assert.equal(await exists(path.join(s.configDir, "plexus.yaml")), false);
});

test("plan:PK-1a-9 --yes defaults to host orca and runtime claude-code", async (t) => {
  const s = await setup(t);
  const r = await s.run([
    "init",
    "--yes",
    "--data",
    s.dataDir,
    "--config",
    s.configDir,
  ]);
  assert.equal(r.code, 0, r.stderr);
  const plexus = await loadPlexusYaml(s.configDir);
  assert.equal(plexus.host, "orca");
  assert.equal(plexus.runtime, "claude-code");
  assert.deepEqual(plexus.plugins, [
    "host-orca",
    "runtime-claude-code",
    "integration-github",
  ]);
});

/**
 * The init log of the fixed clock's first run.
 * @param {string} data
 */
async function initLog(data) {
  return fs.readFile(
    path.join(data, ".plexus", "logs", "init-20270303T100000Z.log"),
    "utf8",
  );
}

skipOn(
  ["win32"],
  "plan:PK-1b-1 step 4 writes the agent file owner-only and a re-run keeps it",
  async (t) => {
    const s = await setup(t);
    const argv = [
      "init",
      "--yes",
      "--data",
      s.dataDir,
      "--config",
      s.configDir,
    ];
    const first = await s.run(argv);
    assert.equal(first.code, 0, first.stderr);
    const file = path.join(s.dataDir, ".plexus", "agent.token");
    const token = await fs.readFile(file, "utf8");
    assert.match(token, /^pxa_[A-Za-z0-9_-]{43}\n$/);
    assert.equal((await fs.stat(file)).mode & 0o777, 0o600);

    // Loose permissions are repaired; the token is kept.
    await fs.chmod(file, 0o644);
    s.clock.advance(1000);
    const second = await s.run(argv);
    assert.equal(second.code, 0, second.stderr);
    assert.equal(await fs.readFile(file, "utf8"), token);
    assert.equal((await fs.stat(file)).mode & 0o777, 0o600);

    // No token is printed or logged.
    const out = first.stdout + first.stderr + second.stdout + second.stderr;
    const log = await initLog(s.dataDir);
    assert.doesNotMatch(out + log, /pxa_|pxu_/);
  },
);

test("plan:PK-1b-2 step 5 creates the user token once and keeps an existing one", async (t) => {
  const s = await setup(t);
  const argv = ["init", "--yes", "--data", s.dataDir, "--config", s.configDir];
  assert.equal((await s.run(argv)).code, 0);
  const token = s.memory.get(USER_TOKEN);
  assert.match(String(token), /^pxu_[A-Za-z0-9_-]{43}$/);
  // The agent file token is a different credential.
  const agent = await fs.readFile(
    path.join(s.dataDir, ".plexus", "agent.token"),
    "utf8",
  );
  assert.notEqual(agent.trim().slice(4), String(token).slice(4));

  s.clock.advance(1000);
  const r = await s.run(argv);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(s.memory.get(USER_TOKEN), token);
  assert.deepEqual(s.memory.list(), [USER_TOKEN]);
  assert.doesNotMatch(r.stdout + r.stderr, /pxu_/);
});

test("plan:PK-1b-3 a secret store that refuses fails step 5", async (t) => {
  const s = await setup(t);
  const r = await s.run(
    ["init", "--yes", "--data", s.dataDir, "--config", s.configDir],
    {
      secrets: {
        has: async () => false,
        set: async () => {
          throw new Error("The OS secret store refused the request.");
        },
      },
    },
  );
  assert.equal(r.code, 1);
  assert.match(r.stderr, /step 5/);
  assert.match(r.stderr, /secret store/);
  assert.equal(s.calls.start.length, 0);
});

test("plan:PK-1b-4 step 6 starts the server for the chosen folders and skips a running one", async (t) => {
  const s = await setup(t);
  const argv = ["init", "--yes", "--data", s.dataDir, "--config", s.configDir];
  const first = await s.run(argv);
  assert.equal(first.code, 0, first.stderr);
  assert.equal(s.calls.start.length, 1);
  assert.equal(s.calls.start[0].data, s.dataDir);
  assert.equal(s.calls.start[0].env.PLEXUS_CONFIG_DIR, s.configDir);

  s.clock.advance(1000);
  const second = await s.run(argv);
  assert.equal(second.code, 0, second.stderr);
  assert.equal(s.calls.start.length, 1);
  assert.match(second.stdout, /step 6: .*already running/);
});

test("plan:PK-1b-5 a server that fails to start fails step 6", async (t) => {
  const s = await setup(t);
  const r = await s.run(
    ["init", "--yes", "--data", s.dataDir, "--config", s.configDir],
    { clientCommands: { start: async () => 8 } },
  );
  assert.equal(r.code, 1);
  assert.match(r.stderr, /step 6/);
});

test("plan:PK-1b-6 step 7 installs the login item unless --no-login-item or login_item false", async (t) => {
  const s = await setup(t);
  /** @type {string[]} */
  const items = [];
  const loginItem = {
    exists: async () => items.length > 0,
    /** @param {{ data: string, config: string }} f */
    install: async (f) => {
      items.push(f.data);
    },
  };
  const argv = ["init", "--yes", "--data", s.dataDir, "--config", s.configDir];

  let r = await s.run([...argv, "--no-login-item"], { loginItem });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(items, []);
  assert.match(r.stdout, /step 7: .*--no-login-item/);

  const answers = path.join(s.rootDir, "answers.yaml");
  await fs.writeFile(answers, YAML.stringify({ login_item: false }));
  r = await s.run([...argv, "--answers", answers], { loginItem });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(items, []);

  r = await s.run(argv, { loginItem });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(items, [s.dataDir]);

  // In place: not installed twice.
  r = await s.run(argv, { loginItem });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(items, [s.dataDir]);
  assert.match(r.stdout, /step 7: .*already in place/);
});

test("plan:PK-1b-7 without a login item installer step 7 is skipped with a note", async (t) => {
  const s = await setup(t);
  const r = await s.run([
    "init",
    "--yes",
    "--data",
    s.dataDir,
    "--config",
    s.configDir,
  ]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /step 7: .*skipped/);
});

test("plan:PK-1b-8 step 8 opens the dashboard only when a desktop session is present", async (t) => {
  const s = await setup(t);
  const argv = ["init", "--yes", "--data", s.dataDir, "--config", s.configDir];
  let r = await s.run(argv);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(s.calls.open.length, 0);
  assert.match(r.stdout, /step 8: .*no desktop session/);

  s.clock.advance(1000);
  r = await s.run(argv, { desktop: true });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(s.calls.open, [{ data: s.dataDir }]);
  assert.doesNotMatch(r.stdout + r.stderr, /pair\?code=|pxu_/);

  r = await s.run(argv, {
    desktop: true,
    clientCommands: { open: async () => 6 },
  });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stderr, /step 8.*http:\/\/127\.0\.0\.1:\d+\/.*plexus open/);
  assert.doesNotMatch(r.stdout + r.stderr, /pair\?code=|pxu_/);
});

test("plan:PK-1b-9 an unattended run from an answers file completes every step", async (t) => {
  const s = await setup(t);
  const answers = path.join(s.rootDir, "answers.yaml");
  await fs.writeFile(
    answers,
    YAML.stringify({
      data: s.dataDir,
      config: s.configDir,
      host: "claude-code",
      runtime: "claude-code",
      login_item: false,
    }),
  );
  const r = await s.run(["init", "--answers", answers]);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(await exists(path.join(s.dataDir, ".plexus", "agent.token")));
  assert.deepEqual(s.memory.list(), [USER_TOKEN]);
  assert.equal(s.calls.start.length, 1);
  const steps = (await initLog(s.dataDir))
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l).step);
  assert.deepEqual([...new Set(steps)], [1, 2, 3, 4, 5, 6, 7, 8]);
});

/**
 * `user_version` and the `migration.applied` events of `state.db`.
 * @param {string} data
 */
function readStateDb(data) {
  const db = new DatabaseSync(path.join(data, ".plexus", "state.db"), {
    readOnly: true,
  });
  try {
    return {
      userVersion: Number(
        db.prepare("PRAGMA user_version").get()?.user_version,
      ),
      applied: db
        .prepare("SELECT data FROM events WHERE type = 'migration.applied'")
        .all()
        .map((r) => JSON.parse(String(r.data))),
    };
  } finally {
    db.close();
  }
}

test("plan:FU-13-1 init runs 0001-initial and a re-run changes nothing", async (t) => {
  const s = await setup(t);
  const argv = ["init", "--yes", "--data", s.dataDir, "--config", s.configDir];
  const first = await s.run(argv);
  assert.equal(first.code, 0, first.stderr);

  const yaml = YAML.parse(
    await fs.readFile(path.join(s.configDir, "plexus.yaml"), "utf8"),
  );
  assert.equal(yaml.format_version, 1);
  assert.deepEqual(yaml.migrations, ["0001-initial"]);
  assert.equal(readStateDb(s.dataDir).userVersion, 1);

  // runGit writes its isolated config on first use: read the heads first.
  const heads = [await head(s.dataDir), await head(s.configDir)];
  const before = {
    heads,
    data: await snapshot(s.dataDir),
    config: await snapshot(s.configDir),
  };
  s.clock.advance(60_000);
  const second = await s.run(argv);
  assert.equal(second.code, 0, second.stderr);
  const after = {
    data: await snapshot(s.dataDir),
    config: await snapshot(s.configDir),
    heads: [await head(s.dataDir), await head(s.configDir)],
  };
  assert.deepEqual(after.config, before.config);
  assert.deepEqual(after.heads, before.heads);
  for (const [p, bytes] of before.data) {
    assert.equal(after.data.get(p), bytes, p);
  }
  assert.equal(readStateDb(s.dataDir).userVersion, 1);
});

test("plan:FU-13-2 the step's folders, schema and migration.applied event are in place", async (t) => {
  const s = await setup(t);
  const r = await s.run([
    "init",
    "--yes",
    "--data",
    s.dataDir,
    "--config",
    s.configDir,
  ]);
  assert.equal(r.code, 0, r.stderr);
  for (const name of ["jobs", "archive", "actions", "journal"]) {
    assert.ok((await fs.stat(path.join(s.dataDir, name))).isDirectory(), name);
  }
  for (const name of ["config", "custom"]) {
    assert.ok(
      (await fs.stat(path.join(s.configDir, name))).isDirectory(),
      name,
    );
  }
  assert.deepEqual(readStateDb(s.dataDir).applied, [
    { step: "0001-initial", from: 0, to: 1 },
  ]);
  // The init-specific values follow the step's keys.
  const yaml = YAML.parse(
    await fs.readFile(path.join(s.configDir, "plexus.yaml"), "utf8"),
  );
  assert.deepEqual(Object.keys(yaml), [
    "format_version",
    "migrations",
    "host",
    "runtime",
    "plugins",
    "send_policy",
  ]);
});

test("init makes a new data folder beside a kept config folder (docs/move-to-this-version.md)", async (t) => {
  const s = await setup(t);
  const argv = ["init", "--yes", "--data", s.dataDir, "--config", s.configDir];
  assert.equal((await s.run(argv)).code, 0);
  const plexus = path.join(s.configDir, "plexus.yaml");
  const kept = await fs.readFile(plexus, "utf8");
  await fs.rename(s.dataDir, `${s.dataDir}-old`);

  const again = await s.run(argv);
  assert.equal(again.code, 0, again.stderr);
  assert.equal(await fs.readFile(plexus, "utf8"), kept);
  assert.equal(await exists(path.join(s.dataDir, ".git")), true);
  assert.equal(await exists(path.join(s.dataDir, ".gitignore")), true);
});

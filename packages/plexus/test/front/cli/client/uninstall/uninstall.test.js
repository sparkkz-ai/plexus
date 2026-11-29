// PK-3: `plexus uninstall` (api cli.md section 6.4). The secret store, the
// login item and the skills removal are injected; the running server is a
// /health and /api/cmd stub on 127.0.0.1 port 0. One case runs the default
// skills removal against the test kit's fake runtime plugin.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { USER_TOKEN } from "../../../../../src/core/secrets/index.js";
import {
  removeSkills,
  runUninstall,
} from "../../../../../src/front/cli/client/uninstall/index.js";
import { sessionsDir } from "../../../../../src/front/cli/folders.js";
import { runCli } from "../../../../../src/front/cli/index.js";
import {
  createClock,
  createIdGenerator,
  createMemorySecretStore,
  createTempFolders,
  startTestServer,
} from "../../../../helpers/index.js";

const FAKE_PID = 4242;
const TOKEN = "pxu_user-token-for-tests";
const RUNTIME_FAKE = fileURLToPath(
  new URL(
    "../../../../../../plugin-testkit/fakes/runtime-fake/",
    import.meta.url,
  ),
);

/** @param {string} file */
async function exists(file) {
  return fs.stat(file).then(
    () => true,
    () => false,
  );
}

/**
 * An installed Plexus in temporary folders: both folders with a file in
 * each, `location.json`, the agent file, permission files, the Windows
 * launcher, a session cache entry and the user token. Nothing touches the
 * real home folder, OS secret store or login items.
 * @param {import("node:test").TestContext} t
 */
async function setup(t) {
  const folders = await createTempFolders(t);
  const home = path.join(folders.rootDir, "home");
  await fs.mkdir(home, { recursive: true });
  const data = folders.dataDir;
  const config = folders.configDir;
  const env = { PLEXUS_CONFIG_DIR: config };
  const place = { env, platform: process.platform, homedir: home };
  const files = {
    plexusYaml: path.join(config, "plexus.yaml"),
    location: path.join(config, "location.json"),
    gitignore: path.join(data, ".gitignore"),
    agentToken: path.join(data, ".plexus", "agent.token"),
    permissions: path.join(data, ".plexus", "permissions"),
    launcher: path.join(data, ".plexus", "start-login.mjs"),
    sessions: sessionsDir(place),
  };
  const worker = path.join(files.permissions, "runtime-fake", "worker");
  await fs.mkdir(worker, { recursive: true });
  await fs.writeFile(path.join(worker, "settings.json"), "{}\n");
  await fs.writeFile(files.plexusYaml, "format_version: 1\nruntime: fake\n");
  await fs.writeFile(files.location, `${JSON.stringify({ data })}\n`);
  await fs.writeFile(files.gitignore, ".plexus/\n");
  await fs.writeFile(files.agentToken, "pxa_agent\n");
  await fs.writeFile(files.launcher, "// launcher\n");
  await fs.mkdir(files.sessions, { recursive: true });
  await fs.writeFile(path.join(files.sessions, "0123456789abcdef.json"), "{}");

  const memory = createMemorySecretStore({ [USER_TOKEN]: TOKEN });
  /** @type {string[]} */
  const order = [];
  const secrets = {
    /** @param {string} a */
    get: async (a) => memory.get(a) ?? null,
    /** @param {string} a */
    delete: async (a) => {
      order.push(`secret.delete ${a}`);
      memory.delete(a);
    },
  };
  /** @type {{ data: string, config: string }[]} */
  const removed = [];
  const loginItem = {
    exists: async () => true,
    install: async () => {},
    /** @param {{ data: string, config: string }} f */
    remove: async (f) => {
      order.push("loginItem.remove");
      removed.push(f);
    },
  };
  /** @type {{ data: string, config: string }[]} */
  const skills = [];
  /** @param {{ data: string, config: string }} f */
  const skillsRemover = async (f) => {
    order.push("removeSkills");
    skills.push({ data: f.data, config: f.config });
  };
  const clock = createClock("2027-03-03T10:00:00.000Z");
  const ids = createIdGenerator({ clock });

  /**
   * A running server stub: `/health` answers until `server.stop`, which
   * removes `server.json` as the real shutdown does.
   */
  async function startServer() {
    /** @type {{ name: string, authorization?: string }[]} */
    const calls = [];
    const serverJson = path.join(data, ".plexus", "server.json");
    const srv = await startTestServer(async (req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.method === "GET" && req.url === "/health") {
        res.end(JSON.stringify({ pid: FAKE_PID, api: 1, version: "1.0.0" }));
        return;
      }
      const name = String(req.url).replace("/api/cmd/", "");
      calls.push({ name, authorization: req.headers.authorization });
      order.push(name);
      if (name === "server.stop") await fs.rm(serverJson, { force: true });
      res.end(JSON.stringify({ ok: true, result: { stopping: true } }));
    }, t);
    await fs.writeFile(
      serverJson,
      JSON.stringify({ pid: FAKE_PID, port: srv.port, version: "1.0.0" }),
    );
    return calls;
  }

  /**
   * @param {string[]} argv
   * @param {Record<string, unknown>} [extra]
   */
  async function run(argv, extra = {}) {
    let stdout = "";
    let stderr = "";
    const code = await runCli(argv, {
      env,
      cwd: folders.rootDir,
      homedir: home,
      platform: process.platform,
      version: "1.0.0",
      ids: () => ids.next(),
      stdout: { write: (s) => (stdout += s) },
      stderr: { write: (s) => (stderr += s) },
      readStdin: async () => "",
      loginItem,
      clientCommands: { uninstall: runUninstall },
      ...{
        clock,
        sleep: async () => {},
        isTTY: false,
        prompt: async () => {
          throw new Error("no terminal in tests");
        },
        secrets,
        removeSkills: skillsRemover,
      },
      ...extra,
    });
    return { code, stdout, stderr };
  }

  /** Whether each thing uninstall removes is still in place. */
  async function installed() {
    return {
      agentToken: await exists(files.agentToken),
      location: await exists(files.location),
      permissions: await exists(files.permissions),
      launcher: await exists(files.launcher),
      sessions: await exists(files.sessions),
      userToken: memory.has(USER_TOKEN),
    };
  }

  return {
    ...folders,
    home,
    data,
    config,
    files,
    memory,
    order,
    removed,
    skills,
    run,
    startServer,
    installed,
  };
}

const ALL_GONE = {
  agentToken: false,
  location: false,
  permissions: false,
  launcher: false,
  sessions: false,
  userToken: false,
};
const ALL_THERE = {
  agentToken: true,
  location: true,
  permissions: true,
  launcher: true,
  sessions: true,
  userToken: true,
};

test("api:X16 plexus uninstall --yes", async (t) => {
  const s = await setup(t);
  const calls = await s.startServer();

  const r = await s.run(["uninstall", "--yes"]);

  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(await s.installed(), ALL_GONE);
  assert.deepEqual(s.removed, [{ data: s.data, config: s.config }]);
  assert.deepEqual(s.skills, [{ data: s.data, config: s.config }]);
  assert.deepEqual(calls, [
    { name: "server.stop", authorization: `Bearer ${TOKEN}` },
  ]);
  // Both folders remain, with their files, and the output names them.
  assert.equal(await exists(s.files.plexusYaml), true);
  assert.equal(await exists(s.files.gitignore), true);
  assert.ok(r.stdout.includes(s.data), r.stdout);
  assert.ok(r.stdout.includes(s.config), r.stdout);
});

test("plan:PK-3-1 the steps run in the order of cli.md 6.4", async (t) => {
  const s = await setup(t);
  await s.startServer();

  const r = await s.run(["uninstall", "--yes"]);

  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(s.order, [
    "server.stop",
    "loginItem.remove",
    "removeSkills",
    `secret.delete ${USER_TOKEN}`,
  ]);
});

test("plan:PK-3-2 without --yes it asks, and a no keeps everything", async (t) => {
  const s = await setup(t);
  /** @type {string[]} */
  const asked = [];
  /** @param {string} q */
  const prompt = async (q) => {
    asked.push(q);
    return "n";
  };

  const r = await s.run(["uninstall"], { isTTY: true, prompt });

  assert.equal(r.code, 4);
  assert.deepEqual(asked, [
    "Uninstall Plexus? The data and config folders are kept. [y/N] ",
  ]);
  assert.deepEqual(await s.installed(), ALL_THERE);
  assert.deepEqual(s.order, []);
});

test("plan:PK-3-3 without --yes a yes answer uninstalls", async (t) => {
  const s = await setup(t);

  const r = await s.run(["uninstall"], {
    isTTY: true,
    prompt: async () => "y",
  });

  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(await s.installed(), ALL_GONE);
});

test("plan:PK-3-4 without a terminal and without --yes nothing is removed", async (t) => {
  const s = await setup(t);

  const r = await s.run(["uninstall"]);

  assert.equal(r.code, 4);
  assert.match(r.stderr, /--yes/);
  assert.deepEqual(await s.installed(), ALL_THERE);
  assert.deepEqual(s.order, []);
});

test("plan:PK-3-5 with the server down it still removes everything, and a re-run exits 0", async (t) => {
  const s = await setup(t);

  const first = await s.run(["uninstall", "--yes"]);
  assert.equal(first.code, 0, first.stderr);
  assert.deepEqual(await s.installed(), ALL_GONE);
  assert.equal(s.order.includes("server.stop"), false);

  const again = await s.run(["uninstall", "--yes"]);
  assert.equal(again.code, 0, again.stderr);
  assert.equal(await exists(s.data), true);
  assert.equal(await exists(s.config), true);
});

test("plan:PK-3-6 removeSkills calls installSkills with an empty list and forgets the last install", async (t) => {
  const s = await setup(t);
  const stateDb = path.join(s.data, ".plexus", "state.db");
  const db = new DatabaseSync(stateDb);
  db.exec(
    "CREATE TABLE plugin_state (plugin TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (plugin, key))",
  );
  db.prepare("INSERT INTO plugin_state VALUES (?, ?, ?, ?)").run(
    "runtime-fake",
    "core.skills",
    '"abc"',
    0,
  );
  db.close();

  await removeSkills({
    data: s.data,
    config: s.config,
    env: {},
    platform: process.platform,
    homedir: s.home,
    defs: [
      {
        id: "runtime-fake",
        interface: "runtime",
        dir: RUNTIME_FAKE,
        entry: { node: "plugin.js" },
      },
    ],
  });

  const cache =
    process.platform === "win32"
      ? path.join(s.home, "AppData", "Local")
      : process.platform === "darwin"
        ? path.join(s.home, "Library", "Caches")
        : path.join(s.home, ".cache");
  const list = JSON.parse(
    await fs.readFile(
      path.join(cache, "plexus", "plugins", "runtime-fake", "skills.json"),
      "utf8",
    ),
  );
  assert.deepEqual(list, []);
  const after = new DatabaseSync(stateDb);
  const row = after
    .prepare("SELECT value FROM plugin_state WHERE key = 'core.skills'")
    .get();
  after.close();
  assert.equal(row, undefined);
});

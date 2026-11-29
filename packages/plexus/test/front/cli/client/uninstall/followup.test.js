// FU-21: `plexus uninstall` follow-ups (review:PK-3#1 N1, N3; SCR-086). A
// failing step does not skip the rest, a refusal exits 4, and the skills
// removal clears `core.skills` only for the runtime plugin.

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
} from "../../../../helpers/index.js";

const RUNTIME_FAKE = fileURLToPath(
  new URL(
    "../../../../../../plugin-testkit/fakes/runtime-fake/",
    import.meta.url,
  ),
);

/** @param {string} file */
const exists = (file) =>
  fs.stat(file).then(
    () => true,
    () => false,
  );

/**
 * An installed Plexus in temporary folders, with no server running.
 * @param {import("node:test").TestContext} t
 */
async function setup(t) {
  const folders = await createTempFolders(t);
  const home = path.join(folders.rootDir, "home");
  await fs.mkdir(home, { recursive: true });
  const data = folders.dataDir;
  const config = folders.configDir;
  const env = { PLEXUS_CONFIG_DIR: config };
  const files = {
    location: path.join(config, "location.json"),
    agentToken: path.join(data, ".plexus", "agent.token"),
    permissions: path.join(data, ".plexus", "permissions"),
    launcher: path.join(data, ".plexus", "start-login.mjs"),
    sessions: sessionsDir({ env, platform: process.platform, homedir: home }),
  };
  await fs.mkdir(path.join(files.permissions, "runtime-fake"), {
    recursive: true,
  });
  await fs.writeFile(
    path.join(config, "plexus.yaml"),
    "format_version: 1\nruntime: fake\n",
  );
  await fs.writeFile(files.location, `${JSON.stringify({ data })}\n`);
  await fs.writeFile(files.agentToken, "pxa_agent\n");
  await fs.writeFile(files.launcher, "// launcher\n");
  await fs.mkdir(files.sessions, { recursive: true });

  const memory = createMemorySecretStore({ [USER_TOKEN]: "pxu_token" });
  /** @type {string[]} */
  const order = [];
  const clock = createClock("2027-03-03T10:00:00.000Z");
  const ids = createIdGenerator({ clock });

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
      loginItem: {
        exists: async () => true,
        install: async () => {},
        remove: async () => {
          order.push("loginItem.remove");
        },
      },
      clientCommands: { uninstall: runUninstall },
      ...{
        clock,
        sleep: async () => {},
        isTTY: false,
        prompt: async () => {
          throw new Error("no terminal in tests");
        },
        secrets: {
          /** @param {string} a */
          get: async (a) => memory.get(a) ?? null,
          /** @param {string} a */
          delete: async (a) => {
            order.push("secret.delete");
            memory.delete(a);
          },
        },
        removeSkills: async () => {
          order.push("removeSkills");
        },
      },
      ...extra,
    });
    return { code, stdout, stderr };
  }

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

  return { home, data, config, order, run, installed };
}

test("plan:FU-21-1 a failing step does not skip the rest and exits 1", async (t) => {
  const s = await setup(t);

  const r = await s.run(["uninstall", "--yes"], {
    loginItem: {
      exists: async () => true,
      install: async () => {},
      remove: async () => {
        throw new Error("login item is locked");
      },
    },
  });

  assert.equal(r.code, 1);
  assert.match(
    r.stderr,
    /plexus: uninstall: removing the login item failed: login item is locked/,
  );
  assert.deepEqual(s.order, ["removeSkills", "secret.delete"]);
  assert.deepEqual(await s.installed(), {
    agentToken: false,
    location: false,
    permissions: false,
    launcher: true,
    sessions: false,
    userToken: false,
  });
});

test("plan:FU-21-2 uninstall exits 4 when not confirmed", async (t) => {
  const s = await setup(t);

  const r = await s.run(["uninstall"], {
    isTTY: true,
    prompt: async () => "",
  });

  assert.equal(r.code, 4);
  assert.deepEqual(s.order, []);
  assert.deepEqual(await s.installed(), {
    agentToken: true,
    location: true,
    permissions: true,
    launcher: true,
    sessions: true,
    userToken: true,
  });
});

test("plan:FU-21-3 removeSkills keeps the core.skills row of another plugin", async (t) => {
  const s = await setup(t);
  await fs.mkdir(path.join(s.data, ".plexus"), { recursive: true });
  const stateDb = path.join(s.data, ".plexus", "state.db");
  const db = new DatabaseSync(stateDb);
  db.exec(
    "CREATE TABLE plugin_state (plugin TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (plugin, key))",
  );
  const insert = db.prepare("INSERT INTO plugin_state VALUES (?, ?, ?, ?)");
  insert.run("runtime-fake", "core.skills", '"abc"', 0);
  insert.run("runtime-other", "core.skills", '"def"', 0);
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

  const after = new DatabaseSync(stateDb);
  const rows = after
    .prepare(
      "SELECT plugin, value FROM plugin_state WHERE key = 'core.skills' ORDER BY plugin",
    )
    .all();
  after.close();
  assert.deepEqual(
    rows.map((x) => ({ ...x })),
    [{ plugin: "runtime-other", value: '"def"' }],
  );
});

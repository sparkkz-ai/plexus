// OP-1b: `plexus restore <dir> [--data <target>] [--config <target>]` (API
// `cli.md` section 6.3, behaviour `storage.md` "Restore").

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { sha256Hex } from "../../../../../src/core/auth/index.js";
import { USER_TOKEN } from "../../../../../src/core/secrets/index.js";
import { runRestore } from "../../../../../src/front/cli/client/restore/index.js";
import {
  OPTS,
  openStorageHarness,
} from "../../../../core/storage/backup-harness.js";
import { createMemorySecretStore } from "../../../../helpers/index.js";

const SESSION_TOKEN = "pxs_restored-session-token";
const SESSION_ID = "01JQ9C4RXT2M8B5K7Q3W1Z6Y00";

/** @param {string} file */
const exists = (file) =>
  fs.stat(file).then(
    () => true,
    () => false,
  );

/**
 * A backup of the write harness folders, with one live session, an
 * attachment and `config/local.yaml`, and restore deps for targets under the
 * temporary folder.
 * @param {import("node:test").TestContext} t
 */
async function setup(t) {
  const h = await openStorageHarness(t);
  await h.w.put("jobs/node22/runs/1/attachments/screen.txt", "attached\n");
  await h.w.put("config/local.yaml", "server:\n  port: 7421\n", h.w.configDir);
  h.w.state.db
    .prepare(
      `INSERT INTO sessions (id, role, name, host, runtime, report_to, credential,
         token_sha256, state, created_at)
       VALUES (?, 'orchestrator', 'orc', 'test-host', 'fake', 'user', 'agent', ?, 'live', 1)`,
    )
    .run(SESSION_ID, sha256Hex(SESSION_TOKEN));
  const dir = path.join(h.rootDir, "backups");
  await fs.mkdir(dir);
  const backup = (await h.ok("backup.create", { dir })).path;
  const home = path.join(h.rootDir, "home");
  await fs.mkdir(home);
  const target = {
    data: path.join(h.rootDir, "restored-data"),
    config: path.join(h.rootDir, "restored-config"),
  };
  const secrets = createMemorySecretStore();
  let stdout = "";
  let stderr = "";
  /** @param {Record<string, unknown>} input */
  const run = (input) =>
    runRestore(
      input,
      /** @type {any} */ ({
        env: {},
        cwd: h.rootDir,
        homedir: home,
        platform: process.platform,
        version: "1.0.0",
        stdout: { write: (/** @type {string} */ s) => (stdout += s) },
        stderr: { write: (/** @type {string} */ s) => (stderr += s) },
        // Windows: the owner-only ACL reads the SID with whoami, then runs icacls.
        execFile: async (/** @type {string} */ file) => ({
          stdout:
            path.win32.basename(file) === "whoami.exe"
              ? '"host\\user","S-1-5-21-1-2-3-1001"\r\n'
              : "",
        }),
        secrets,
        randomBytes: (/** @type {number} */ n) => Buffer.alloc(n, 7),
        gitEnv: {
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: path.join(h.rootDir, "empty-gitconfig"),
        },
      }),
    );
  return {
    h,
    backup,
    target,
    secrets,
    run,
    out: () => ({ stdout, stderr }),
  };
}

test(
  "ST-09 restore refuses a non-empty target and writes nothing",
  OPTS,
  async (t) => {
    const s = await setup(t);
    await fs.mkdir(s.target.data);
    await fs.writeFile(path.join(s.target.data, "keep.txt"), "mine\n");

    const code = await s.run({ dir: s.backup, ...s.target });

    assert.equal(code, 4);
    assert.deepEqual(await fs.readdir(s.target.data), ["keep.txt"]);
    assert.equal(await exists(s.target.config), false);
    assert.match(s.out().stderr, /not empty/);
  },
);

test(
  "ST-10 restore refuses a backup with an altered file and names it",
  OPTS,
  async (t) => {
    const s = await setup(t);
    await fs.appendFile(path.join(s.backup, "state.db"), "x");

    const code = await s.run({ dir: s.backup, ...s.target });

    assert.notEqual(code, 0);
    assert.match(s.out().stderr, /state\.db/);
    assert.equal(await exists(s.target.data), false);
    assert.equal(await exists(s.target.config), false);
  },
);

test(
  "plan:OP-1b-4 restore refuses a backup with a missing file with exit 3",
  OPTS,
  async (t) => {
    const s = await setup(t);
    await fs.rm(path.join(s.backup, "config.bundle"));

    const code = await s.run({ dir: s.backup, ...s.target });

    assert.equal(code, 3);
    assert.match(s.out().stderr, /config\.bundle/);
    assert.equal(await exists(s.target.data), false);
  },
);

test(
  "ST-11 a restore matches the bundles, opens state.db, writes a new agent token and revokes session tokens",
  OPTS,
  async (t) => {
    const s = await setup(t);
    const log = (/** @type {string} */ dir) =>
      s.h.git(dir, ["log", "--branches", "--format=%H %s"]);

    const code = await s.run({ dir: s.backup, ...s.target });

    assert.equal(code, 0, s.out().stderr);
    assert.equal(await log(s.target.data), await log(s.h.w.dataDir));
    assert.equal(await log(s.target.config), await log(s.h.w.configDir));
    assert.equal(
      (await s.h.git(s.target.data, ["remote"])).trim(),
      "",
      "no remote points at the backup",
    );
    assert.equal(
      await fs.readFile(
        path.join(s.target.data, "jobs/node22/runs/1/attachments/screen.txt"),
        "utf8",
      ),
      "attached\n",
    );
    assert.equal(
      await fs.readFile(
        path.join(s.target.config, "config/local.yaml"),
        "utf8",
      ),
      "server:\n  port: 7421\n",
    );
    assert.equal(
      JSON.parse(
        await fs.readFile(path.join(s.target.config, "location.json"), "utf8"),
      ).data,
      s.target.data,
    );
    const token = await fs.readFile(
      path.join(s.target.data, ".plexus", "agent.token"),
      "utf8",
    );
    assert.match(token, /^pxa_/);
    assert.ok(s.secrets.has(USER_TOKEN), "user token created");
    const db = new DatabaseSync(
      path.join(s.target.data, ".plexus", "state.db"),
    );
    try {
      assert.deepEqual(
        { ...db.prepare("PRAGMA integrity_check").get() },
        { integrity_check: "ok" },
      );
      const revoked = db
        .prepare("SELECT id FROM sessions WHERE token_sha256 = ?")
        .all(sha256Hex(SESSION_TOKEN));
      assert.equal(revoked.length, 0);
      assert.equal(db.prepare("SELECT id FROM sessions").all().length, 1);
    } finally {
      db.close();
    }
  },
);

test("plan:OP-1b-5 restore keeps an existing user token", OPTS, async (t) => {
  const s = await setup(t);
  s.secrets.set(USER_TOKEN, "pxu_existing");

  assert.equal(await s.run({ dir: s.backup, ...s.target }), 0, s.out().stderr);
  assert.equal(s.secrets.get(USER_TOKEN), "pxu_existing");
});

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createServerCommands } from "../../../../src/core/server/commands/index.js";
import { openStateDb } from "../../../../src/core/store/state/index.js";
import {
  createClock,
  createIdGenerator,
  createTempFolders,
} from "../../../helpers/index.js";
import { TEST_TIMEOUT_MS } from "../harness.js";

const OPTS = { timeout: TEST_TIMEOUT_MS };

/**
 * The server commands over temporary folders, for one platform.
 * @param {import("node:test").TestContext} t
 * @param {NodeJS.Platform} platform
 */
async function openCommands(t, platform) {
  const folders = await createTempFolders();
  const clock = createClock("2027-03-03T10:45:12.000Z");
  const state = openStateDb({
    dbPath: path.join(folders.dataDir, ".plexus", "state.db"),
    clock,
    idGenerator: createIdGenerator({ clock }),
  });
  t.after(async () => {
    await state.close();
    await folders.cleanup();
  });
  /** @type {string[][]} */
  const opened = [];
  const commands = createServerCommands({
    stop: async () => 0,
    respawn: () => {},
    state,
    dataDir: folders.dataDir,
    configDir: folders.configDir,
    platform,
    execFile: async (file, args) => {
      opened.push([file, ...args]);
      return { stdout: "" };
    },
  });
  /** @param {Record<string, unknown>} args */
  const open = (args) =>
    /** @type {any} */ (commands["file.open"])(args, {
      caller: { credential: "user" },
      actor: "user",
      page: null,
    });
  return { ...folders, open, opened };
}

/**
 * @param {() => unknown} fn
 * @param {string} code
 */
async function rejectsWith(fn, code) {
  await assert.rejects(
    async () => fn(),
    (/** @type {any} */ err) => err.code === code,
  );
}

/** @param {string} file */
async function put(file) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, "x\n");
}

test(
  "plan:FU-12-1 file.open refuses a symlink that leads outside the folder or into .plexus",
  OPTS,
  async (t) => {
    const c = await openCommands(t, "linux");
    const outside = path.join(c.rootDir, "outside");
    await put(path.join(outside, "secret.txt"));
    await put(path.join(c.dataDir, ".plexus", "agent.token"));
    await put(path.join(c.dataDir, "jobs", "node22", "job.md"));
    await fs.mkdir(path.join(c.dataDir, "jobs"), { recursive: true });
    // Junctions need no privilege on Windows; other platforms ignore the type.
    await fs.symlink(outside, path.join(c.dataDir, "jobs", "out"), "junction");
    await fs.symlink(
      path.join(c.dataDir, ".plexus"),
      path.join(c.dataDir, "jobs", "inner"),
      "junction",
    );

    await rejectsWith(() => c.open({ path: "jobs/out/secret.txt" }), "invalid");
    await rejectsWith(
      () => c.open({ path: "jobs/inner/agent.token" }),
      "invalid",
    );
    assert.equal(c.opened.length, 0);

    const abs = path.join(c.dataDir, "jobs", "node22", "job.md");
    assert.deepEqual(await c.open({ path: "jobs/node22/job.md" }), {
      path: abs,
    });
    assert.deepEqual(c.opened, [["xdg-open", abs]]);
  },
);

test(
  "plan:FU-12-4 file.open works when the folder root is itself reached through a symlink",
  OPTS,
  async (t) => {
    const folders = await createTempFolders();
    t.after(() => folders.cleanup());
    const realData = path.join(folders.rootDir, "real-data");
    await put(path.join(realData, "jobs", "a", "job.md"));
    const linkedData = path.join(folders.rootDir, "linked-data");
    await fs.symlink(realData, linkedData, "junction");
    /** @type {string[][]} */
    const opened = [];
    const commands = createServerCommands({
      stop: async () => 0,
      respawn: () => {},
      state: /** @type {any} */ ({}),
      dataDir: linkedData,
      configDir: folders.configDir,
      platform: "linux",
      execFile: async (file, args) => {
        opened.push([file, ...args]);
        return { stdout: "" };
      },
    });
    const r = await /** @type {any} */ (commands["file.open"])(
      { path: "jobs/a/job.md" },
      { caller: { credential: "user" }, actor: "user", page: null },
    );
    assert.deepEqual(r, { path: path.join(linkedData, "jobs", "a", "job.md") });
    assert.equal(opened.length, 1);
  },
);

test(
  "plan:FU-12-2 file.open refuses .plexus, .git and attachments in any case on darwin and win32",
  OPTS,
  async (t) => {
    for (const platform of /** @type {NodeJS.Platform[]} */ ([
      "darwin",
      "win32",
    ])) {
      const c = await openCommands(t, platform);
      await put(path.join(c.dataDir, ".plexus", "agent.token"));
      await put(path.join(c.dataDir, ".git", "config"));
      await put(
        path.join(c.dataDir, "jobs", "a", "runs", "1", "attachments", "l.txt"),
      );
      for (const bad of [
        ".PLEXUS/agent.token",
        ".Plexus/agent.token",
        ".GIT/config",
        "jobs/a/RUNS/1/Attachments/l.txt",
        "jobs/a/runs/1/ATTACHMENTS/l.txt",
      ]) {
        await rejectsWith(() => c.open({ path: bad }), "invalid");
      }
      assert.deepEqual(c.opened, [], platform);
    }
  },
);

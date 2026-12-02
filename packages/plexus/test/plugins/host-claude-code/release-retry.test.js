// FU-36: release retries `git worktree remove` while the stopped session
// still holds the folder (HC-2 live run on Windows). exec, sleep and rm are
// injected, so nothing waits for real.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { createPlugin } from "../../../plugins/host-claude-code/src/plugin.js";
import { createTempFolders } from "../../helpers/index.js";

const WORKTREE = "/w/.worktrees/node22-3";
const BUSY = `error: failed to delete '${WORKTREE}': Permission denied`;
const NOT_TREE = `fatal: '${WORKTREE}' is not a working tree`;
const AGENTS = [
  {
    pid: 41001,
    id: "5092f015",
    kind: "background",
    sessionId: "5092f015-5951-448b-9944-85031f5cb38a",
    name: "node22-3",
    status: "busy",
    state: "working",
  },
];
const ref = {
  host: "claude-code",
  id: "5092f015",
  name: "node22-3",
  worktree: WORKTREE,
  data: { repo: "/w/app" },
};
const params = { ref, children: "keep", worktree: "remove" };

/**
 * Builds a plugin plus a ctx whose git answers come from `gitAnswers`, in
 * order (the last repeats).
 * @param {any} t @param {{exit: number, stderr?: string}[]} gitAnswers
 */
async function setup(t, gitAnswers) {
  const { rootDir } = await createTempFolders(t);
  const dir = path.join(rootDir, "home", ".claude", "sessions");
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, "41001.json"),
    JSON.stringify({
      pid: 41001,
      sessionId: AGENTS[0].sessionId,
      jobId: "5092f015",
      name: "node22-3",
    }),
  );
  /** @type {number[]} */
  const sleeps = [];
  /** @type {string[]} */
  const removed = [];
  let gitCalls = 0;
  const p = createPlugin({
    env: {},
    homedir: path.join(rootDir, "home"),
    sleep: async (/** @type {number} */ ms) => {
      sleeps.push(ms);
    },
    rm: async (/** @type {string} */ folder) => {
      removed.push(folder);
    },
  });
  await p.init({ config: {} });
  const ctx = {
    /** @param {string[]} argv */
    async exec(argv) {
      if (argv[0] === "git") {
        const a = gitAnswers[Math.min(gitCalls, gitAnswers.length - 1)];
        gitCalls += 1;
        return { exit: a.exit, stdout: "", stderr: a.stderr ?? "" };
      }
      if (argv[1] === "agents")
        return { exit: 0, stdout: JSON.stringify(AGENTS), stderr: "" };
      return { exit: 0, stdout: "", stderr: "" };
    },
  };
  return { p, ctx, sleeps, removed, gitCalls: () => gitCalls };
}

test("plan:FU-36-1 release retries a busy worktree removal and succeeds once it works", async (t) => {
  const s = await setup(t, [
    { exit: 255, stderr: BUSY },
    { exit: 255, stderr: BUSY },
    { exit: 0 },
  ]);
  assert.deepEqual(await s.p.release(params, s.ctx), { ok: true });
  assert.deepEqual(s.sleeps, [500, 500]);
  assert.equal(s.gitCalls(), 3);
});

test("plan:FU-36-2 release returns the failure after the 10 second budget of a persistent busy folder", async (t) => {
  const s = await setup(t, [{ exit: 255, stderr: BUSY }]);
  const r = await s.p.release(params, s.ctx);
  assert.equal(r.ok, false);
  assert.equal(r.code, "unavailable");
  assert.match(r.reason, /Permission denied/);
  assert.equal(
    s.sleeps.reduce((a, b) => a + b, 0),
    10000,
  );
});

test("plan:FU-36-3 release returns another git error at once, without a retry", async (t) => {
  const s = await setup(t, [{ exit: 128, stderr: "fatal: contains modified" }]);
  const r = await s.p.release(params, s.ctx);
  assert.equal(r.code, "unavailable");
  assert.deepEqual(s.sleeps, []);
  assert.equal(s.gitCalls(), 1);
  assert.deepEqual(s.removed, []);
});

test("plan:FU-36-4 release does not sleep when the first attempt succeeds", async (t) => {
  const s = await setup(t, [{ exit: 0 }]);
  assert.deepEqual(await s.p.release(params, s.ctx), { ok: true });
  assert.deepEqual(s.sleeps, []);
});

test("plan:FU-36-5 release removes the leftover folder when git deregistered the worktree after a busy attempt", async (t) => {
  const s = await setup(t, [
    { exit: 255, stderr: BUSY },
    { exit: 128, stderr: NOT_TREE },
  ]);
  assert.deepEqual(await s.p.release(params, s.ctx), { ok: true });
  assert.deepEqual(s.removed, [WORKTREE]);
});

test("plan:FU-36-6 release does not remove a folder when the very first attempt says not a working tree", async (t) => {
  const s = await setup(t, [{ exit: 128, stderr: NOT_TREE }]);
  const r = await s.p.release(params, s.ctx);
  assert.equal(r.code, "unavailable");
  assert.deepEqual(s.removed, []);
});

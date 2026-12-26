// SE-4: worktree release checks and branch clean-up, and the run.report
// caller rule (behaviour `runs-sessions.md` "Worktree removal", api
// `commands/runs.md`). Kept apart from lifecycle.test.js because these tests
// run real git and take time.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { commitFile, initGitRepo, runGit } from "../../helpers/git.js";
import { OPTS, openSessionsHarness } from "./harness.js";

/** @param {any} res @param {string} code @param {number} [status] */
function refused(res, code, status) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, code, JSON.stringify(res));
  if (status !== undefined) assert.equal(res.status, status);
}

/** @param {any} h */
const workPath = (h) => path.resolve(h.w.dataDir, "..", "work");

/** @param {string} result */
function reportInput(result, run = "1") {
  return {
    job: "node22",
    run,
    result,
    context: { used: "40%", fresh_recommended: false },
    body: [
      "## Result",
      "",
      `${result}: the lockfile is updated.`,
      "",
      "## What was done",
      "",
      "- Regenerated package-lock.json.",
      "",
      "## Evidence",
      "",
      "npm test passes.",
      "",
      "## Open questions",
      "",
      "None.",
      "",
      "## Proposed outward actions",
      "",
      "None.",
      "",
      "## Context",
      "",
      "40% used.",
      "",
    ].join("\n"),
  };
}

/**
 * Registers the orchestrator and starts a worker for a new planned run.
 * Resolves with the orchestrator result, the run id, the worker session and
 * the worker's token.
 * @param {any} h
 * @param {Record<string, unknown>} [placement]
 */
async function worker(h, placement) {
  const orch = await h.orchestrator();
  const run = await h.plannedRun();
  const result = await h.ok(
    "session.start",
    {
      role: "worker",
      job: "node22",
      run,
      placement: placement ?? { kind: "folder", path: workPath(h) },
    },
    orch.token,
  );
  const [spawn] = h.plugins.params("spawn").slice(-1);
  return {
    orch,
    run,
    session: result.session,
    token: /** @type {string} */ (spawn.env.PLEXUS_TOKEN),
  };
}

/**
 * A repository with a merged branch and a Plexus-created worktree of it.
 * @param {any} h
 */
async function plexusWorktree(h) {
  const repo = path.resolve(h.w.dataDir, "..", "repo");
  await fs.mkdir(repo, { recursive: true });
  await initGitRepo(repo);
  await commitFile(repo, "README.md", "hello\n", "init");
  await runGit(repo, ["branch", "feature/node22"]);
  h.host.worktreeRefs = true;
  const w = await worker(h, {
    kind: "new_worktree",
    repo,
    branch: "feature/node22",
    base: "main",
  });
  const wt = /** @type {string} */ (w.session.host_ref.worktree);
  await fs.mkdir(path.dirname(wt), { recursive: true });
  await runGit(repo, ["worktree", "add", wt, "feature/node22"]);
  return { ...w, repo, wt };
}

/**
 * Makes the fake host remove the worktree with git, as a real host would,
 * when `release` says `remove`.
 * @param {any} h @param {string} repo
 */
function hostRemovesWorktrees(h, repo) {
  const call = h.plugins.call;
  h.plugins.call = async (
    /** @type {string} */ id,
    /** @type {string} */ method,
    /** @type {any} */ params,
  ) => {
    const res = await call(id, method, params);
    if (method === "release" && res.ok && params.worktree === "remove") {
      await runGit(repo, ["worktree", "remove", params.ref.worktree]);
    }
    return res;
  };
}

test(
  "plan:SE-4-1 the worktrees row records the real path of the host's worktree, and release through that link removes it",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const repo = path.resolve(h.w.dataDir, "..", "repo");
    await fs.mkdir(repo, { recursive: true });
    await initGitRepo(repo);
    await commitFile(repo, "README.md", "hello\n", "init");
    await runGit(repo, ["branch", "feature/node22"]);
    // The worktree root the core names is a link to another folder.
    const realRoot = path.resolve(h.w.dataDir, "..", "elsewhere");
    await fs.mkdir(realRoot, { recursive: true });
    await fs.symlink(realRoot, `${repo}.worktrees`, "junction");
    await runGit(repo, [
      "worktree",
      "add",
      path.join(realRoot, "w1"),
      "feature/node22",
    ]);
    h.host.worktreeRefs = true;
    const orch = await h.orchestrator();
    const run = await h.plannedRun();
    const { session } = await h.ok(
      "session.start",
      {
        role: "worker",
        job: "node22",
        run,
        name: "w1",
        placement: {
          kind: "new_worktree",
          repo,
          branch: "feature/node22",
          base: "main",
        },
      },
      orch.token,
    );
    const [row] = h.all("SELECT * FROM worktrees");
    assert.equal(row.path, await fs.realpath(path.join(realRoot, "w1")));
    await h.ok("session.release", { session: session.id }, orch.token);
    assert.equal(h.plugins.params("release")[0].worktree, "remove");
    assert.notEqual(h.all("SELECT * FROM worktrees")[0].removed_at, null);
  },
);

test(
  "plan:SE-4-2 removed_at is set only when the host's release returned ok",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { orch, session } = await plexusWorktree(h);
    h.host.releaseFails = {
      ok: false,
      code: "not_found",
      reason: "already gone",
    };
    await h.ok("session.release", { session: session.id }, orch.token);
    assert.equal(h.plugins.params("release")[0].worktree, "remove");
    assert.equal(h.row(session.id).state, "ended");
    assert.equal(h.all("SELECT * FROM worktrees")[0].removed_at, null);
  },
);

test(
  "plan:SE-4-3 W4 passes for an unmerged branch when the job's pr ref is cached merged, and fails when it is open",
  OPTS,
  async (t) => {
    for (const state of ["open", "merged"]) {
      const h = await openSessionsHarness(t);
      const { orch, session, wt } = await plexusWorktree(h);
      await commitFile(wt, "change.txt", "x\n", "work");
      h.w.state.db
        .prepare(
          `INSERT INTO ref_cache (key, system, kind, ref_id, title, state, url, detail, fetched_at)
           VALUES (?, 'github', 'pr', 'example-org/app#412', 'PR', ?, NULL, ?, 0)`,
        )
        .run(
          "github:pr:example-org/app#412",
          state === "merged" ? "closed" : "open",
          JSON.stringify(state === "merged" ? { merged: true } : {}),
        );
      await h.ok("session.release", { session: session.id }, orch.token);
      const told = h.plugins.params("release")[0].worktree;
      assert.equal(told, state === "merged" ? "remove" : "keep", state);
      if (state === "open") {
        assert.ok(h.logged.some((l) => /W4/.test(l.message)));
      }
    }
  },
);

test(
  "iter:DIRECT-WORK-1 a merged pull request for another branch of the job does not release the worktree",
  OPTS,
  async (t) => {
    for (const branch of ["feature/other", "feature/node22"]) {
      const h = await openSessionsHarness(t);
      const { orch, session, wt } = await plexusWorktree(h);
      await commitFile(wt, "change.txt", "x\n", "work");
      h.w.state.db
        .prepare(
          `INSERT INTO ref_cache (key, system, kind, ref_id, title, state, url, detail, fetched_at)
           VALUES ('github:pr:example-org/app#412', 'github', 'pr', 'example-org/app#412', 'PR', 'closed', NULL, ?, 0)`,
        )
        .run(JSON.stringify({ branch, merged: true }));
      await h.ok("session.release", { session: session.id }, orch.token);
      assert.equal(
        h.plugins.params("release")[0].worktree,
        branch === "feature/node22" ? "remove" : "keep",
        branch,
      );
    }
  },
);

test(
  "plan:SE-4-4 after the host removes a Plexus-created worktree, the core deletes the branch it created",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { orch, session, repo } = await plexusWorktree(h);
    hostRemovesWorktrees(h, repo);
    await h.ok("session.release", { session: session.id }, orch.token);
    const branches = await runGit(repo, ["branch", "--list", "feature/node22"]);
    assert.equal(branches.stdout.trim(), "");
  },
);

test(
  "plan:SE-4-5 run.report from a session that is not the run's worker is forbidden",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { orch, run, token } = await worker(h);
    refused(
      await h.call("run.report", reportInput("done", run), orch.token),
      "forbidden",
    );
    refused(
      await h.call("run.report", reportInput("done", run), h.tokens.file),
      "forbidden",
    );
    await h.ok("run.report", reportInput("done", run), token);
  },
);

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { commitMessage, createGitLayer } from "../../../src/core/git/index.js";
import {
  commitFile,
  createClock,
  createTempFolders,
  gitLog,
  initGitRepo,
  runGit,
} from "../../helpers/index.js";

/**
 * Two repositories with one commit each, and a git layer over them that
 * cannot see the user's git configuration.
 * @param {import("node:test").TestContext} t
 * @param {Record<string, any>} [extra]
 */
async function setup(t, extra = {}) {
  const { rootDir, dataDir, configDir } = await createTempFolders(t);
  for (const dir of [dataDir, configDir]) await initGitRepo(dir);
  await commitFile(dataDir, "jobs/node22/job.md", "card v1\n", "seed");
  await commitFile(configDir, "plexus.yaml", "git_commits: true\n", "seed");
  const globalConfig = path.join(rootDir, "empty-gitconfig");
  await fs.writeFile(globalConfig, "");
  /** @type {{ message: string, error: unknown }[]} */
  const logged = [];
  const clock = createClock("2027-03-04T05:06:07.000Z");
  const git = createGitLayer({
    dataDir,
    configDir,
    enabled: true,
    author: { name: "Plexus", email: "plexus@localhost" },
    clock,
    env: { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: globalConfig },
    log: (/** @type {string} */ message, /** @type {unknown} */ error) =>
      logged.push({ message, error }),
    ...extra,
  });
  return { dataDir, configDir, git, logged };
}

/**
 * @param {string} root
 * @param {string} rel
 * @param {string} text
 */
async function write(root, rel, text) {
  const file = path.join(root, ...rel.split("/"));
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text);
}

/**
 * Files changed by a commit, sorted.
 * @param {string} dir
 * @param {string} ref
 */
async function filesIn(dir, ref) {
  const { stdout } = await runGit(dir, [
    "show",
    "--name-only",
    "--format=",
    ref,
  ]);
  return stdout.split("\n").filter(Boolean).sort();
}

/**
 * The raw message of a commit.
 * @param {string} dir
 * @param {string} ref
 */
async function rawMessage(dir, ref) {
  const { stdout } = await runGit(dir, ["cat-file", "commit", ref]);
  return stdout.slice(stdout.indexOf("\n\n") + 2);
}

const CARD = "jobs/node22/job.md";

test("behaviour:ZN-01 one commit holds every change, whoever made it", async (t) => {
  const { dataDir, configDir, git } = await setup(t);
  await write(dataDir, CARD, "card v2\n");
  await write(dataDir, "jobs/node22/runs/3/work/plan.md", "plan\n");
  await write(configDir, "plexus.yaml", "port: 7777\n");
  const result = await git.commit("data", "plexus: 2 changes");
  assert.deepEqual(result, { ok: true, committed: true });
  assert.deepEqual(await filesIn(dataDir, "HEAD"), [
    CARD,
    "jobs/node22/runs/3/work/plan.md",
  ]);
  assert.equal(await rawMessage(dataDir, "HEAD"), "plexus: 2 changes\n");
  const { stdout } = await runGit(dataDir, ["status", "--porcelain"]);
  assert.equal(stdout, "");
  // The other repository is its own.
  assert.equal((await gitLog(configDir)).length, 1);
});

test("behaviour:ZN-06 git_commits: false runs no git", async (t) => {
  /** @type {string[][]} */
  const calls = [];
  const { dataDir, git } = await setup(t, {
    enabled: false,
    execGit: async (/** @type {string[]} */ args) => {
      calls.push(args);
      throw new Error("no git expected");
    },
  });
  await write(dataDir, CARD, "card v2\n");
  assert.deepEqual(await git.commit("data", "plexus: x"), {
    ok: true,
    committed: false,
  });
  assert.deepEqual(calls, []);
});

test("data:commit-author", async (t) => {
  const { dataDir, git } = await setup(t);
  const saved = process.env.GIT_AUTHOR_NAME;
  process.env.GIT_AUTHOR_NAME = "Someone Else";
  t.after(() => {
    if (saved === undefined) delete process.env.GIT_AUTHOR_NAME;
    else process.env.GIT_AUTHOR_NAME = saved;
  });
  await write(dataDir, CARD, "card v2\n");
  await git.commit("data", "plexus: x");
  const { stdout } = await runGit(dataDir, [
    "log",
    "-1",
    "--format=%an <%ae> %cn <%ce> %aI %cI",
  ]);
  // Older git versions write UTC as +00:00, newer ones as Z.
  assert.equal(
    stdout.trim().replaceAll("+00:00", "Z"),
    "Plexus <plexus@localhost> Plexus <plexus@localhost> 2027-03-04T05:06:07Z 2027-03-04T05:06:07Z",
  );
});

test("data:commit-message-limits", () => {
  const subject = commitMessage(
    `plexus: node22: job.setSection ${"Next steps ".repeat(10)}`,
  );
  assert.equal([...subject].length, 72);
  assert.ok(subject.endsWith("…"));
  assert.equal(commitMessage("plexus: a\nb"), "plexus: a b");
  const lines = Array.from({ length: 23 }, (_, i) => `line ${i + 1}`);
  assert.equal(
    commitMessage("s", lines),
    `s\n\n${lines.slice(0, 20).join("\n")}\n… and 3 more`,
  );
});

test("data:commit-ignores-hooks-and-signing", async (t) => {
  const { dataDir, git } = await setup(t);
  const hooks = path.join(dataDir, ".git", "hooks");
  await fs.mkdir(hooks, { recursive: true });
  for (const hook of ["pre-commit", "commit-msg", "prepare-commit-msg"]) {
    await fs.writeFile(path.join(hooks, hook), "#!/bin/sh\nexit 1\n");
    await fs.chmod(path.join(hooks, hook), 0o755);
  }
  await runGit(dataDir, ["config", "commit.gpgsign", "true"]);
  await runGit(dataDir, ["config", "gpg.program", "plexus-no-such-gpg"]);
  await runGit(dataDir, ["config", "user.name", "Repo User"]);
  await write(dataDir, CARD, "card v2\n");
  assert.equal((await git.commit("data", "plexus: x")).ok, true);
  const [head] = await gitLog(dataDir);
  assert.equal(head.subject, "plexus: x");
  assert.equal(head.authorName, "Plexus");
  const { stdout } = await runGit(dataDir, ["cat-file", "commit", "HEAD"]);
  assert.doesNotMatch(stdout, /gpgsig/);
});

test("data:commit-failure-keeps-changes-for-the-next", async (t) => {
  const { dataDir, git, logged } = await setup(t);
  const lock = path.join(dataDir, ".git", "index.lock");
  await fs.writeFile(lock, "");
  await write(dataDir, CARD, "card v2\n");
  const result = await git.commit("data", "plexus: one");
  assert.equal(result.ok, false);
  assert.equal(result.committed, false);
  assert.ok(result.error);
  assert.equal(logged.length, 1);
  assert.equal((await gitLog(dataDir)).length, 1);

  await fs.rm(lock);
  await write(dataDir, "STATE.md", "state\n");
  assert.equal((await git.commit("data", "plexus: two")).committed, true);
  assert.equal((await gitLog(dataDir)).length, 2);
  assert.deepEqual(await filesIn(dataDir, "HEAD"), ["STATE.md", CARD]);
});

test("data:commit-deleted-and-unchanged", async (t) => {
  const { dataDir, git } = await setup(t);
  await fs.rm(path.join(dataDir, "jobs", "node22", "job.md"));
  assert.equal((await git.commit("data", "plexus: x")).committed, true);
  assert.deepEqual(await filesIn(dataDir, "HEAD"), [CARD]);
  assert.deepEqual(await git.commit("data", "plexus: y"), {
    ok: true,
    committed: false,
  });
  assert.equal((await gitLog(dataDir)).length, 2);
});

test("data:commit-serialised", async (t) => {
  const { dataDir, git } = await setup(t);
  const results = await Promise.all(
    [1, 2, 3].map(async (n) => {
      await write(dataDir, `jobs/j${n}/job.md`, `card ${n}\n`);
      return git.commit("data", `plexus: ${n}`);
    }),
  );
  assert.ok(results.every((r) => r.ok));
  const { stdout } = await runGit(dataDir, ["status", "--porcelain"]);
  assert.equal(stdout, "");
});

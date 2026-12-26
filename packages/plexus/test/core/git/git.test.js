import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  commandSubject,
  createGitLayer,
  formatCommitMessage,
  outsideSubject,
  RECOVER_SUBJECT,
  scheduleSubject,
} from "../../../src/core/git/index.js";
import { documentRev } from "../../../src/core/store/documents/store.js";
import {
  commitFile,
  createClock,
  createTempFolders,
  gitLog,
  initGitRepo,
  runGit,
} from "../../helpers/index.js";

const EXAMPLES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../../spec/data/examples/commit-messages.txt",
);

async function examples() {
  return (await fs.readFile(EXAMPLES, "utf8"))
    .replace(/\r\n/g, "\n")
    .replace(/\n$/, "")
    .split("\n\n---\n\n");
}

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
  /** @type {{ repo: string, error: string }[]} */
  const failed = [];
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
    onCommitFailed: (/** @type {{ repo: string, error: string }} */ event) =>
      failed.push(event),
    ...extra,
  });
  return { dataDir, configDir, git, logged, failed };
}

/**
 * Writes a file as an editor or a session would, and returns its revision.
 * @param {string} root
 * @param {string} rel
 * @param {string} text
 */
async function write(root, rel, text) {
  const file = path.join(root, ...rel.split("/"));
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text);
  return documentRev(Buffer.from(text, "utf8"));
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

/** @param {(args: string[]) => void} sink */
function refusingGit(sink) {
  return async (/** @type {string[]} */ args) => {
    sink(args);
    throw new Error("no git expected");
  };
}

const jobMove = {
  paths: ["jobs/node22/job.md"],
  job: "node22",
  command: "job.move",
  detail: "active → waiting",
  lines: ["status active → waiting: CI runner image from example-team"],
  actor: "session:01JQ7Y0B4KMP2S8V6W3QZ1A9GF",
  events: { first: 1841, last: 1841 },
};

const stateSet = {
  paths: ["STATE.md"],
  command: "state.set",
  detail: "",
  lines: [],
  actor: "user",
};

test("behaviour:ZN-01", async (t) => {
  const { dataDir, git } = await setup(t);
  await write(dataDir, "jobs/node22/runs/3/work/plan.md", "plan\n");
  git.recordWrite(
    "data",
    "jobs/node22/job.md",
    await write(dataDir, "jobs/node22/job.md", "card v2\n"),
  );

  const result = await git.commit("data", jobMove);
  assert.equal(result.ok, true);
  assert.equal(result.committed, true);

  const log = await gitLog(dataDir);
  assert.equal(log.length, 3);
  assert.equal(log[1].subject, "plexus: outside changes (1 files)");
  assert.deepEqual(await filesIn(dataDir, "HEAD~1"), [
    "jobs/node22/runs/3/work/plan.md",
  ]);
  assert.equal(log[0].subject, "plexus: node22: job.move active → waiting");
  assert.deepEqual(await filesIn(dataDir, "HEAD"), ["jobs/node22/job.md"]);
  assert.equal(await rawMessage(dataDir, "HEAD"), `${(await examples())[0]}\n`);
  const { stdout } = await runGit(dataDir, ["status", "--porcelain"]);
  assert.equal(stdout, "");
});

test("behaviour:ZN-02", async (t) => {
  const { dataDir, git } = await setup(t);
  const file = "jobs/node22/job.md";
  const rev = await write(dataDir, file, "card hand edit\n");
  assert.equal(await git.observe("data", file, rev), true);
  assert.equal(await git.observe("data", file, rev), false);
  assert.deepEqual(await git.outsideWrites("data"), [file]);

  git.recordWrite(
    "data",
    "STATE.md",
    await write(dataDir, "STATE.md", "state\n"),
  );
  await git.commit("data", stateSet);
  const log = await gitLog(dataDir);
  assert.equal(log.length, 3);
  assert.equal(log[1].subject, "plexus: outside changes (1 files)");
  assert.deepEqual(await filesIn(dataDir, "HEAD~1"), [file]);
  assert.deepEqual(await filesIn(dataDir, "HEAD"), ["STATE.md"]);

  // A server write is not an outside write.
  const server = await write(dataDir, file, "card v3\n");
  git.recordWrite("data", file, server);
  assert.equal(await git.observe("data", file, server), false);
});

test("behaviour:ZN-02 without commits", async (t) => {
  /** @type {string[][]} */
  const calls = [];
  const { dataDir, git } = await setup(t, {
    enabled: false,
    execGit: refusingGit((args) => calls.push(args)),
  });
  const file = "jobs/node22/job.md";
  const server = await write(dataDir, file, "card v2\n");
  git.recordWrite("data", file, server);
  assert.equal(await git.observe("data", file, server), false);
  const edit = await write(dataDir, file, "card hand edit\n");
  assert.equal(await git.observe("data", file, edit), true);
  assert.equal(await git.observe("data", file, edit), false);
  assert.deepEqual(await git.outsideWrites("data"), [file]);
  assert.deepEqual(calls, []);
});

test("behaviour:ZN-03", async (t) => {
  const { configDir, git } = await setup(t);
  await write(configDir, "plexus.yaml", "git_commits: true\nport: 7777\n");
  const result = await git.recover("config", { crashed: false });
  assert.equal(result.ok, true);
  const log = await gitLog(configDir);
  assert.equal(log.length, 2);
  assert.equal(log[0].subject, "plexus: outside changes (1 files)");
  assert.deepEqual(await filesIn(configDir, "HEAD"), ["plexus.yaml"]);
  assert.equal(
    await rawMessage(configDir, "HEAD"),
    "plexus: outside changes (1 files)\n\nplexus.yaml\n\nPlexus-Actor: server\n",
  );
});

test("behaviour:ZN-03 after a crash", async (t) => {
  const { dataDir, git } = await setup(t);
  await write(dataDir, "jobs/node22/job.md", "card v2\n");
  await git.recover("data", { crashed: true });
  const log = await gitLog(dataDir);
  assert.equal(RECOVER_SUBJECT, "plexus: recover uncommitted changes");
  assert.equal(log[0].subject, RECOVER_SUBJECT);
  assert.deepEqual(await filesIn(dataDir, "HEAD"), ["jobs/node22/job.md"]);
  const again = await git.recover("data", { crashed: true });
  assert.equal(again.ok, true);
  assert.equal(again.committed, false);
  assert.equal((await gitLog(dataDir)).length, 2);
});

test("behaviour:ZN-06", async (t) => {
  /** @type {string[][]} */
  const calls = [];
  const { dataDir, git } = await setup(t, {
    enabled: false,
    execGit: refusingGit((args) => calls.push(args)),
  });
  await write(dataDir, "jobs/node22/runs/3/work/plan.md", "plan\n");
  git.recordWrite(
    "data",
    "jobs/node22/job.md",
    await write(dataDir, "jobs/node22/job.md", "card v2\n"),
  );
  const result = await git.commit("data", jobMove);
  assert.equal(result.ok, true);
  assert.equal(result.committed, false);
  const recovered = await git.recover("data", { crashed: true });
  assert.equal(recovered.committed, false);
  assert.deepEqual(calls, []);
  assert.equal((await gitLog(dataDir)).length, 1);
});

test("data:commit-repository", async (t) => {
  const { dataDir, configDir, git } = await setup(t);
  await write(dataDir, "jobs/node22/notes/x.md", "note\n");
  git.recordWrite(
    "config",
    "custom/fragments/ci-triage.md",
    await write(configDir, "custom/fragments/ci-triage.md", "fragment\n"),
  );
  await git.commit("config", {
    paths: ["custom/fragments/ci-triage.md"],
    job: "node22",
    command: "config.applyProposal",
    detail: "ci-triage",
    lines: ["proposal ci-triage applied: Add a fragment for CI log triage"],
    actor: "user",
    events: { first: 1852, last: 1852 },
  });
  const configLog = await gitLog(configDir);
  assert.equal(configLog.length, 2);
  assert.equal(
    await rawMessage(configDir, "HEAD"),
    `${(await examples())[3]}\n`,
  );
  const { stdout } = await runGit(configDir, [
    "log",
    "-1",
    "--format=%an <%ae> %cn <%ce> %aI %cI",
  ]);
  // Older git versions write UTC as +00:00, newer ones as Z.
  assert.equal(
    stdout.trim().replaceAll("+00:00", "Z"),
    "Plexus <plexus@localhost> Plexus <plexus@localhost> 2027-03-04T05:06:07Z 2027-03-04T05:06:07Z",
  );
  assert.equal((await gitLog(dataDir)).length, 1);
});

test("data:commit-author-ignores-environment", async (t) => {
  const { dataDir, git } = await setup(t);
  const saved = process.env.GIT_AUTHOR_NAME;
  process.env.GIT_AUTHOR_NAME = "Someone Else";
  t.after(() => {
    if (saved === undefined) delete process.env.GIT_AUTHOR_NAME;
    else process.env.GIT_AUTHOR_NAME = saved;
  });
  git.recordWrite(
    "data",
    "jobs/node22/job.md",
    await write(dataDir, "jobs/node22/job.md", "card v2\n"),
  );
  await git.commit("data", jobMove);
  const [head] = await gitLog(dataDir);
  assert.equal(head.authorName, "Plexus");
});

test("data:commit-message-examples", async () => {
  const built = [
    formatCommitMessage({
      subject: commandSubject({
        job: "node22",
        command: "job.move",
        detail: "active → waiting",
      }),
      lines: ["status active → waiting: CI runner image from example-team"],
      command: "job.move",
      actor: "session:01JQ7Y0B4KMP2S8V6W3QZ1A9GF",
      events: { first: 1841, last: 1841 },
    }),
    formatCommitMessage({
      subject: outsideSubject(3),
      lines: [
        "jobs/node22/notes/runner-image.md",
        "jobs/node22/runs/3/work/plan.md",
        "jobs/node22/runs/3/work/proposals/ci-triage/custom/fragments/ci-triage.md",
      ],
      command: "outbox.approve",
      actor: "server",
    }),
    formatCommitMessage({
      subject: commandSubject({
        job: "node22",
        command: "outbox.approve",
        detail: "0B3D6F9H pr.create",
      }),
      lines: [
        "action 0B3D6F9H pr.create submitted → sending",
        "action 0B3D6F9H pr.create sending → sent: https://github.com/example-org/app/pull/413",
      ],
      command: "outbox.approve",
      actor: "user",
      events: { first: 1835, last: 1836 },
    }),
    formatCommitMessage({
      subject: commandSubject({
        job: "node22",
        command: "config.applyProposal",
        detail: "ci-triage",
      }),
      lines: ["proposal ci-triage applied: Add a fragment for CI log triage"],
      command: "config.applyProposal",
      actor: "user",
      events: { first: 1852, last: 1852 },
    }),
    formatCommitMessage({
      subject: scheduleSubject({
        entry: "core:archive",
        detail: "2 jobs archived",
      }),
      lines: [
        "job release-notes archived to archive/2027/release-notes",
        "job flaky-test archived to archive/2027/flaky-test",
      ],
      schedule: "core:archive",
      actor: "schedule:core:archive",
      events: { first: 1902, last: 1903 },
    }),
  ];
  assert.deepEqual(built, await examples());
});

test("data:commit-message-outside", async (t) => {
  const { dataDir, git } = await setup(t);
  await write(dataDir, "jobs/node22/runs/3/work/plan.md", "p\n");
  await write(dataDir, "jobs/node22/notes/runner-image.md", "n\n");
  await write(
    dataDir,
    "jobs/node22/runs/3/work/proposals/ci-triage/custom/fragments/ci-triage.md",
    "f\n",
  );
  git.recordWrite(
    "data",
    "jobs/node22/job.md",
    await write(dataDir, "jobs/node22/job.md", "card v2\n"),
  );
  await git.commit("data", {
    paths: ["jobs/node22/job.md"],
    job: "node22",
    command: "outbox.approve",
    detail: "0B3D6F9H pr.create",
    lines: [],
    actor: "user",
  });
  assert.equal(
    await rawMessage(dataDir, "HEAD~1"),
    `${(await examples())[1]}\n`,
  );
});

test("data:commit-message-limits", () => {
  const subject = commandSubject({
    job: "node22",
    command: "job.setSection",
    detail: "Next steps ".repeat(10),
  });
  assert.equal([...subject].length, 72);
  assert.ok(subject.startsWith("plexus: node22: job.setSection Next steps"));
  assert.ok(subject.endsWith("…"));
  assert.equal(
    commandSubject({ command: "state.set", detail: "STATE.md" }),
    "plexus: state.set STATE.md",
  );
  const lines = Array.from({ length: 23 }, (_, i) => `line ${i + 1}`);
  assert.equal(
    formatCommitMessage({ subject: "s", lines, command: "c", actor: "a" }),
    `s\n\n${lines.slice(0, 20).join("\n")}\n… and 3 more\n\nPlexus-Command: c\nPlexus-Actor: a`,
  );
  assert.equal(
    formatCommitMessage({ subject: "s", lines: [], command: "c", actor: "a" }),
    "s\n\nPlexus-Command: c\nPlexus-Actor: a",
  );
});

test("data:commit-hook-failure", async (t) => {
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
  git.recordWrite(
    "data",
    "jobs/node22/job.md",
    await write(dataDir, "jobs/node22/job.md", "card v2\n"),
  );
  const result = await git.commit("data", jobMove);
  assert.equal(result.ok, true);
  const [head] = await gitLog(dataDir);
  assert.equal(head.subject, "plexus: node22: job.move active → waiting");
  assert.equal(head.authorName, "Plexus");
  const { stdout } = await runGit(dataDir, ["cat-file", "commit", "HEAD"]);
  assert.doesNotMatch(stdout, /gpgsig/);
});

test("data:commit-failure-logged", async (t) => {
  const { dataDir, git, logged, failed } = await setup(t);
  const lock = path.join(dataDir, ".git", "index.lock");
  await fs.writeFile(lock, "");
  git.recordWrite(
    "data",
    "jobs/node22/job.md",
    await write(dataDir, "jobs/node22/job.md", "card v2\n"),
  );
  const result = await git.commit("data", jobMove);
  assert.equal(result.ok, false);
  assert.equal(result.committed, false);
  assert.equal(failed.length, 1);
  assert.equal(failed[0].repo, "data");
  assert.equal(typeof failed[0].error, "string");
  assert.ok(failed[0].error.length > 0);
  assert.equal(logged.length, 1);
  assert.equal((await gitLog(dataDir)).length, 1);

  await fs.rm(lock);
  git.recordWrite(
    "data",
    "STATE.md",
    await write(dataDir, "STATE.md", "state\n"),
  );
  const next = await git.commit("data", stateSet);
  assert.equal(next.ok, true);
  assert.equal((await gitLog(dataDir)).length, 2);
  assert.deepEqual(await filesIn(dataDir, "HEAD"), [
    "STATE.md",
    "jobs/node22/job.md",
  ]);
});

test("data:commit-failure-not-thrown", async (t) => {
  const { git, failed } = await setup(t, {
    execGit: async () => {
      throw new Error("git exploded");
    },
  });
  const result = await git.commit("data", jobMove);
  assert.equal(result.ok, false);
  assert.deepEqual(failed, [{ repo: "data", error: "git exploded" }]);
  const recovered = await git.recover("config", { crashed: false });
  assert.equal(recovered.ok, false);
  assert.equal(failed[1].repo, "config");
});

test("data:commit-deleted-and-unchanged", async (t) => {
  const { dataDir, git } = await setup(t);
  await fs.rm(path.join(dataDir, "jobs", "node22", "job.md"));
  git.recordWrite("data", "jobs/node22/job.md", null);
  const result = await git.commit("data", jobMove);
  assert.equal(result.ok, true);
  assert.deepEqual(await filesIn(dataDir, "HEAD"), ["jobs/node22/job.md"]);
  assert.equal((await gitLog(dataDir)).length, 2);

  const again = await git.commit("data", jobMove);
  assert.equal(again.ok, true);
  assert.equal(again.committed, false);
  assert.equal((await gitLog(dataDir)).length, 2);
});

test("data:commit-absolute-paths", async (t) => {
  const { dataDir, git } = await setup(t);
  const abs = path.join(dataDir, "jobs", "node22", "job.md");
  git.recordWrite(
    "data",
    abs,
    await write(dataDir, "jobs/node22/job.md", "v2\n"),
  );
  await git.commit("data", { ...jobMove, paths: [abs] });
  assert.deepEqual(await filesIn(dataDir, "HEAD"), ["jobs/node22/job.md"]);
  assert.deepEqual(await git.outsideWrites("data"), []);
});

test("data:commit-serialised", async (t) => {
  const { dataDir, git } = await setup(t);
  const runs = [1, 2, 3].map(async (n) => {
    const rel = `jobs/j${n}/job.md`;
    git.recordWrite("data", rel, await write(dataDir, rel, `card ${n}\n`));
    return git.commit("data", {
      paths: [rel],
      job: `j${n}`,
      command: "job.create",
      detail: "",
      lines: [],
      actor: "user",
    });
  });
  const results = await Promise.all(runs);
  assert.ok(results.every((r) => r.ok));
  const { stdout } = await runGit(dataDir, ["status", "--porcelain"]);
  assert.equal(stdout, "");
});

test("plan:DS-7-git-exact", { timeout: 60000 }, async (t) => {
  const { dataDir, git } = await setup(t);
  const a = "jobs/node22/runs/1/brief.md";
  const b = "jobs/node22/runs/2/brief.md";
  git.recordWrite("data", a, await write(dataDir, a, "brief 1\n"));
  git.recordWrite("data", b, await write(dataDir, b, "brief 2\n"));
  await write(dataDir, "jobs/node22/notes/n.md", "note\n");

  const first = await git.commit("data", {
    ...jobMove,
    paths: [a],
    exact: true,
  });
  assert.equal(first.ok, true);
  assert.equal(first.committed, true);
  const log = await gitLog(dataDir);
  assert.equal(log[1].subject, "plexus: outside changes (1 files)");
  assert.deepEqual(await filesIn(dataDir, "HEAD~1"), [
    "jobs/node22/notes/n.md",
  ]);
  assert.deepEqual(await filesIn(dataDir, "HEAD"), [a]);
  // b is another command's pending write: neither committed nor outside.
  assert.deepEqual(await git.outsideWrites("data"), []);
  const before = (await gitLog(dataDir)).length;

  const second = await git.commit("data", {
    ...jobMove,
    paths: [b],
    exact: true,
  });
  assert.equal(second.committed, true);
  const after = await gitLog(dataDir);
  assert.equal(after.length, before + 1);
  assert.deepEqual(await filesIn(dataDir, "HEAD"), [b]);
  const { stdout } = await runGit(dataDir, ["status", "--porcelain"]);
  assert.equal(stdout, "");
});

test("plan:DS-7-git-default-unchanged", { timeout: 60000 }, async (t) => {
  const { dataDir, git } = await setup(t);
  const a = "jobs/node22/runs/1/brief.md";
  const b = "jobs/node22/runs/2/brief.md";
  git.recordWrite("data", a, await write(dataDir, a, "brief 1\n"));
  git.recordWrite("data", b, await write(dataDir, b, "brief 2\n"));
  await git.commit("data", { ...jobMove, paths: [a] });
  assert.deepEqual(await filesIn(dataDir, "HEAD"), [a, b]);
});

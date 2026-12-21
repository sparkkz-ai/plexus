// The orchestrator box of a task in a project (behaviour `runs-sessions.md`
// report_to and Role leases, `roles.md` footer): a task reports to its
// project's orchestrator and never holds its own job orchestrator lease. The
// `project` key is written into the card directly; the job commands that set
// it are a separate change.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadLayer, resolveLayers } from "../../../src/core/layers/index.js";
import { BRIEF, OPTS, openSessionsHarness } from "./harness.js";

const CORE = fileURLToPath(new URL("../../../content/", import.meta.url));

// Every test here opens the harness with `gitCommits: false`: the RS-33 tests
// ran 55 to 80 git processes each, and a process spawn costs about a second on
// the Windows runner. Nothing asserted here reads commit history.
/** @param {any} res @param {string} code */
function refused(res, code) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, code, JSON.stringify(res));
}

/** @param {any} h */
const workPath = (h) => path.resolve(h.w.dataDir, "..", "work");

/**
 * Rewrites front-matter lines of a job card on disk.
 * @param {any} h @param {string} id @param {Record<string, string>} keys
 */
async function setFront(h, id, keys) {
  const file = path.join(h.w.dataDir, "jobs", id, "job.md");
  let text = await fs.readFile(file, "utf8");
  for (const [key, value] of Object.entries(keys)) {
    const line = new RegExp(`^${key}: .*$`, "m");
    text = line.test(text)
      ? text.replace(line, `${key}: ${value}`)
      : text.replace(/^---\n/, `---\n${key}: ${value}\n`);
  }
  await fs.writeFile(file, text);
}

/**
 * Marks a job done on disk (`done` needs an outcome and a close time).
 * @param {any} h @param {string} id
 */
async function finish(h, id) {
  const file = path.join(h.w.dataDir, "jobs", id, "job.md");
  const created = /^created: (.*)$/m.exec(await fs.readFile(file, "utf8"));
  await setFront(h, id, {
    status: "done",
    outcome: "completed",
    closed: /** @type {string} */ (created?.[1]),
  });
}

/**
 * Project `cba` with tasks `fix-ci` and `old-task` in it, and `loose`
 * outside it.
 * @param {any} h
 */
async function projectWithTasks(h) {
  for (const id of ["cba", "fix-ci", "old-task", "loose"]) {
    await h.ok("job.create", { id, title: `Job ${id}` });
  }
  await setFront(h, "cba", { type: "project" });
  await setFront(h, "fix-ci", { project: "cba" });
  await setFront(h, "old-task", { project: "cba" });
}

/**
 * Starts a worker of a new `mode` run of `job` as the user. Resolves with
 * the session's `report_to`.
 * @param {any} h @param {string} job @param {string} mode
 */
async function userStartedReportTo(h, job, mode) {
  const { run } = await h.ok("run.create", { job, brief: BRIEF, mode });
  const res = await h.ok("session.start", {
    role: "worker",
    job,
    run,
    placement: { kind: "folder", path: workPath(h) },
  });
  return res.session.report_to;
}

/** Starts the job orchestrator of `job`. @param {any} h @param {string} job */
async function startOrchestrator(h, job) {
  const orch = await h.orchestrator();
  await h.ok(
    "session.start",
    {
      role: "job_orchestrator",
      job,
      placement: { kind: "folder", path: workPath(h) },
    },
    orch.token,
  );
}

test(
  "behaviour:RS-33 a user-started interactive run of a task reports to its project's orchestrator",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, { gitCommits: false });
    await projectWithTasks(h);
    assert.equal(await userStartedReportTo(h, "fix-ci", "interactive"), "user");
    await startOrchestrator(h, "cba");
    assert.equal(
      await userStartedReportTo(h, "old-task", "interactive"),
      "role:job_orchestrator:cba",
    );
    assert.equal(
      await userStartedReportTo(h, "old-task", "yolo"),
      "role:job_orchestrator:cba",
    );
    assert.equal(await userStartedReportTo(h, "fix-ci", "standard"), "user");
    assert.equal(await userStartedReportTo(h, "loose", "interactive"), "user");
  },
);

test(
  "behaviour:RS-33 a task whose project is done or missing keeps its own box",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, { gitCommits: false });
    await projectWithTasks(h);
    await startOrchestrator(h, "cba");
    await finish(h, "cba");
    assert.equal(await userStartedReportTo(h, "fix-ci", "interactive"), "user");
    await setFront(h, "old-task", { project: "gone" });
    assert.equal(
      await userStartedReportTo(h, "old-task", "interactive"),
      "user",
    );
  },
);

test(
  "behaviour:RS-34 a job orchestrator lease for a task in an open project is refused conflict naming the project",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, { gitCommits: false });
    await projectWithTasks(h);
    const orch = await h.orchestrator();
    const started = await h.call(
      "session.start",
      {
        role: "job_orchestrator",
        job: "fix-ci",
        placement: { kind: "folder", path: workPath(h) },
      },
      orch.token,
    );
    refused(started, "conflict");
    assert.equal(started.error.details.project, "cba");
    assert.match(started.error.message, /cba/);
    h.knows({ FAKE_SESSION: "j-1" }, "j-1");
    const registered = await h.call(
      "session.register",
      { role: "job_orchestrator", job: "fix-ci", env: { FAKE_SESSION: "j-1" } },
      h.tokens.file,
    );
    refused(registered, "conflict");
    assert.equal(registered.error.details.project, "cba");
    assert.equal(
      h.all("SELECT 1 FROM role_leases WHERE role = 'job_orchestrator:fix-ci'")
        .length,
      0,
    );
    await h.ok(
      "session.start",
      {
        role: "job_orchestrator",
        job: "loose",
        placement: { kind: "folder", path: workPath(h) },
      },
      orch.token,
    );
    await finish(h, "cba");
    await h.ok(
      "session.start",
      {
        role: "job_orchestrator",
        job: "fix-ci",
        placement: { kind: "folder", path: workPath(h) },
      },
      orch.token,
    );
  },
);

test(
  "behaviour:RL-10 role.show for a project orchestrator lists the open task ids in the footer; other jobs have no Tasks line",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, { gitCommits: false });
    const core = await loadLayer(CORE);
    /** @type {any} */ (h.sessions).instructions = {
      resolution: resolveLayers([core]),
      core,
      configDir: h.w.configDir,
    };
    await projectWithTasks(h);
    await finish(h, "old-task");
    const shown = await h.ok("role.show", {
      role: "job_orchestrator",
      job: "cba",
    });
    assert.match(shown.text, /\nTasks: fix-ci\nUnread mail: /, shown.text);
    await finish(h, "fix-ci");
    const none = await h.ok("role.show", {
      role: "job_orchestrator",
      job: "cba",
    });
    assert.match(none.text, /\nTasks: none\n/, none.text);
    const plain = await h.ok("role.show", {
      role: "job_orchestrator",
      job: "loose",
    });
    assert.ok(!/^Tasks: /m.test(plain.text), plain.text);
  },
);

/**
 * Creates a standard run of `job` and returns the worker's `role.show` text.
 * @param {any} h @param {string} job
 */
async function workerText(h, job) {
  const { run } = await h.ok("run.create", { job, brief: BRIEF });
  return (await h.ok("role.show", { role: "worker", job, run })).text;
}

/** @param {any} h */
async function useCoreInstructions(h) {
  const core = await loadLayer(CORE);
  /** @type {any} */ (h.sessions).instructions = {
    resolution: resolveLayers([core]),
    core,
    configDir: h.w.configDir,
  };
}

test(
  "behaviour:RL-12 a worker's footer names the project background file only when its open project has one",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, { gitCommits: false });
    await useCoreInstructions(h);
    await projectWithTasks(h);
    const file = path.join(
      h.w.dataDir,
      "jobs",
      "cba",
      "notes",
      "background.md",
    );
    assert.ok(
      !/^Project background: /m.test(await workerText(h, "fix-ci")),
      "no file",
    );
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "# Background\n");
    const text = await workerText(h, "fix-ci");
    assert.ok(text.split("\n").includes(`Project background: ${file}`), text);
    assert.ok(
      !/^Project background: /m.test(await workerText(h, "loose")),
      "no project",
    );
    await finish(h, "cba");
    assert.ok(
      !/^Project background: /m.test(await workerText(h, "fix-ci")),
      "done project",
    );
  },
);

test(
  "behaviour:RL-13 a project orchestrator's footer names the background file only when it exists",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, { gitCommits: false });
    await useCoreInstructions(h);
    await projectWithTasks(h);
    const show = async (/** @type {string} */ job) =>
      (await h.ok("role.show", { role: "job_orchestrator", job })).text;
    assert.ok(!/^Project background: /m.test(await show("cba")));
    const file = path.join(
      h.w.dataDir,
      "jobs",
      "cba",
      "notes",
      "background.md",
    );
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "# Background\n");
    assert.ok(
      (await show("cba")).split("\n").includes(`Project background: ${file}`),
    );
    assert.ok(!/^Project background: /m.test(await show("loose")));
  },
);

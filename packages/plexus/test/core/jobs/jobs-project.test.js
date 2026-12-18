import assert from "node:assert/strict";
import test from "node:test";
import { OPTS, openJobsHarness } from "./harness.js";

/** @param {any} res @param {string} code */
function refused(res, code) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, code, JSON.stringify(res));
}

const TYPES = {
  task: { name: "task" },
  review: { name: "review" },
  project: {
    name: "project",
    sections: [
      { name: "Plan", mode: "replace" },
      { name: "In flight", mode: "replace" },
    ],
  },
};

/** @param {import("node:test").TestContext} t */
async function open(t) {
  const h = await openJobsHarness(t, {
    jobTypes: (/** @type {string} */ n) => /** @type {any} */ (TYPES)[n],
  });
  await h.ok("job.create", { id: "build", title: "Build", type: "project" });
  return h;
}

test("behaviour:JOB-18", OPTS, async (t) => {
  const h = await open(t);
  const job = await h.ok("job.create", {
    id: "nodeup",
    title: "Node 22",
    project: "build",
  });
  assert.equal(job.project, "build");
  assert.equal((await h.front("nodeup")).project, "build");
  assert.equal((await h.ok("job.show", { id: "nodeup" })).project, "build");
  const board = await h.ok("board.show", {});
  const cards = board.columns.flatMap((/** @type {any} */ c) => c.cards);
  assert.equal(
    cards.find((/** @type {any} */ c) => c.id === "job:nodeup").project,
    "build",
  );
  assert.equal(
    cards.find((/** @type {any} */ c) => c.id === "job:build").project,
    undefined,
  );
  // setFields sets it on an existing job.
  await h.ok("job.create", { id: "other", title: "Other" });
  const set = await h.ok("job.setFields", { id: "other", project: "build" });
  assert.equal(set.project, "build");
  assert.deepEqual(
    h.events(h.lastSeq() - 1).map((e) => [e.type, e.data]),
    [["job.updated", { fields: ["project"] }]],
  );
});

test("behaviour:JOB-19", OPTS, async (t) => {
  const h = await open(t);
  await h.ok("job.create", { id: "plain", title: "Plain" });
  await h.ok("job.create", { id: "gone", title: "Gone", type: "project" });
  await h.ok("job.move", { id: "gone", status: "done", outcome: "completed" });
  const seq = h.lastSeq();
  for (const project of ["missing", "plain", "gone"]) {
    refused(
      await h.call("job.create", { id: "t1", title: "T", project }),
      "invalid",
    );
    refused(await h.call("job.setFields", { id: "plain", project }), "invalid");
  }
  assert.equal(h.lastSeq(), seq);
  assert.equal((await h.front("plain")).project, undefined);
});

test("behaviour:JOB-20", OPTS, async (t) => {
  const h = await open(t);
  refused(
    await h.call("job.create", {
      id: "p2",
      title: "P2",
      type: "project",
      project: "build",
    }),
    "invalid",
  );
  refused(
    await h.call("job.create", {
      id: "r1",
      title: "R",
      type: "review",
      project: "build",
    }),
    "invalid",
  );
  refused(
    await h.call("job.setFields", { id: "build", project: "build" }),
    "invalid",
  );
  await h.ok("job.create", { id: "t1", title: "T", project: "build" });
  refused(
    await h.call("job.setFields", { id: "t1", type: "review" }),
    "invalid",
  );
  refused(await h.call("job.move", { id: "t1", type: "review" }), "invalid");
  assert.equal((await h.front("t1")).type, "task");
  const ok = await h.ok("job.setFields", {
    id: "t1",
    type: "review",
    project: null,
  });
  assert.equal(ok.type, "review");
  assert.equal(ok.project, undefined);
});

test("behaviour:JOB-21", OPTS, async (t) => {
  const h = await open(t);
  await h.ok("job.create", { id: "t1", title: "T", project: "build" });
  const res = await h.ok("job.setFields", { id: "t1", project: null });
  assert.equal(res.project, undefined);
  assert.equal((await h.front("t1")).project, undefined);
  // Removing a key that is not set changes nothing.
  const seq = h.lastSeq();
  await h.ok("job.setFields", { id: "t1", project: null });
  assert.equal(h.lastSeq(), seq);
});

test("behaviour:JOB-22", OPTS, async (t) => {
  const h = await open(t);
  await h.ok("job.create", { id: "t1", title: "T", project: "build" });
  await h.ok("job.move", { id: "build", status: "done", outcome: "completed" });
  assert.equal((await h.front("t1")).project, "build");
  const res = await h.ok("job.setFields", { id: "t1", title: "T two" });
  assert.equal(res.title, "T two");
  assert.equal(res.project, "build");
  // A key to a done project cannot be set again on another job.
  await h.ok("job.create", { id: "t2", title: "T2" });
  refused(
    await h.call("job.setFields", { id: "t2", project: "build" }),
    "invalid",
  );
});

test("behaviour:JOB-23", OPTS, async (t) => {
  const h = await open(t);
  await h.ok("job.create", { id: "ci", title: "CI", type: "project" });
  await h.ok("job.create", { id: "a", title: "A", project: "build" });
  await h.ok("job.create", { id: "b", title: "B", project: "ci" });
  await h.ok("job.create", { id: "c", title: "C" });
  const board = await h.ok("board.show", { project: "build" });
  const ids = board.columns.flatMap((/** @type {any} */ col) =>
    col.cards.map((/** @type {any} */ c) => c.id),
  );
  assert.deepEqual(ids, ["job:a"]);
});

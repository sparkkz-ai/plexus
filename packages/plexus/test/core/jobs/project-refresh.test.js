// `project.refresh` and `job.show` `in_flight` (behaviour `jobs.md`, In flight;
// api `commands/jobs.md` project.refresh).

import assert from "node:assert/strict";
import test from "node:test";
import { OPTS, openJobsHarness } from "./harness.js";

const TYPES = {
  task: { name: "task" },
  project: {
    name: "project",
    fields: {
      type: "object",
      additionalProperties: false,
      properties: {
        watch: {
          type: "object",
          additionalProperties: false,
          required: ["system"],
          properties: { system: { type: "string" }, query: { type: "string" } },
        },
      },
    },
    sections: [
      { name: "Plan", mode: "replace" },
      { name: "In flight", mode: "replace" },
    ],
  },
};

const EPIC = { system: "jira", kind: "issue", id: "EPIC-1", role: "primary" };

/** @param {string} id @param {Record<string, unknown>} [more] */
const issue = (id, more = {}) => ({
  ref: { system: "jira", kind: "issue", id },
  ok: true,
  title: `Title ${id}`,
  state: "active",
  state_label: "In Progress",
  url: `https://example.com/browse/${id}`,
  ...more,
});

/**
 * A fake Jira integration with `refs.watch`.
 * @param {{ items?: any[], complete?: boolean, watchFails?: boolean }} [o]
 */
function fakeJira(o = {}) {
  /** @type {{ id: string, method: string, params: any }[]} */
  const calls = [];
  const state = {
    items: o.items ?? [
      issue("CHILD-1", { assignee: "Ada Example" }),
      issue("CHILD-2", { state_label: "Blocked", blocked: true }),
    ],
    complete: o.complete ?? true,
    watchFails: o.watchFails ?? false,
  };
  const plugins = {
    "integration-jira": { interface: "integration", state: "ready" },
  };
  return {
    calls,
    state,
    ids: () => Object.keys(plugins),
    info: (/** @type {string} */ id) => ({
      id,
      .../** @type {any} */ (plugins)[id],
    }),
    capabilities: () => ({ refs: true, poll: true, watch: true }),
    async call(
      /** @type {string} */ id,
      /** @type {string} */ method,
      /** @type {any} */ params,
    ) {
      calls.push({ id, method, params });
      if (method === "refs.watch") {
        if (state.watchFails) return { ok: false, code: "invalid" };
        return { ok: true, items: state.items, complete: state.complete };
      }
      if (method === "refs.get") {
        return {
          ok: true,
          items: params.refs.map((/** @type {any} */ r) => issue(r.id)),
        };
      }
      return { ok: false, code: "unknown_method" };
    },
  };
}

/**
 * @param {import("node:test").TestContext} t
 * @param {Parameters<typeof fakeJira>[0]} [jira]
 */
async function open(t, jira) {
  const plugins = fakeJira(jira);
  const h = await openJobsHarness(t, {
    plugins,
    jobTypes: (/** @type {string} */ n) => /** @type {any} */ (TYPES)[n],
  });
  await h.ok("job.create", {
    id: "build",
    title: "Build",
    type: "project",
    refs: [EPIC],
    fields: { watch: { system: "jira" } },
  });
  return { h, plugins };
}

/** @param {Awaited<ReturnType<typeof open>>["h"]} h */
function watchRows(h) {
  return h.w
    .all("SELECT project, ref, info, seen_at FROM watch_cache ORDER BY rowid")
    .map((r) => ({ ...r, info: JSON.parse(String(r.info)) }));
}

let seeded = 0;

/**
 * A live job orchestrator session holding the lease of `job`.
 * @param {Awaited<ReturnType<typeof open>>["h"]} h
 * @param {string} job
 */
function liveLease(h, job) {
  seeded += 1;
  const id = `01JQC1000000000000000${String(seeded).padStart(5, "0")}`;
  const at = h.w.clock.nowMs();
  h.w.state.db
    .prepare(
      `INSERT INTO sessions (id, role, job, name, host, runtime, host_ref, report_to,
         credential, token_sha256, state, created_at, started_at)
       VALUES (?, 'job_orchestrator', ?, ?, 'host-fake', 'runtime-fake', ?, 'user', 'agent', ?, 'live', ?, ?)`,
    )
    .run(
      id,
      job,
      `lead-${seeded}`,
      JSON.stringify({ host: "fake", id: `h-${seeded}` }),
      String(seeded).padStart(64, "1"),
      at,
      at,
    );
  h.w.state.db
    .prepare(
      "INSERT INTO role_leases (role, session, acquired_at) VALUES (?, ?, ?)",
    )
    .run(`job_orchestrator:${job}`, id, at);
  return id;
}

/** @param {Awaited<ReturnType<typeof open>>["h"]} h @param {string} box */
function requestsIn(h, box) {
  return h.w
    .all(
      "SELECT kind, subject, body, job, from_actor FROM messages WHERE mailbox = ? ORDER BY seq",
      box,
    )
    .map((r) => ({ ...r }));
}

test("behaviour:JOB-24", OPTS, async (t) => {
  const { h, plugins } = await open(t);
  const res = await h.ok("project.refresh", { job: "build" });
  assert.equal(res.job, "build");
  assert.deepEqual(res.watch, {
    status: "ok",
    count: 2,
    complete: true,
    error: null,
  });
  assert.equal(res.refs, 1);
  assert.equal(res.request, null);

  // No query: the watch is the descendants of the project's primary ref.
  const watch = plugins.calls.filter((c) => c.method === "refs.watch");
  assert.deepEqual(
    watch.map((c) => [c.id, c.params]),
    [
      [
        "integration-jira",
        {
          watch: {
            children_of: { system: "jira", kind: "issue", id: "EPIC-1" },
          },
        },
      ],
    ],
  );
  // The project's own refs are fetched again, bypassing the cache.
  const get = plugins.calls.filter((c) => c.method === "refs.get");
  assert.deepEqual(
    get.map((c) => c.params.refs.map((/** @type {any} */ r) => r.id)),
    [["EPIC-1"]],
  );

  const rows = watchRows(h);
  assert.deepEqual(
    rows.map((r) => [r.project, r.ref]),
    [
      ["build", "jira:issue:CHILD-1"],
      ["build", "jira:issue:CHILD-2"],
    ],
  );
  assert.equal(rows[0].info.assignee, "Ada Example");
  assert.equal(rows[0].info.ok, undefined);
  assert.equal(rows[1].info.blocked, true);
  assert.equal(rows[0].seen_at, h.w.clock.nowMs());

  // A second refresh replaces the rows, not adds to them.
  h.w.clock.advance(60000);
  plugins.state.items = [issue("CHILD-3")];
  plugins.state.complete = false;
  const second = await h.ok("project.refresh", { job: "build" });
  assert.deepEqual(second.watch, {
    status: "ok",
    count: 1,
    complete: false,
    error: null,
  });
  assert.deepEqual(
    watchRows(h).map((r) => r.ref),
    ["jira:issue:CHILD-3"],
  );
});

test("behaviour:JOB-24 a query replaces children_of; no primary ref and no query watches nothing", async (t) => {
  const { h, plugins } = await open(t);
  await h.ok("job.setFields", {
    id: "build",
    fields: { watch: { system: "jira", query: "labels = gateway" } },
  });
  await h.ok("project.refresh", { job: "build" });
  assert.deepEqual(
    plugins.calls.find((c) => c.method === "refs.watch")?.params,
    { watch: { query: "labels = gateway" } },
  );
  assert.equal(watchRows(h).length, 2);

  // Without a query or a primary ref of the system, nothing is watched and
  // the earlier rows go.
  await h.ok("job.setFields", {
    id: "build",
    refs: [],
    fields: { watch: { system: "jira" } },
  });
  plugins.calls.length = 0;
  const res = await h.ok("project.refresh", { job: "build" });
  assert.deepEqual(res.watch, {
    status: "none",
    count: 0,
    complete: null,
    error: null,
  });
  assert.equal(plugins.calls.length, 0);
  assert.deepEqual(watchRows(h), []);
  const shown = await h.ok("job.show", { id: "build" });
  assert.deepEqual(shown.in_flight.watch, { refreshed: null, complete: null });
});

test("behaviour:JOB-25", OPTS, async (t) => {
  const { h } = await open(t);
  await h.ok("job.create", {
    id: "design",
    title: "Design",
    project: "build",
    card: "Draft the design",
    refs: [{ system: "jira", kind: "issue", id: "CHILD-1", role: "related" }],
  });
  await h.ok("job.create", {
    id: "certs",
    title: "Certs",
    project: "build",
  });
  await h.ok("job.move", {
    id: "certs",
    status: "waiting",
    waiting_on: "security",
  });
  await h.ok("job.create", {
    id: "finished",
    title: "Finished",
    project: "build",
  });
  await h.ok("job.move", {
    id: "finished",
    status: "done",
    outcome: "completed",
  });
  await h.ok("job.create", { id: "elsewhere", title: "Elsewhere" });
  await h.ok("mail.send", {
    to: "role:orchestrator",
    kind: "request",
    subject: "job:certs",
    body: "Chase security",
    job: "certs",
  });
  await h.ok("project.refresh", { job: "build" });
  await h.ok("job.setSection", {
    id: "build",
    section: "In flight",
    text: "- Email to the vendor, sent Monday",
    mode: "replace",
  });

  const { in_flight: flight } = await h.ok("job.show", { id: "build" });
  // The project's open jobs, not the done one or the unrelated one.
  assert.deepEqual(
    flight.jobs.map((/** @type {any} */ j) => [j.id, j.status, j.waiting_on]),
    [
      ["design", "todo", null],
      ["certs", "waiting", "security"],
    ],
  );
  const byId = Object.fromEntries(
    flight.jobs.map((/** @type {any} */ j) => [j.id, j]),
  );
  assert.equal(byId.design.line, "Draft the design");
  assert.equal(byId.design.needs_you, false);
  assert.equal(byId.certs.needs_you, true);
  // CHILD-1 is a ref of the open job `design`, so it is not listed again.
  assert.deepEqual(
    flight.watched.map((/** @type {any} */ w) => w.ref.id),
    ["CHILD-2"],
  );
  assert.deepEqual(flight.watched[0], {
    ref: { system: "jira", kind: "issue", id: "CHILD-2" },
    title: "Title CHILD-2",
    state: "active",
    state_label: "Blocked",
    url: "https://example.com/browse/CHILD-2",
    assignee: null,
    blocked: true,
    seen: flight.watch.refreshed,
  });
  assert.match(flight.watch.refreshed, /^2027-03-03T10:\d\d:\d\d\+00:00$/);
  assert.equal(flight.watch.complete, true);
  assert.equal(flight.items, "- Email to the vendor, sent Monday");

  // Only a project has in_flight.
  const task = await h.ok("job.show", { id: "design" });
  assert.equal(task.in_flight, undefined);
});

test("behaviour:JOB-26", OPTS, async (t) => {
  const { h } = await open(t);
  // No live orchestrator: the server parts run and nothing is sent.
  const none = await h.ok("project.refresh", { job: "build" });
  assert.equal(none.request, null);
  assert.deepEqual(requestsIn(h, "role:job_orchestrator:build"), []);

  liveLease(h, "build");
  const asked = await h.ok("project.refresh", { job: "build" });
  assert.match(asked.request, /^[0-9A-Z]{26}$/);
  assert.deepEqual(requestsIn(h, "role:job_orchestrator:build"), [
    {
      kind: "request",
      subject: "job:build",
      body: "Refresh the In flight items for project build: re-check each task and rewrite the In flight section.",
      job: "build",
      from_actor: "user",
    },
  ]);

  // ask: false (the popup refresh) runs the server parts only.
  const quiet = await h.ok("project.refresh", { job: "build", ask: false });
  assert.equal(quiet.request, null);
  assert.equal(requestsIn(h, "role:job_orchestrator:build").length, 1);

  // An agent refreshes without sending the user-only request.
  const byAgent = await h.ok("project.refresh", { job: "build" }, "agent");
  assert.equal(byAgent.request, null);
  assert.equal(requestsIn(h, "role:job_orchestrator:build").length, 1);
});

test("behaviour:JOB-27", OPTS, async (t) => {
  const { h, plugins } = await open(t);
  await h.ok("project.refresh", { job: "build" });
  const before = watchRows(h);
  assert.equal(before.length, 2);

  // A failed watch leaves the cache and still refreshes the refs.
  h.w.clock.advance(60000);
  plugins.state.watchFails = true;
  plugins.calls.length = 0;
  const failed = await h.ok("project.refresh", { job: "build" });
  assert.deepEqual(failed.watch, {
    status: "failed",
    count: 0,
    complete: null,
    error: "invalid",
  });
  assert.equal(failed.refs, 1);
  assert.deepEqual(watchRows(h), before);

  // A system with no ready integration fails the same way.
  await h.ok("job.setFields", {
    id: "build",
    fields: { watch: { system: "linear", query: "x" } },
  });
  const missing = await h.ok("project.refresh", { job: "build" });
  assert.equal(missing.watch.status, "failed");
  assert.equal(missing.watch.error, "no ready integration linear");

  const refusal = async (
    /** @type {any} */ args,
    /** @type {string} */ code,
  ) => {
    const res = await h.call("project.refresh", args);
    assert.equal(res.ok, false, JSON.stringify(res));
    assert.equal(res.error.code, code);
  };
  await h.ok("job.create", { id: "plain", title: "Plain" });
  await refusal({ job: "plain" }, "invalid");
  await refusal({ job: "nope" }, "not_found");
});

test("behaviour:JOB-28", OPTS, async (t) => {
  const { h } = await open(t);
  await h.ok("job.create", { id: "a", title: "A", project: "build" });
  await h.ok("job.create", { id: "b", title: "B" });
  const listed = await h.ok("job.list", { project: "build" });
  assert.deepEqual(
    listed.items.map((/** @type {any} */ j) => j.id),
    ["a"],
  );
});

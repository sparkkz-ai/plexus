// RG-6: the run commands and the R7 start-up hook (api `commands/runs.md`,
// behaviour `runs-sessions.md`, data `documents.md` section 6).

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { EVENT_TYPES } from "../../../src/core/events/index.js";
import { abandonedRuns } from "../../../src/core/runs/index.js";
import {
  cardText,
  DONE_EXTRA,
  OPTS,
  openJobsHarness,
} from "../jobs/harness.js";

const WORKER = "01JQ8M2Z7VK3R9TX5B2N4H6CDE";
const OTHER = "01JQ8M2Z7VK3R9TX5B2N4H6CDF";
const THIRD = "01JQ8M2Z7VK3R9TX5B2N4H6CDG";

const BRIEF = "# Brief\n\n## Goal\n\nUpdate the lockfile.\n";

/**
 * A report body with the six headings.
 * @param {string} result
 * @param {string} [extra]
 */
function reportBody(result, extra = "") {
  return [
    "## Result",
    "",
    `${result}: the lockfile is updated.${extra}`,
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
  ].join("\n");
}

/**
 * @param {string} result
 * @param {string} [job]
 * @param {string} [run]
 * @param {string} [extra]
 */
function reportInput(result, job = "node22", run = "1", extra = "") {
  return {
    job,
    run,
    result,
    context: { used: "40%", fresh_recommended: false },
    body: reportBody(result, extra),
  };
}

/** @param {any} res @param {string} code */
function refused(res, code) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, code, JSON.stringify(res));
}

/**
 * Puts a run into `running`, as a worker session going live would (SE-4).
 * @param {Awaited<ReturnType<typeof openJobsHarness>>} h
 * @param {string} job
 * @param {string} run
 * @param {string} [session]
 */
async function makeRunning(h, job, run, session = WORKER) {
  const rel = `jobs/${job}/runs/${run}/run.json`;
  const current = JSON.parse(/** @type {string} */ (await h.w.read(rel)));
  const next = {
    ...current,
    status: "running",
    session,
    placement: { kind: "folder", path: path.join(h.w.dataDir, "..", "work") },
    started: "2027-03-03T10:02:40+00:00",
  };
  await h.put(rel, `${JSON.stringify(next, null, 2)}\n`);
}

/**
 * @param {Awaited<ReturnType<typeof openJobsHarness>>} h
 * @param {string} rel
 */
async function runJson(h, rel) {
  return JSON.parse(/** @type {string} */ (await h.w.read(rel)));
}

test("plan:RG-6-1", OPTS, async (t) => {
  // run.create allocates ids per series and writes brief.md and run.json.
  const h = await openJobsHarness(t);
  const first = await h.ok("run.create", { job: "node22", brief: BRIEF });
  assert.deepEqual(first, {
    job: "node22",
    run: "1",
    status: "planned",
    tier: "default",
    mode: "standard",
    session: null,
    parent: null,
    created: "2027-03-03T10:02:00+00:00",
    started: null,
    ended: null,
  });
  const second = await h.ok("run.create", {
    job: "node22",
    brief: BRIEF,
    tier: "deep",
  });
  assert.equal(second.run, "2");
  assert.equal(second.tier, "deep");
  const s1 = await h.ok("run.create", {
    job: "node22",
    brief: BRIEF,
    series: "review",
  });
  const s2 = await h.ok("run.create", {
    job: "node22",
    brief: BRIEF,
    series: "review",
  });
  assert.deepEqual([s1.run, s2.run], ["review-1", "review-2"]);
  const third = await h.ok("run.create", { job: "node22", brief: BRIEF });
  assert.equal(third.run, "3");

  assert.equal(await h.w.read("jobs/node22/runs/1/brief.md"), BRIEF);
  const rec = await runJson(h, "jobs/node22/runs/1/run.json");
  assert.deepEqual(Object.keys(rec), [
    "job",
    "run",
    "status",
    "tier",
    "mode",
    "session",
    "parent",
    "placement",
    "created",
    "started",
    "ended",
  ]);
  assert.equal(rec.status, "planned");
  assert.equal(rec.placement, null);
  const raw = /** @type {string} */ (
    await h.w.read("jobs/node22/runs/1/run.json")
  );
  assert.ok(raw.startsWith('{\n  "job": "node22",\n'));
  assert.ok(raw.endsWith("}\n"));

  // An agent session that creates a run is its parent.
  const byAgent = await h.ok(
    "run.create",
    { job: "node22", brief: BRIEF },
    "agent",
  );
  assert.match(byAgent.parent, /^[0-9A-Z]{26}$/);

  const created = h.events().filter((e) => e.type === "run.created");
  assert.equal(created.length, 6);
  assert.deepEqual(created[1].data, { tier: "deep" });
  assert.equal(created[0].job, "node22");

  await h.w.fire();
  assert.equal(await h.w.status(), "");
});

test("behaviour:RUN-MODE-1", OPTS, async (t) => {
  // run.create --mode is stored in run.json and shown by run.show and run.list;
  // a run.json without mode reads as standard.
  const h = await openJobsHarness(t);
  const made = await h.ok("run.create", {
    job: "node22",
    brief: BRIEF,
    mode: "interactive",
  });
  assert.equal(made.mode, "interactive");
  const yolo = await h.ok("run.create", {
    job: "node22",
    brief: BRIEF,
    mode: "yolo",
  });
  assert.equal(yolo.mode, "yolo");
  const plain = await h.ok("run.create", { job: "node22", brief: BRIEF });
  assert.equal(plain.mode, "standard");
  assert.equal(
    (await runJson(h, "jobs/node22/runs/1/run.json")).mode,
    "interactive",
  );
  assert.equal(
    (await h.ok("run.show", { job: "node22", run: "1" })).mode,
    "interactive",
  );
  const listed = await h.ok("run.list", { job: "node22" });
  assert.deepEqual(
    listed.items.map((/** @type {any} */ r) => [r.run, r.mode]),
    [
      ["3", "standard"],
      ["2", "yolo"],
      ["1", "interactive"],
    ],
  );
  const bad = await h.call("run.create", {
    job: "node22",
    brief: BRIEF,
    mode: "fast",
  });
  assert.equal(bad.ok, false);

  // A record written before the field existed has no mode and reads as standard.
  const old = await runJson(h, "jobs/node22/runs/3/run.json");
  delete old.mode;
  await fs.writeFile(
    h.w.abs("jobs/node22/runs/3/run.json"),
    `${JSON.stringify(old, null, 2)}\n`,
  );
  assert.equal(
    (await h.ok("run.show", { job: "node22", run: "3" })).mode,
    "standard",
  );
  assert.equal(
    (await h.ok("run.list", { job: "node22" })).items.find(
      (/** @type {any} */ r) => r.run === "3",
    ).mode,
    "standard",
  );
});

test("plan:RG-6-2", OPTS, async (t) => {
  // run.create refusals: missing job, done or archived job, invalid brief.
  const h = await openJobsHarness(t);
  refused(
    await h.call("run.create", { job: "nope", brief: BRIEF }),
    "not_found",
  );
  await h.put(
    "jobs/closed/job.md",
    cardText({ status: "done", title: "Closed", rank: "a", extra: DONE_EXTRA }),
  );
  refused(
    await h.call("run.create", { job: "closed", brief: BRIEF }),
    "conflict",
  );
  await h.put(
    "archive/2026/old/job.md",
    cardText({ status: "done", title: "Old", rank: "b", extra: DONE_EXTRA }),
  );
  refused(await h.call("run.create", { job: "old", brief: BRIEF }), "conflict");
  const seq = h.lastSeq();
  refused(
    await h.call("run.create", {
      job: "node22",
      brief: "# Brief\n\nNo goal.\n",
    }),
    "invalid",
  );
  assert.equal(h.lastSeq(), seq);
  assert.equal(await h.w.read("jobs/node22/runs/1/run.json"), null);
});

test("plan:RG-6-3", OPTS, async (t) => {
  // The report result maps to the run status (data README 5.4).
  const h = await openJobsHarness(t);
  for (const [i, result] of ["done", "partial", "failed"].entries()) {
    const run = String(i + 1);
    await h.ok("run.create", { job: "node22", brief: BRIEF });
    await makeRunning(h, "node22", run, h.agentSession);
    const seq = h.lastSeq();
    const summary = await h.ok(
      "run.report",
      reportInput(result, "node22", run),
      "agent",
    );
    assert.equal(summary.status, result);
    assert.equal(summary.ended, "2027-03-03T10:02:00+00:00");
    const rec = await runJson(h, `jobs/node22/runs/${run}/run.json`);
    assert.equal(rec.status, result);
    assert.equal(rec.session, h.agentSession);
    assert.equal(rec.ended, "2027-03-03T10:02:00+00:00");
    const report = /** @type {string} */ (
      await h.w.read(`jobs/node22/runs/${run}/report.md`)
    );
    assert.match(report, new RegExp(`^---\\nresult: ${result}\\n`));
    assert.match(
      report,
      /\ncontext: \{ ?used: 40%, fresh_recommended: false ?\}\n/,
    );
    const events = h.events(seq);
    assert.deepEqual(
      events.map((e) => [e.type, e.job, e.data]),
      [["run.status", "node22", { from: "running", to: result }]],
    );
  }
  await h.w.fire();
  assert.equal(await h.w.status(), "");
});

test("plan:RG-6-4", OPTS, async (t) => {
  // run.report refusals: not running, missing headings, Result mismatch.
  const h = await openJobsHarness(t);
  refused(await h.call("run.report", reportInput("done")), "not_found");
  await h.ok("run.create", { job: "node22", brief: BRIEF });
  refused(await h.call("run.report", reportInput("done")), "conflict");
  await makeRunning(h, "node22", "1");
  const input = reportInput("done");
  refused(
    await h.call("run.report", {
      ...input,
      body: input.body.replace("## Evidence", "## Proof"),
    }),
    "invalid",
  );
  refused(
    await h.call("run.report", { ...input, result: "partial" }),
    "invalid",
  );
  const rec = await runJson(h, "jobs/node22/runs/1/run.json");
  assert.equal(rec.status, "running");
  assert.equal(await h.w.read("jobs/node22/runs/1/report.md"), null);
});

test("behaviour:RS-21", OPTS, async (t) => {
  // A done run refuses a different report; the same report changes nothing.
  const h = await openJobsHarness(t);
  await h.ok("run.create", { job: "node22", brief: BRIEF });
  await makeRunning(h, "node22", "1");
  const first = await h.ok("run.report", reportInput("done"));
  const text = await h.w.read("jobs/node22/runs/1/report.md");
  const rev = h.rev();
  const again = await h.ok("run.report", reportInput("done"));
  assert.deepEqual(again, first);
  assert.equal(h.rev(), rev);
  refused(
    await h.call("run.report", reportInput("done", "node22", "1", " More.")),
    "conflict",
  );
  assert.equal(await h.w.read("jobs/node22/runs/1/report.md"), text);
  assert.equal(h.rev(), rev);
});

test("plan:RG-6-5", OPTS, async (t) => {
  // run.abandon from planned or running; repeat is a no-op; terminal refuses.
  const h = await openJobsHarness(t);
  refused(
    await h.call("run.abandon", { job: "node22", run: "1", reason: "x" }),
    "not_found",
  );
  await h.ok("run.create", { job: "node22", brief: BRIEF });
  await h.ok("run.create", { job: "node22", brief: BRIEF });
  await h.ok("run.create", { job: "node22", brief: BRIEF });
  await makeRunning(h, "node22", "2");
  await makeRunning(h, "node22", "3");
  await h.ok("run.report", reportInput("done", "node22", "3"));

  let seq = h.lastSeq();
  const a = await h.ok("run.abandon", {
    job: "node22",
    run: "1",
    reason: "Superseded",
  });
  assert.equal(a.status, "abandoned");
  assert.equal(a.ended, "2027-03-03T10:02:00+00:00");
  assert.deepEqual(
    h.events(seq).map((e) => [e.type, e.data]),
    [["run.status", { from: "planned", to: "abandoned" }]],
  );
  const b = await h.ok("run.abandon", {
    job: "node22",
    run: "2",
    reason: "Stuck",
  });
  assert.equal(b.status, "abandoned");
  assert.equal(b.session, WORKER);

  seq = h.lastSeq();
  const rev = h.rev();
  assert.deepEqual(
    await h.ok("run.abandon", { job: "node22", run: "1", reason: "Again" }),
    a,
  );
  assert.equal(h.rev(), rev);
  assert.equal(h.lastSeq(), seq);
  refused(
    await h.call("run.abandon", { job: "node22", run: "3", reason: "x" }),
    "conflict",
  );
  const rec = await runJson(h, "jobs/node22/runs/1/run.json");
  assert.equal(rec.status, "abandoned");
  assert.equal(rec.placement, null);
});

test("plan:RG-6-6", OPTS, async (t) => {
  // run.list: newest first, filters, pages; not_found for a missing job.
  const h = await openJobsHarness(t);
  await h.ok("job.create", { id: "other", title: "Other" });
  await h.ok("run.create", { job: "node22", brief: BRIEF });
  h.w.clock.advance(60000);
  await h.ok("run.create", { job: "other", brief: BRIEF });
  h.w.clock.advance(60000);
  await h.ok("run.create", { job: "node22", brief: BRIEF });
  await h.ok("run.abandon", { job: "node22", run: "1", reason: "x" });

  const all = await h.ok("run.list", {}, "reviewer");
  assert.deepEqual(
    all.items.map((/** @type {any} */ r) => `${r.job}/${r.run}`),
    ["node22/2", "other/1", "node22/1"],
  );
  assert.equal(all.next_cursor, null);
  const mine = await h.ok("run.list", { job: "node22" });
  assert.deepEqual(
    mine.items.map((/** @type {any} */ r) => r.run),
    ["2", "1"],
  );
  const abandoned = await h.ok("run.list", { status: ["abandoned"] });
  assert.deepEqual(
    abandoned.items.map((/** @type {any} */ r) => `${r.job}/${r.run}`),
    ["node22/1"],
  );
  const p1 = await h.ok("run.list", { limit: 2 });
  assert.equal(p1.items.length, 2);
  assert.ok(p1.next_cursor);
  const p2 = await h.ok("run.list", { limit: 2, cursor: p1.next_cursor });
  assert.deepEqual(
    p2.items.map((/** @type {any} */ r) => `${r.job}/${r.run}`),
    ["node22/1"],
  );
  assert.equal(p2.next_cursor, null);
  refused(await h.call("run.list", { job: "nope" }), "not_found");
});

test("plan:RG-6-7", OPTS, async (t) => {
  // run.show: brief, report, work paths and attachment names.
  const h = await openJobsHarness(t);
  refused(await h.call("run.show", { job: "node22", run: "1" }), "not_found");
  await h.ok("run.create", { job: "node22", brief: BRIEF });
  let run = await h.ok("run.show", { job: "node22", run: "1" }, "reviewer");
  assert.equal(run.brief, BRIEF);
  assert.equal(run.report, null);
  assert.deepEqual(run.work, []);
  assert.deepEqual(run.attachments, []);
  assert.equal(run.status, "planned");

  await h.put("jobs/node22/runs/1/work/plan.md", "Plan\n");
  await h.put("jobs/node22/runs/1/work/proposals/x/notes.md", "N\n");
  await h.put("jobs/node22/runs/1/attachments/log.txt", "L\n");
  await makeRunning(h, "node22", "1");
  const input = reportInput("partial");
  await h.ok("run.report", input);
  run = await h.ok("run.show", { job: "node22", run: "1" });
  assert.deepEqual(run.work, ["plan.md", "proposals/x/notes.md"]);
  assert.deepEqual(run.attachments, ["log.txt"]);
  assert.equal(run.report.result, "partial");
  assert.deepEqual(run.report.context, input.context);
  assert.match(run.report.body, /^## Result\n\npartial: /);
  assert.equal(run.status, "partial");
  refused(await h.call("run.show", { job: "node22", run: "9" }), "not_found");
});

test("api:R5", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  /**
   * @param {string} name
   * @param {unknown} input
   * @param {string[]} types
   */
  async function expectTypes(name, input, types) {
    const before = h.rev();
    const seq = h.lastSeq();
    const res = await h.call(name, input, "agent");
    assert.equal(res.ok, true, `${name}: ${JSON.stringify(res)}`);
    assert.equal(res.rev, h.rev(), name);
    assert.equal(h.rev(), before + types.length, name);
    const got = h.events(seq);
    assert.deepEqual(
      got.map((e) => e.type),
      types,
      name,
    );
    for (const e of got) {
      assert.ok(EVENT_TYPES.includes(e.type), e.type);
      assert.match(e.actor, /^session:/);
      assert.equal(e.job, "node22");
    }
  }
  await expectTypes("run.create", { job: "node22", brief: BRIEF }, [
    "run.created",
  ]);
  await expectTypes("run.create", { job: "node22", brief: BRIEF }, [
    "run.created",
  ]);
  await makeRunning(h, "node22", "1", h.agentSession);
  await expectTypes("run.report", reportInput("done"), ["run.status"]);
  await expectTypes(
    "run.abandon",
    { job: "node22", run: "2", reason: "Not needed" },
    ["run.status"],
  );
  const runs = h.w.all(
    "SELECT run FROM events WHERE type LIKE 'run.%' ORDER BY seq",
  );
  assert.deepEqual(
    runs.map((r) => r.run),
    ["1", "2", "1", "2"],
  );
  const rev = h.rev();
  await h.ok("run.list", {});
  await h.ok("run.show", { job: "node22", run: "1" });
  assert.equal(h.rev(), rev);
});

test("plan:RG-6-8", OPTS, async (t) => {
  // R7: running runs whose worker session is ended or absent are abandoned,
  // in one `plexus: startup runs` commit; a live session keeps its run.
  const h = await openJobsHarness(t);
  for (let i = 0; i < 4; i++) {
    await h.ok("run.create", { job: "node22", brief: BRIEF });
  }
  await makeRunning(h, "node22", "1", WORKER);
  await makeRunning(h, "node22", "2", OTHER);
  await makeRunning(h, "node22", "3", THIRD);
  /**
   * @param {string} id
   * @param {string} run
   * @param {string} state
   * @param {string} hash
   */
  const session = (id, run, state, hash) =>
    h.w.state.db
      .prepare(
        `INSERT INTO sessions (id, role, job, run, name, host, runtime, report_to,
           credential, token_sha256, state, created_at, ended_at)
         VALUES (?, 'worker', 'node22', ?, 'w', 'cli', 'claude-code', 'user',
           'agent', ?, ?, 0, ?)`,
      )
      .run(id, run, hash.repeat(64), state, state === "ended" ? 1 : null);
  session(WORKER, "1", "ended", "a");
  session(THIRD, "3", "live", "b");
  await h.w.fire();

  const ctx = {
    dataDir: h.w.dataDir,
    configDir: h.w.configDir,
    clock: h.w.clock,
    state: h.w.state,
    store: h.w.store,
    git: h.w.git,
    writePath: h.w.wp,
    crashed: false,
    settings: h.settings,
    log: () => {},
  };
  const seq = h.lastSeq();
  await abandonedRuns(/** @type {any} */ (ctx));
  const status = async (/** @type {string} */ run) =>
    (await runJson(h, `jobs/node22/runs/${run}/run.json`)).status;
  assert.equal(await status("1"), "abandoned");
  assert.equal(await status("2"), "abandoned");
  assert.equal(await status("3"), "running");
  assert.equal(await status("4"), "planned");
  const rec = await runJson(h, "jobs/node22/runs/1/run.json");
  assert.equal(rec.ended, "2027-03-03T10:02:00+00:00");
  const events = h.events(seq);
  assert.deepEqual(
    events.map((e) => [e.type, e.actor, e.data]),
    [
      ["run.status", "server", { from: "running", to: "abandoned" }],
      ["run.status", "server", { from: "running", to: "abandoned" }],
    ],
  );
  await h.w.fire();
  assert.equal((await h.w.subjects())[0], "plexus: startup runs");
  assert.equal(await h.w.status(), "");

  // Idempotent: a second pass changes nothing.
  const rev = h.rev();
  const subjects = await h.w.subjects();
  await abandonedRuns(/** @type {any} */ (ctx));
  await h.w.fire();
  assert.equal(h.rev(), rev);
  assert.deepEqual(await h.w.subjects(), subjects);
  await fs.access(h.w.abs("jobs/node22/runs/4/run.json"));
});

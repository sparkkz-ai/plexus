// RG-5b: the remaining job commands, refs, reminders, job types and the
// archive rule.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { EVENT_TYPES } from "../../../src/core/events/index.js";
import { runArchive } from "../../../src/core/jobs/index.js";
import { cardText, DONE_EXTRA, OPTS, openJobsHarness } from "./harness.js";

/** @param {any} res @param {string} code */
function refused(res, code) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, code, JSON.stringify(res));
}

/** @param {import("./harness.js").JobsHarness} h */
async function commitFixtures(h) {
  await h.w.gitOut(h.w.dataDir, ["add", "-A"]);
  await h.w.gitOut(h.w.dataDir, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "-q",
    "-m",
    "fixtures",
  ]);
}

/**
 * A done job closed at `closed`.
 * @param {string} title
 * @param {string} closed
 */
function doneCard(title, closed) {
  return cardText({
    status: "done",
    title,
    rank: "c",
    extra: `outcome: completed\nclosed: ${closed}`,
  });
}

/**
 * Paths a commit changed, a rename as its two paths.
 * @param {import("./harness.js").JobsHarness} h
 * @param {string} rev
 */
async function changedPaths(h, rev) {
  return (
    await h.w.gitOut(h.w.dataDir, [
      "show",
      "--name-only",
      "--no-renames",
      "--format=",
      rev,
    ])
  )
    .split("\n")
    .filter(Boolean)
    .sort();
}

/** Clock is 2027-03-03T10:02Z; 15 days earlier. */
const CLOSED_15 = "2027-02-16T09:00:00+00:00";
const CLOSED_13 = "2027-02-18T09:00:00+00:00";

/** @param {string} text @param {string} name */
function entriesOf(text, name) {
  const m = new RegExp(
    `^## ${name}\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`,
    "m",
  ).exec(text);
  return (m ? m[1] : "").split("\n").filter((l) => l.startsWith("- "));
}

const ULID = (/** @type {number} */ n) =>
  `01JQ9C4RXT2M8B5K7Q3W1Z6Y${String(n).padStart(2, "0")}`;

test("behaviour:JOB-08", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  await h.put("jobs/old1/job.md", doneCard("Old one", CLOSED_15));
  await h.put("jobs/old1/notes/n.md", "A note.\n");
  await h.put("jobs/recent/job.md", doneCard("Recent", CLOSED_13));
  await h.put("jobs/ended/job.md", doneCard("Ended sessions only", CLOSED_15));
  await commitFixtures(h);
  const now = h.w.clock.nowMs();
  h.w.state.db
    .prepare(
      `INSERT INTO sessions (id, role, job, name, host, runtime, report_to, credential,
       token_sha256, state, created_at, started_at, ended_at)
       VALUES (?, 'job_orchestrator', 'ended', 'jo', 'h', 'r', 'user', 'agent', ?, 'ended', ?, ?, ?)`,
    )
    .run(ULID(1), "a".repeat(64), now, now, now);

  const archived = await runArchive(h.deps, h.w.wp);
  assert.deepEqual([...archived].sort(), ["ended", "old1"]);
  await h.w.fire();

  assert.equal(await h.w.read("jobs/old1/job.md"), null);
  assert.ok(await h.w.read("archive/2027/old1/job.md"));
  assert.equal(await h.w.read("archive/2027/old1/notes/n.md"), "A note.\n");
  assert.ok(await h.w.read("archive/2027/ended/job.md"));
  assert.ok(await h.w.read("jobs/recent/job.md"));

  // One commit per archived job, holding the whole move.
  const subjects = await h.w.subjects();
  const log = (await h.w.gitOut(h.w.dataDir, ["log", "--format=%H", "-n", "2"]))
    .split("\n")
    .filter(Boolean);
  const moved = [];
  for (const rev of log) moved.push(await changedPaths(h, rev));
  const old1 = moved.find((c) => c.includes("archive/2027/old1/job.md"));
  assert.ok(old1, JSON.stringify({ subjects, moved }));
  for (const p of [
    "jobs/old1/job.md",
    "jobs/old1/notes/n.md",
    "archive/2027/old1/job.md",
    "archive/2027/old1/notes/n.md",
  ]) {
    assert.ok(old1.includes(p), `${p} in ${JSON.stringify(old1)}`);
  }
  assert.equal(await h.w.status(), "");

  const events = h.events().filter((e) => e.type === "job.archived");
  assert.deepEqual(events.map((e) => [e.job, e.data]).sort(), [
    ["ended", { path: "archive/2027/ended" }],
    ["old1", { path: "archive/2027/old1" }],
  ]);
  for (const e of events) assert.equal(e.actor, "schedule:core:archive");

  // Reads still find the archived job.
  const shown = await h.ok("job.show", { id: "old1" });
  assert.equal(shown.archived, true);
});

test("behaviour:JOB-09", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  for (const id of ["live", "submitted", "proposed"]) {
    await h.put(`jobs/${id}/job.md`, doneCard(id, CLOSED_15));
  }
  await commitFixtures(h);
  const now = h.w.clock.nowMs();
  const db = h.w.state.db;
  db.prepare(
    `INSERT INTO sessions (id, role, job, name, host, runtime, report_to, credential,
     token_sha256, state, created_at, started_at)
     VALUES (?, 'job_orchestrator', 'live', 'jo', 'h', 'r', 'user', 'agent', ?, 'live', ?, ?)`,
  ).run(ULID(2), "b".repeat(64), now, now);
  db.prepare(
    `INSERT INTO actions (id, job, integration, action, target, content, summary, state,
     policy, awaiting, content_sha256, drafted_by, created_at, updated_at, submitted_at, snapshot_path)
     VALUES (?, 'submitted', 'github', 'pr.create', '{}', '{}', 'Open', 'submitted',
     'ask', 'user', ?, 'user', ?, ?, ?, 'actions/2027-03/x.md')`,
  ).run(ULID(3), "0".repeat(64), now, now, now);
  db.prepare(
    `INSERT INTO proposals (id, job, name, path, session, reason, tier, files, state, created_at)
     VALUES (?, 'proposed', 'p1', 'jobs/proposed/notes/proposals/p1', ?, 'Why', 'custom',
     '[{"path":"custom/x.md","sha256":"${"c".repeat(64)}","base_sha256":null}]', 'proposed', ?)`,
  ).run(ULID(4), ULID(2), now);

  const archived = await runArchive(h.deps, h.w.wp);
  assert.deepEqual(archived, []);
  await h.w.fire();
  for (const id of ["live", "submitted", "proposed"]) {
    assert.ok(await h.w.read(`jobs/${id}/job.md`), id);
    assert.equal(await h.w.read(`archive/2027/${id}/job.md`), null, id);
  }
  assert.equal(h.events().filter((e) => e.type === "job.archived").length, 0);
});

test("behaviour:JOB-10", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  await h.put(
    "archive/2026/old/job.md",
    cardText({ status: "done", title: "Old", rank: "c", extra: DONE_EXTRA }),
  );
  await h.put("archive/2026/old/notes/n.md", "Kept.\n");
  await commitFixtures(h);
  const before = await h.w.read("archive/2026/old/job.md");
  const rev = h.rev();
  const res = await h.call("job.setSection", {
    id: "old",
    section: "Where I am",
    text: "Again",
  });
  refused(res, "conflict");
  assert.equal(res.error.message, "job is archived; move it out of done first");
  assert.equal(h.rev(), rev);
  assert.equal(await h.w.read("archive/2026/old/job.md"), before);

  const moved = await h.ok("job.move", { id: "old", status: "todo" });
  assert.equal(moved.status, "todo");
  assert.equal(moved.archived, false);
  assert.equal(await h.w.read("archive/2026/old/job.md"), null);
  assert.equal(await h.w.read("jobs/old/notes/n.md"), "Kept.\n");
  const front = await h.front("old");
  assert.equal(front.status, "todo");
  assert.equal("closed" in front, false);
  const types = h.events().map((e) => [e.type, e.job, e.data]);
  assert.deepEqual(
    types.find((x) => x[0] === "job.restored"),
    ["job.restored", "old", { path: "archive/2026/old" }],
  );
  await h.w.fire();
  assert.equal(await h.w.status(), "");
  const changed = await changedPaths(h, "HEAD");
  assert.ok(changed.includes("archive/2026/old/job.md"), String(changed));
  assert.ok(changed.includes("jobs/old/job.md"), String(changed));
});

test("behaviour:JOB-11", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  const first = await h.ok("job.show", { id: "node22" });
  const res = await h.ok("job.setSection", {
    id: "node22",
    section: "Where I am",
    text: "Runner image ready.",
    expect_rev: first.rev,
  });
  assert.equal(res.id, "node22");
  assert.equal(res.section, "Where I am");
  assert.notEqual(res.rev, first.rev);
  const text = await h.w.read("jobs/node22/job.md");
  const rev = h.rev();
  const stale = await h.call("job.setSection", {
    id: "node22",
    section: "Where I am",
    text: "Old view.",
    expect_rev: first.rev,
  });
  refused(stale, "conflict");
  assert.equal(stale.error.details.current_rev, res.rev);
  assert.equal(await h.w.read("jobs/node22/job.md"), text);
  assert.equal(h.rev(), rev);
});

test("behaviour:JOB-12", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  const entries = Array.from(
    { length: 20 },
    (_, i) => `- 2027-01-${String(i + 1).padStart(2, "0")} decision ${i + 1}`,
  );
  await h.put(
    "jobs/dz/job.md",
    cardText({ status: "active", title: "DZ", rank: "c" }).replace(
      "## Decisions\n",
      `## Decisions\n\n${entries.join("\n")}\n`,
    ),
  );
  await commitFixtures(h);
  const event = await h.ok("job.decide", { id: "dz", text: "Pin the image." });
  assert.equal(event.type, "job.decision");
  assert.equal(event.job, "dz");
  assert.deepEqual(event.data, { text: "Pin the image." });
  assert.equal(event.rev, h.rev());

  const card = /** @type {string} */ (await h.w.read("jobs/dz/job.md"));
  const kept = entriesOf(card, "Decisions");
  assert.equal(kept.length, 20);
  assert.equal(kept[0], "- 2027-01-02 decision 2");
  assert.equal(kept.at(-1), "- 2027-03-03 Pin the image.");
  const history = /** @type {string} */ (await h.w.read("jobs/dz/history.md"));
  assert.match(history, /^# History: dz\n/);
  assert.deepEqual(entriesOf(history, "Decisions"), [
    "- 2027-01-01 decision 1",
  ]);

  await h.w.fire();
  assert.equal(await h.w.status(), "");
  const changed = await h.w.changed(h.w.dataDir, "HEAD");
  assert.ok(changed.includes("jobs/dz/job.md"), String(changed));
  assert.ok(changed.includes("jobs/dz/history.md"), String(changed));
});

test("behaviour:JOB-13", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  const entries = Array.from(
    { length: 10 },
    (_, i) =>
      `- 2027-02-${String(i + 1).padStart(2, "0")} 10:00 note: n${i + 1}`,
  );
  await h.put(
    "jobs/lz/job.md",
    cardText({ status: "active", title: "LZ", rank: "c" }).replace(
      /## Log\n$/,
      `## Log\n\n${entries.join("\n")}\n`,
    ),
  );
  await commitFixtures(h);
  await h.ok("job.log", { id: "lz", text: "Opened PR 413" });
  await h.w.fire();
  const card = /** @type {string} */ (await h.w.read("jobs/lz/job.md"));
  const kept = entriesOf(card, "Log");
  assert.equal(kept.length, 10);
  assert.equal(kept[0], "- 2027-02-02 10:00 note: n2");
  assert.equal(kept.at(-1), "- 2027-03-03 10:02 note: Opened PR 413");
  const history = /** @type {string} */ (await h.w.read("jobs/lz/history.md"));
  assert.equal(entriesOf(history, "Log").at(-1), "- 2027-02-01 10:00 note: n1");
  assert.equal(await h.w.status(), "");
});

test(
  "behaviour:JOB-13 a decision right after a log entry keeps both in history.md",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    const log = Array.from(
      { length: 10 },
      (_, i) =>
        `- 2027-02-${String(i + 1).padStart(2, "0")} 10:00 note: n${i + 1}`,
    );
    const decisions = Array.from(
      { length: 20 },
      (_, i) => `- 2027-01-${String(i + 1).padStart(2, "0")} decision ${i + 1}`,
    );
    await h.put(
      "jobs/hz/job.md",
      cardText({ status: "active", title: "HZ", rank: "c" })
        .replace("## Decisions\n", `## Decisions\n\n${decisions.join("\n")}\n`)
        .replace(/## Log\n$/, `## Log\n\n${log.join("\n")}\n`),
    );
    await commitFixtures(h);
    // The log entry's render is still queued when the decision is written.
    await h.ok("job.log", { id: "hz", text: "Opened PR 413" });
    await h.ok("job.decide", { id: "hz", text: "Pin the image." });
    await h.w.fire();
    const history = /** @type {string} */ (
      await h.w.read("jobs/hz/history.md")
    );
    assert.equal(entriesOf(history, "Decisions")[0], "- 2027-01-01 decision 1");
    assert.ok(
      entriesOf(history, "Log").includes("- 2027-02-01 10:00 note: n1"),
      history,
    );
    assert.equal(await h.w.status(), "");
  },
);

test("behaviour:JOB-14", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  const before = await h.w.read("jobs/node22/job.md");
  const rev = h.rev();
  refused(
    await h.call("job.decide", {
      id: "node22",
      text: "2027-03-02 use Node 22",
    }),
    "invalid",
  );
  assert.equal(h.rev(), rev);
  assert.equal(await h.w.read("jobs/node22/job.md"), before);
});

test("behaviour:JOB-15", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  const before = await h.w.read("jobs/node22/job.md");
  const rev = h.rev();
  for (const section of ["Log", "Sessions", "Decisions", "No such section"]) {
    refused(
      await h.call("job.setSection", { id: "node22", section, text: "x" }),
      "invalid",
    );
  }
  assert.equal(h.rev(), rev);
  assert.equal(await h.w.read("jobs/node22/job.md"), before);
});

test("behaviour:JOB-16", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  const before = await h.w.read("jobs/node22/job.md");
  const rev = h.rev();
  const ref = (/** @type {string} */ id) => ({
    system: "github",
    kind: "pr",
    id,
    role: "primary",
  });
  refused(
    await h.call("job.setFields", {
      id: "node22",
      refs: [ref("example-org/app#1"), ref("example-org/app#2")],
    }),
    "invalid",
  );
  assert.equal(h.rev(), rev);
  assert.equal(await h.w.read("jobs/node22/job.md"), before);
});

/** A fake integration plugin table, in the supervisor's shape. */
function fakePlugins() {
  /** @type {{ id: string, method: string, params: any }[]} */
  const calls = [];
  /** @type {Record<string, any>} */
  const plugins = {
    "integration-github": {
      interface: "integration",
      state: "ready",
      fail: false,
    },
    "integration-jira": {
      interface: "integration",
      state: "ready",
      fail: true,
    },
    "host-claude": { interface: "host", state: "ready", fail: false },
  };
  return {
    calls,
    plugins,
    ids: () => Object.keys(plugins),
    info: (/** @type {string} */ id) => ({
      id,
      interface: plugins[id].interface,
      state: plugins[id].state,
    }),
    async call(
      /** @type {string} */ id,
      /** @type {string} */ method,
      /** @type {any} */ params,
    ) {
      calls.push({ id, method, params });
      if (plugins[id].fail) return { ok: false, code: "timeout" };
      if (method === "refs.parse") {
        const refs = [
          ...String(params.text).matchAll(
            /github\.com\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)/g,
          ),
        ].map((m) => ({ system: "github", kind: "pr", id: `${m[1]}#${m[2]}` }));
        return { ok: true, refs };
      }
      if (method === "refs.get") {
        return {
          ok: true,
          items: params.refs.map((/** @type {any} */ r) =>
            r.id.endsWith("#404")
              ? { ref: r, ok: false, code: "not_found" }
              : {
                  ref: r,
                  ok: true,
                  title: `Title ${r.id}`,
                  state: "open",
                  url: `https://github.com/${r.id}`,
                  attention: { reason: "review requested" },
                  ...(r.id === "o/a#1"
                    ? {
                        detail: {
                          checks: "passing",
                          head_sha: "3f9c2a1e",
                          mergeable: "clean",
                        },
                      }
                    : {}),
                },
          ),
        };
      }
      return { ok: false, code: "unknown_method" };
    },
  };
}

test("api:R5", OPTS, async (t) => {
  const plugins = fakePlugins();
  const h = await openJobsHarness(t, { plugins });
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
    assert.ok(h.rev() > before, name);
    const got = h.events(seq).map((e) => e.type);
    assert.deepEqual(got, types, name);
    for (const type of got) assert.ok(EVENT_TYPES.includes(type), type);
    for (const e of h.events(seq)) assert.match(e.actor, /^session:/);
    return res.result;
  }
  await expectTypes("job.setFields", { id: "node22", title: "Node 22" }, [
    "job.updated",
  ]);
  await expectTypes(
    "job.setSection",
    { id: "node22", section: "Next steps", text: "Ship it." },
    ["job.section"],
  );
  const logged = await expectTypes(
    "job.log",
    { id: "node22", text: "Opened PR 413" },
    ["job.log"],
  );
  assert.equal(logged.rev, h.rev());
  await expectTypes("job.decide", { id: "node22", text: "Use digests." }, [
    "job.decision",
  ]);
  await expectTypes(
    "job.setCharter",
    { id: "node22", text: "## Instructions\n\nKeep going." },
    ["job.charter"],
  );
  const reminder = await expectTypes(
    "reminder.add",
    { at: "2027-03-10T09:00:00Z", text: "Check", job: "node22" },
    ["reminder.state"],
  );
  await expectTypes("reminder.done", { id: reminder.id }, ["reminder.state"]);
  await expectTypes(
    "job.move",
    { id: "node22", status: "done", outcome: "completed" },
    ["job.status"],
  );

  // Read commands append nothing and leave the rev alone.
  const rev = h.rev();
  for (const [name, input] of /** @type {const} */ ([
    ["ref.parse", { text: "https://github.com/o/a/pull/1" }],
    [
      "ref.get",
      {
        refs: [{ system: "github", kind: "pr", id: "o/a#1", role: "related" }],
      },
    ],
    ["reminder.list", {}],
    ["jobType.list", {}],
  ])) {
    const res = await h.call(name, input, "reviewer");
    assert.equal(res.ok, true, `${name}: ${JSON.stringify(res)}`);
    assert.equal(res.rev, rev);
  }
  assert.equal(h.rev(), rev);
});

test(
  "plan:RG-5b-1 job.setFields changes title, labels, refs and fields",
  OPTS,
  async (t) => {
    const types = {
      bug: {
        name: "bug",
        fields: {
          type: "object",
          properties: {
            severity: { enum: ["low", "high"] },
            area: { type: "string" },
          },
          additionalProperties: false,
        },
      },
    };
    const h = await openJobsHarness(t, {
      jobTypes: (/** @type {string} */ n) =>
        n === "task" ? { name: "task" } : /** @type {any} */ (types)[n],
    });
    await h.ok("job.create", {
      id: "b1",
      title: "Bug",
      type: "bug",
      labels: ["a", "b"],
      fields: { severity: "low", area: "ci" },
    });
    refused(
      await h.call("job.setFields", {
        id: "b1",
        labels: ["x"],
        add_labels: ["y"],
      }),
      "usage",
    );
    refused(
      await h.call("job.setFields", { id: "b1", fields: { severity: "huge" } }),
      "invalid",
    );
    refused(
      await h.call("job.setFields", { id: "nope", title: "x" }),
      "not_found",
    );
    const seq = h.lastSeq();
    const res = await h.ok("job.setFields", {
      id: "b1",
      title: "Bug two",
      add_labels: ["c"],
      remove_labels: ["a"],
      add_refs: [
        { system: "github", kind: "pr", id: "o/a#1", role: "primary" },
        { system: "github", kind: "issue", id: "o/a#2", role: "related" },
      ],
      fields: { severity: "high", area: null },
    });
    assert.equal(res.title, "Bug two");
    assert.deepEqual(res.labels, ["b", "c"]);
    assert.equal(res.refs.length, 2);
    const front = await h.front("b1");
    assert.deepEqual(front.fields, { severity: "high" });
    assert.deepEqual(
      h.events(seq).map((e) => [e.type, e.data]),
      [["job.updated", { fields: ["title", "labels", "refs", "fields"] }]],
    );
    const again = await h.ok("job.setFields", {
      id: "b1",
      remove_refs: ["github:issue:o/a#2"],
    });
    assert.deepEqual(
      again.refs.map((/** @type {any} */ r) => r.id),
      ["o/a#1"],
    );
    // A change to nothing records nothing.
    const quiet = h.lastSeq();
    await h.ok("job.setFields", { id: "b1", title: "Bug two" });
    assert.equal(h.lastSeq(), quiet);
  },
);

test(
  "plan:BD3-type job.setFields and job.move change the type and keep content",
  OPTS,
  async (t) => {
    const types = {
      task: { name: "task" },
      alert: {
        name: "alert",
        sections: [{ name: "Investigation", mode: "append" }],
      },
      review: {
        name: "review",
        sections: [{ name: "Report", mode: "replace" }],
      },
    };
    const h = await openJobsHarness(t, {
      jobTypes: (/** @type {string} */ n) => /** @type {any} */ (types)[n],
    });
    await h.ok("job.create", { id: "a1", title: "Alert", type: "alert" });
    await h.ok("job.setSection", {
      id: "a1",
      section: "Investigation",
      text: "looked at logs",
      mode: "append",
    });
    refused(
      await h.call("job.setFields", { id: "a1", type: "nope" }),
      "invalid",
    );
    refused(await h.call("job.move", { id: "a1", type: "nope" }), "invalid");
    const rev = (await h.ok("job.show", { id: "a1" })).rev;
    const seq = h.lastSeq();
    await h.ok("job.setFields", { id: "a1", type: "review", expect_rev: rev });
    assert.equal((await h.front("a1")).type, "review");
    const text = await h.w.read("jobs/a1/job.md");
    assert.match(
      text,
      /## Investigation\n\n- \d{4}-\d{2}-\d{2} looked at logs/,
    );
    assert.match(text, /## Report\n/);
    assert.deepEqual(
      h.events(seq).map((e) => [e.type, e.data]),
      [
        ["job.updated", { fields: ["type"] }],
        ["job.log", { text: "type: alert -> review" }],
      ],
    );
    // The stale rev is refused and nothing changes.
    const before = await h.w.read("jobs/a1/job.md");
    refused(
      await h.call("job.setFields", {
        id: "a1",
        type: "task",
        expect_rev: rev,
      }),
      "conflict",
    );
    refused(
      await h.call("job.move", { id: "a1", type: "task", expect_rev: rev }),
      "conflict",
    );
    assert.equal(await h.w.read("jobs/a1/job.md"), before);
    // One atomic move: status and type together; the orphan section stays.
    const moved = await h.ok("job.move", {
      id: "a1",
      status: "active",
      type: "task",
    });
    assert.equal(moved.status, "active");
    assert.equal(moved.type, "task");
    const after = await h.w.read("jobs/a1/job.md");
    assert.match(after, /## Investigation/);
    assert.match(after, /## Report/);
    // The same type is no change.
    const quiet = h.lastSeq();
    await h.ok("job.setFields", { id: "a1", type: "task" });
    assert.equal(h.lastSeq(), quiet);
  },
);

test(
  "plan:RG-5b-2 job.setSection replaces, appends and checks text",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    await h.ok("job.setSection", {
      id: "node22",
      section: "Next steps",
      text: "- one",
    });
    await h.ok("job.setSection", {
      id: "node22",
      section: "Next steps",
      text: "- two",
      mode: "append",
    });
    const shown = await h.ok("job.show", { id: "node22" });
    assert.equal(shown.sections["Next steps"], "- one\n\n- two");
    refused(
      await h.call("job.setSection", {
        id: "node22",
        section: "Summary",
        text: "a\n## Sneaky\nb",
      }),
      "invalid",
    );
    refused(
      await h.call("job.setSection", {
        id: "node22",
        section: "Card",
        text: "a\nb",
      }),
      "invalid",
    );
    refused(
      await h.call("job.setSection", {
        id: "nope",
        section: "Card",
        text: "a",
      }),
      "not_found",
    );
    assert.deepEqual(
      h
        .events()
        .filter((e) => e.type === "job.section")
        .map((e) => e.data),
      [{ section: "Next steps" }, { section: "Next steps" }],
    );
  },
);

test(
  "plan:RG-5b-3 job.log refuses long or multi-line text and returns the event",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    const before = await h.w.read("jobs/node22/job.md");
    const seq = h.lastSeq();
    refused(
      await h.call("job.log", { id: "node22", text: "x".repeat(301) }),
      "invalid",
    );
    refused(await h.call("job.log", { id: "node22", text: "a\nb" }), "invalid");
    refused(await h.call("job.log", { id: "nope", text: "a" }), "not_found");
    assert.equal(h.lastSeq(), seq);
    assert.equal(await h.w.read("jobs/node22/job.md"), before);
    const event = await h.ok("job.log", {
      id: "node22",
      text: "x".repeat(300),
    });
    assert.equal(event.type, "job.log");
    assert.equal(event.actor, "user");
    assert.equal(event.job, "node22");
    assert.equal(event.run, null);
    assert.equal(event.session, null);
    assert.equal(event.ts, "2027-03-03T10:02:00+00:00");
    assert.equal(event.rev, h.rev());
    assert.match(event.id, /^[0-9A-HJKMNP-TV-Z]{26}$/);
  },
);

test(
  "plan:RG-5b-4 job.setCharter writes the charter with its own rev",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    const first = await h.ok("job.setCharter", {
      id: "node22",
      text: "## Instructions\n\nWatch the CI image.\n\n## Current state\n\nWaiting.",
    });
    assert.equal(first.id, "node22");
    const text = /** @type {string} */ (
      await h.w.read("jobs/node22/charter.md")
    );
    assert.match(text, /^---\ncreated: 2027-03-03T10:02:00\+00:00\n/);
    assert.match(text, /## Instructions\n\nWatch the CI image\.\n/);
    const shown = await h.ok("job.show", { id: "node22" });
    assert.equal(shown.charter, text);
    const second = await h.ok("job.setCharter", {
      id: "node22",
      text: "## Instructions\n\nNew.",
      expect_rev: first.rev,
    });
    assert.notEqual(second.rev, first.rev);
    const stale = await h.call("job.setCharter", {
      id: "node22",
      text: "## Instructions\n\nOld.",
      expect_rev: first.rev,
    });
    refused(stale, "conflict");
    assert.equal(stale.error.details.current_rev, second.rev);
    assert.match(
      /** @type {string} */ (await h.w.read("jobs/node22/charter.md")),
      /^---\ncreated: 2027-03-03T10:02:00\+00:00\n[\s\S]*## Instructions\n\nNew\.\n/,
    );
    refused(
      await h.call("job.setCharter", { id: "nope", text: "x" }),
      "not_found",
    );
    assert.deepEqual(
      h
        .events()
        .filter((e) => e.type === "job.charter")
        .map((e) => e.data),
      [{ rev: first.rev }, { rev: second.rev }],
    );
  },
);

test(
  "plan:RG-5b-5 ref.parse and ref.get call the integrations and the cache",
  OPTS,
  async (t) => {
    const plugins = fakePlugins();
    const h = await openJobsHarness(t, { plugins });
    const parsed = await h.ok("ref.parse", {
      text: "See https://github.com/o/a/pull/412 and https://github.com/o/a/pull/412",
    });
    assert.deepEqual(parsed.refs, [
      { system: "github", kind: "pr", id: "o/a#412", role: "related" },
    ]);
    // Only integrations are asked; the failing one is skipped and logged.
    assert.deepEqual(
      plugins.calls.map((c) => c.id),
      ["integration-github", "integration-jira"],
    );
    assert.ok(h.logged.some((l) => l.message.includes("jira")));

    const r = (/** @type {string} */ system, /** @type {string} */ id) => ({
      system,
      kind: "pr",
      id,
      role: "primary",
    });
    plugins.calls.length = 0;
    const got = await h.ok("ref.get", {
      refs: [r("github", "o/a#1"), r("jira", "J-1"), r("github", "o/a#404")],
    });
    assert.deepEqual(got.items[0], {
      ref: r("github", "o/a#1"),
      title: "Title o/a#1",
      state: "open",
      url: "https://github.com/o/a#1",
      parent: null,
      attention: "review requested",
      detail: { checks: "passing", head_sha: "3f9c2a1e", mergeable: "clean" },
      fetched: "2027-03-03T10:02:00+00:00",
      error: null,
    });
    assert.equal(got.items[1].ref.id, "J-1");
    assert.equal(got.items[1].title, null);
    assert.ok(got.items[1].error);
    assert.equal(got.items[2].error, "not_found");
    // The ref's system names the plugin `integration-<system>`.
    assert.deepEqual(
      plugins.calls.map((c) => [c.id, c.method]),
      [
        ["integration-github", "refs.get"],
        ["integration-jira", "refs.get"],
      ],
    );

    // A second call is served from the cache for the good ref.
    plugins.calls.length = 0;
    h.w.clock.set("2027-03-03T10:05:00.000Z");
    const cached = await h.ok("ref.get", { refs: [r("github", "o/a#1")] });
    assert.equal(plugins.calls.length, 0);
    assert.equal(cached.items[0].fetched, "2027-03-03T10:02:00+00:00");
    assert.deepEqual(cached.items[0].detail, {
      checks: "passing",
      head_sha: "3f9c2a1e",
      mergeable: "clean",
    });
    // refresh bypasses it; a failure keeps the cached values.
    plugins.plugins["integration-github"].fail = true;
    const refreshed = await h.ok("ref.get", {
      refs: [r("github", "o/a#1")],
      refresh: true,
    });
    assert.equal(plugins.calls.length, 1);
    assert.equal(refreshed.items[0].title, "Title o/a#1");
    assert.equal(refreshed.items[0].fetched, "2027-03-03T10:02:00+00:00");
    assert.ok(refreshed.items[0].error);
  },
);

test(
  "plan:RG-5b-6 reminder.add, reminder.list and reminder.done",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    refused(
      await h.call("reminder.add", {
        at: "2027-03-10T09:00:00Z",
        text: "x",
        job: "nope",
      }),
      "not_found",
    );
    const late = await h.ok("reminder.add", {
      at: "2027-03-12T09:00:00+02:00",
      text: "Later",
    });
    const soon = await h.ok("reminder.add", {
      at: "2027-03-10T09:00:00Z",
      text: "Check the runner image",
      job: "node22",
    });
    assert.deepEqual(
      { ...soon, id: undefined },
      {
        id: undefined,
        at: "2027-03-10T09:00:00+00:00",
        text: "Check the runner image",
        job: "node22",
        done_at: null,
      },
    );
    assert.equal(late.at, "2027-03-12T07:00:00+00:00");
    const list = await h.ok("reminder.list", {});
    assert.deepEqual(
      list.items.map((/** @type {any} */ x) => x.text),
      ["Check the runner image", "Later"],
    );
    assert.equal(list.next_cursor, null);
    const byJob = await h.ok("reminder.list", { job: "node22" });
    assert.equal(byJob.items.length, 1);

    const done = await h.ok("reminder.done", {
      id: soon.id.slice(-8).toLowerCase(),
    });
    assert.equal(done.id, soon.id);
    assert.equal(done.done_at, "2027-03-03T10:02:00+00:00");
    const seq = h.lastSeq();
    await h.ok("reminder.done", { id: soon.id });
    assert.equal(h.lastSeq(), seq);
    assert.deepEqual(
      (await h.ok("reminder.list", {})).items.map(
        (/** @type {any} */ x) => x.id,
      ),
      [late.id],
    );
    assert.equal(
      (await h.ok("reminder.list", { include_done: true })).items.length,
      2,
    );
    refused(await h.call("reminder.done", { id: "ZZZZZZZZ" }), "not_found");
    assert.deepEqual(
      h
        .events()
        .filter((e) => e.type === "reminder.state")
        .map((e) => [e.job, e.data.to]),
      [
        [null, "created"],
        ["node22", "created"],
        ["node22", "done"],
      ],
    );
  },
);

test("plan:RG-5b-7 jobType.list lists the job types", OPTS, async (t) => {
  const plain = await openJobsHarness(t);
  assert.deepEqual(await plain.ok("jobType.list", {}), {
    types: [
      {
        name: "task",
        layer: "core",
        fields_schema: {},
        sections: [
          "Card",
          "Summary",
          "Where I am",
          "Next steps",
          "Decisions",
          "Sessions",
          "Log",
        ],
      },
    ],
  });
  const h = await openJobsHarness(t, {
    listJobTypes: () => [
      { name: "task", layer: "core" },
      {
        name: "bug",
        layer: "user",
        fields: { type: "object" },
        sections: [{ name: "Repro", mode: "replace" }],
      },
    ],
  });
  const { types } = await h.ok("jobType.list", {});
  assert.deepEqual(types[1], {
    name: "bug",
    layer: "user",
    fields_schema: { type: "object" },
    sections: [
      "Card",
      "Summary",
      "Where I am",
      "Next steps",
      "Repro",
      "Decisions",
      "Sessions",
      "Log",
    ],
  });
});

test(
  "plan:RG-5b-8 a failed restore puts the archived folder back",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    await h.put(
      "archive/2026/old/job.md",
      cardText({ status: "done", title: "Old", rank: "c", extra: DONE_EXTRA }),
    );
    await commitFixtures(h);
    const before = await h.w.read("archive/2026/old/job.md");
    const set = h.w.store.writeSet();
    await set.move(h.w.abs("archive/2026/old"), h.w.abs("jobs/old"));
    assert.ok(await h.w.read("jobs/old/job.md"));
    assert.ok(set.paths.includes(h.w.abs("archive/2026/old/job.md")));
    assert.ok(set.paths.includes(h.w.abs("jobs/old/job.md")));
    await set.restore();
    assert.equal(await h.w.read("archive/2026/old/job.md"), before);
    await assert.rejects(fs.stat(h.w.abs("jobs/old")), { code: "ENOENT" });
  },
);

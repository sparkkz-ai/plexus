// FU-20: a keep test and a delete test for each retention exclusion rule
// (intake, sessions named by a lease, worktrees, ref_cache), and pruning of
// the OS cache folder's `plexus/scratch/` (data `state.md` section 6).

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { PLEXUS_YAML_DEFAULTS } from "../../../src/core/config/index.js";
import { runRetention, storageJobs } from "../../../src/core/storage/index.js";
import { cardText, OPTS, openJobsHarness } from "../jobs/harness.js";

const DAY_MS = 86_400_000;
const LIMITS = PLEXUS_YAML_DEFAULTS.retention;

const ULID = (/** @type {number} */ n) =>
  `01JQ9C4RXT2M8B5K7Q3W1Z6Y${String(n).padStart(2, "0")}`;

/** @typedef {import("../jobs/harness.js").JobsHarness} JobsHarness */

/**
 * @param {JobsHarness} h
 * @param {number} days
 */
const ago = (h, days) => h.w.clock.nowMs() - days * DAY_MS;

/**
 * @param {JobsHarness} h
 * @param {string} sql
 */
const ids = (h, sql) => h.w.all(sql).map((r) => String(r.id));

/**
 * @param {JobsHarness} h
 * @param {{ id: string, status?: string, inSet?: 0 | 1, days: number }} o
 */
function insertIntake(h, o) {
  const at = ago(h, o.days);
  const status = o.status ?? "new";
  h.w.state.db
    .prepare(
      `INSERT INTO intake_items (id, key, source, kind, title, status, job, in_set,
         first_seen_at, last_seen_at, changed_at, status_at)
       VALUES (?, ?, 'src', 'mention', 't', ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      o.id,
      `src|${o.id}`,
      status,
      status === "accepted" ? "node22" : null,
      o.inSet ?? 1,
      at,
      at,
      at,
      at,
    );
  h.w.state.db
    .prepare(
      "INSERT INTO intake_events (item_id, at, type, actor) VALUES (?, ?, 'seen', 'server')",
    )
    .run(o.id, at);
}

/**
 * @param {JobsHarness} h
 * @param {{ id: string, state?: string, days?: number, job?: string, run?: string }} o
 */
function insertSession(h, o) {
  const state = o.state ?? "ended";
  const ended = state === "ended" ? ago(h, o.days ?? 0) : null;
  h.w.state.db
    .prepare(
      `INSERT INTO sessions (id, role, job, run, name, host, runtime, report_to,
         credential, token_sha256, state, created_at, ended_at)
       VALUES (?, 'worker', ?, ?, ?, 'host-fake', 'runtime-fake', 'user', 'agent', ?, ?, ?, ?)`,
    )
    .run(
      o.id,
      o.job ?? "node22",
      o.run ?? "1",
      `s-${o.id}`,
      o.id.slice(-2).padStart(64, "0"),
      state,
      ago(h, 200),
      ended,
    );
}

/**
 * @param {JobsHarness} h
 * @param {string} name
 * @param {number | null} removedDays
 */
function insertWorktree(h, name, removedDays) {
  h.w.state.db
    .prepare(
      `INSERT INTO worktrees (path, repo, branch, root, created_by_job, created_at, removed_at)
       VALUES (?, '/repo', ?, '/wt', 'node22', ?, ?)`,
    )
    .run(
      `/wt/${name}`,
      name,
      ago(h, 200),
      removedDays === null ? null : ago(h, removedDays),
    );
}

/**
 * @param {JobsHarness} h
 * @param {string} id
 * @param {number} days
 */
function insertRef(h, id, days) {
  h.w.state.db
    .prepare(
      `INSERT INTO ref_cache (key, system, kind, ref_id, fetched_at)
       VALUES (?, 'github', 'pr', ?, ?)`,
    )
    .run(`github:pr:${id}`, id, ago(h, days));
}

/**
 * A job whose `refs` name `o/a#1`.
 * @param {JobsHarness} h
 */
async function jobWithRef(h) {
  await h.put(
    "jobs/node22/job.md",
    cardText({ status: "active", title: "Refs", rank: "c" }).replace(
      "refs: []",
      "refs:\n  - {system: github, kind: pr, id: 'o/a#1', role: related}",
    ),
  );
}

/**
 * The scratch root `<cache>/plexus` of a harness, beside its data folder.
 * @param {JobsHarness} h
 */
const cacheOf = (h) => path.join(path.dirname(h.w.dataDir), "cache", "plexus");

/**
 * Writes `<cache>/plexus/<rel>` and sets its modification time `days` ago.
 * @param {JobsHarness} h
 * @param {string} rel
 * @param {number} days
 */
async function putCache(h, rel, days) {
  const abs = path.join(cacheOf(h), rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, "x");
  const secs = ago(h, days) / 1000;
  await fs.utimes(abs, secs, secs);
}

/**
 * @param {JobsHarness} h
 * @param {string} rel
 */
const inCache = (h, rel) =>
  fs.stat(path.join(cacheOf(h), rel)).then(
    () => true,
    () => false,
  );

/**
 * @param {JobsHarness} h
 * @param {{ id: string, box: string, kind: string, days: number, replyTo?: string }} o
 */
function insertMessage(h, o) {
  return Number(
    h.w.state.db
      .prepare(
        `INSERT INTO messages (id, mailbox, kind, from_actor, body, reply_to, created_at)
         VALUES (?, ?, ?, 'user', 'x', ?, ?)`,
      )
      .run(o.id, o.box, o.kind, o.replyTo ?? null, ago(h, o.days))
      .lastInsertRowid,
  );
}

test(
  "behaviour:MB-20 retention keeps an old acknowledged answer while the question it closes is unacknowledged, and deletes it after",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    const box = "session:01JQ9C4RXT2M8B5K7Q3W1Z6Y99";
    const q = insertMessage(h, {
      id: ULID(1),
      box: "user",
      kind: "question",
      days: 200,
    });
    const a = insertMessage(h, {
      id: ULID(2),
      box,
      kind: "answer",
      days: 200,
      replyTo: ULID(1),
    });
    const ack = h.w.state.db.prepare(
      "INSERT INTO acks (mailbox, acked_seq) VALUES (?, ?) ON CONFLICT (mailbox) DO UPDATE SET acked_seq = excluded.acked_seq",
    );
    ack.run(box, a);

    await runRetention(h.deps, h.w.wp, LIMITS);
    assert.deepEqual(ids(h, "SELECT id FROM messages ORDER BY id"), [
      ULID(1),
      ULID(2),
    ]);

    ack.run("user", q);
    await runRetention(h.deps, h.w.wp, LIMITS);
    assert.deepEqual(ids(h, "SELECT id FROM messages ORDER BY id"), []);
  },
);

test(
  "plan:FU-20-1 retention keeps intake items that are new and in the set, or changed within the limit",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    insertIntake(h, { id: ULID(1), days: 200 });
    insertIntake(h, { id: ULID(2), status: "dismissed", days: 89 });
    insertIntake(h, { id: ULID(3), inSet: 0, days: 89 });

    const deleted = await runRetention(h.deps, h.w.wp, LIMITS);

    assert.deepEqual(ids(h, "SELECT id FROM intake_items ORDER BY id"), [
      ULID(1),
      ULID(2),
      ULID(3),
    ]);
    assert.equal(h.w.all("SELECT seq FROM intake_events").length, 3);
    assert.equal(deleted.intake_items, 0);
  },
);

test(
  "plan:FU-20-2 retention deletes intake items handled or out of the set and unchanged past the limit",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    insertIntake(h, { id: ULID(1), status: "dismissed", days: 91 });
    insertIntake(h, { id: ULID(2), inSet: 0, days: 91 });
    insertIntake(h, { id: ULID(3), status: "accepted", days: 91 });
    insertIntake(h, { id: ULID(4), days: 91 });

    const deleted = await runRetention(h.deps, h.w.wp, LIMITS);

    assert.deepEqual(ids(h, "SELECT id FROM intake_items"), [ULID(4)]);
    assert.deepEqual(ids(h, "SELECT item_id AS id FROM intake_events"), [
      ULID(4),
    ]);
    assert.equal(deleted.intake_items, 3);
  },
);

test(
  "plan:FU-20-3 retention keeps an ended session named by a lease, and one ended within the limit",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    insertSession(h, { id: ULID(1), days: 200 });
    insertSession(h, { id: ULID(2), days: 89 });
    insertSession(h, { id: ULID(3), state: "live" });
    h.w.state.db
      .prepare(
        "INSERT INTO role_leases (role, session, acquired_at) VALUES ('orchestrator', ?, ?)",
      )
      .run(ULID(1), ago(h, 300));

    const deleted = await runRetention(h.deps, h.w.wp, LIMITS);

    assert.deepEqual(
      ids(
        h,
        `SELECT id FROM sessions WHERE id LIKE '01JQ9C4RXT2M8B5K7Q3W1Z6Y%' ORDER BY id`,
      ),
      [ULID(1), ULID(2), ULID(3)],
    );
    assert.equal(deleted.sessions, 0);
  },
);

test(
  "plan:FU-20-4 retention deletes a session ended past the limit and named by no lease",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    insertSession(h, { id: ULID(1), days: 91 });
    insertSession(h, { id: ULID(2), days: 91 });
    h.w.state.db
      .prepare(
        "INSERT INTO role_leases (role, session, acquired_at) VALUES ('job_orchestrator:node22', ?, ?)",
      )
      .run(ULID(2), ago(h, 300));

    const deleted = await runRetention(h.deps, h.w.wp, LIMITS);

    assert.deepEqual(
      ids(
        h,
        `SELECT id FROM sessions WHERE id LIKE '01JQ9C4RXT2M8B5K7Q3W1Z6Y%'`,
      ),
      [ULID(2)],
    );
    assert.equal(deleted.sessions, 1);
  },
);

test(
  "plan:FU-20-5 retention keeps a worktree not removed, and one removed within the limit",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    insertWorktree(h, "open", null);
    insertWorktree(h, "recent", 89);

    const deleted = await runRetention(h.deps, h.w.wp, LIMITS);

    assert.deepEqual(
      ids(h, "SELECT branch AS id FROM worktrees ORDER BY branch"),
      ["open", "recent"],
    );
    assert.equal(deleted.worktrees, 0);
  },
);

test(
  "plan:FU-20-6 retention deletes a worktree removed past the limit",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    insertWorktree(h, "old", 91);
    insertWorktree(h, "open", null);

    const deleted = await runRetention(h.deps, h.w.wp, LIMITS);

    assert.deepEqual(ids(h, "SELECT branch AS id FROM worktrees"), ["open"]);
    assert.equal(deleted.worktrees, 1);
  },
);

test(
  "plan:FU-20-7 retention keeps a cached ref a job names, and one fetched within the limit",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    await jobWithRef(h);
    insertRef(h, "o/a#1", 200);
    insertRef(h, "o/a#2", 29);

    const deleted = await runRetention(h.deps, h.w.wp, LIMITS);

    assert.deepEqual(ids(h, "SELECT key AS id FROM ref_cache ORDER BY key"), [
      "github:pr:o/a#1",
      "github:pr:o/a#2",
    ]);
    assert.equal(deleted.ref_cache, 0);
  },
);

test(
  "plan:FU-20-8 retention deletes a cached ref fetched past the limit that no job names",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    await jobWithRef(h);
    insertRef(h, "o/a#1", 31);
    insertRef(h, "o/a#3", 31);

    const deleted = await runRetention(h.deps, h.w.wp, LIMITS);

    assert.deepEqual(ids(h, "SELECT key AS id FROM ref_cache"), [
      "github:pr:o/a#1",
    ]);
    assert.equal(deleted.ref_cache, 1);
  },
);

test(
  "behaviour:ST-watch-cache retention deletes a project's cached watch past cache_days and keeps a fresher one",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    const db = h.w.state.db;
    const put = db.prepare(
      "INSERT INTO watch_cache (project, ref, info, seen_at) VALUES (?, ?, '{}', ?)",
    );
    put.run("old", "jira:issue:A-1", ago(h, 31));
    put.run("old", "jira:issue:A-2", ago(h, 31));
    put.run("new", "jira:issue:B-1", ago(h, 29));
    const meta = db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)");
    meta.run("watch:old", JSON.stringify({ at: ago(h, 31), complete: true }));
    meta.run("watch:new", JSON.stringify({ at: ago(h, 29), complete: true }));

    const deleted = await runRetention(h.deps, h.w.wp, LIMITS);

    assert.deepEqual(
      ids(h, "SELECT project || ':' || ref AS id FROM watch_cache"),
      ["new:jira:issue:B-1"],
    );
    assert.deepEqual(
      ids(h, "SELECT key AS id FROM meta WHERE key LIKE 'watch:%'"),
      ["watch:new"],
    );
    assert.equal(deleted.watch_cache, 2);
  },
);

test(
  "plan:FU-20-9 retention keeps scratch a live session uses, and scratch used within the limit",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    const deps = { ...h.deps, cacheDir: cacheOf(h) };
    insertSession(h, { id: ULID(1), state: "live", job: "node22", run: "1" });
    insertSession(h, { id: ULID(2), state: "lost", job: "node22", run: "2" });
    await putCache(h, "scratch/node22/1/old.txt", 200);
    await putCache(h, "scratch/node22/2/old.txt", 200);
    await putCache(h, "scratch/node22/3/old.txt", 200);
    await putCache(h, "scratch/node22/3/new.txt", 29);

    const deleted = await runRetention(deps, h.w.wp, LIMITS);

    assert.equal(await inCache(h, "scratch/node22/1/old.txt"), true);
    assert.equal(await inCache(h, "scratch/node22/2/old.txt"), true);
    assert.equal(await inCache(h, "scratch/node22/3/old.txt"), true);
    assert.equal(await inCache(h, "scratch/node22/3/new.txt"), true);
    assert.equal(deleted.scratch, 0);
  },
);

test(
  "plan:FU-20-10 retention prunes scratch past the limit that no live session uses",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    const deps = { ...h.deps, cacheDir: cacheOf(h) };
    insertSession(h, { id: ULID(1), days: 1, job: "node22", run: "1" });
    await putCache(h, "scratch/node22/1/a.txt", 31);
    await putCache(h, "scratch/node22/1/sub/b.txt", 40);
    await putCache(h, "scratch/other/7/c.txt", 31);
    await putCache(h, "scratch/other/8/d.txt", 1);
    // Outside scratch: the session token cache and plugin folders stay.
    await putCache(h, "sessions/key.json", 400);
    await putCache(h, "plugins/host-fake/x.txt", 400);

    const deleted = await runRetention(deps, h.w.wp, LIMITS);
    await h.w.fire();

    assert.equal(await inCache(h, "scratch/node22"), false);
    assert.equal(await inCache(h, "scratch/other/7"), false);
    assert.equal(await inCache(h, "scratch/other/8/d.txt"), true);
    assert.equal(await inCache(h, "sessions/key.json"), true);
    assert.equal(await inCache(h, "plugins/host-fake/x.txt"), true);
    assert.equal(deleted.scratch, 2);
    const run = h.events().filter((e) => e.type === "retention.run");
    assert.equal(run[0].data.deleted.scratch, 2);
  },
);

test(
  "plan:FU-20-11 the core:retention job prunes scratch under the deps cache folder",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    const deps = { ...h.deps, cacheDir: cacheOf(h) };
    await putCache(h, "scratch/node22/1/a.txt", 31);

    await storageJobs(deps)["core:retention"](
      /** @type {any} */ ({
        writePath: h.w.wp,
        ctx: { configDir: h.w.configDir },
      }),
    );

    assert.equal(await inCache(h, "scratch/node22"), false);
  },
);

test(
  "plan:FU-20-12 retention without a cache folder prunes no scratch",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    const deleted = await runRetention(h.deps, h.w.wp, LIMITS);
    assert.equal(deleted.scratch, 0);
  },
);

/**
 * @param {JobsHarness} h
 * @param {{ id: string, by: string, hours: number, state?: string }} o
 */
function insertDraft(h, o) {
  const at = h.w.clock.nowMs() - o.hours * 3_600_000;
  h.w.state.db
    .prepare(
      `INSERT INTO actions (id, integration, action, target, content, summary, state,
         content_sha256, drafted_by, created_at, updated_at, submitted_at, awaiting, snapshot_path)
       VALUES (?, 'github', 'comment', '{}', '"x"', 's', ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      o.id,
      o.state ?? "draft",
      "0".repeat(64),
      o.by,
      at,
      at,
      o.state === "submitted" ? at : null,
      o.state === "submitted" ? "user" : null,
      `actions/2026-12/${o.id}.md`,
    );
}

test(
  "behaviour:AC-40 retention discards a draft older than outbox.draft_ttl_hours whose session is not live, and keeps the others",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    insertSession(h, { id: ULID(1) });
    insertSession(h, { id: ULID(2), state: "live" });
    insertSession(h, { id: ULID(3), state: "lost" });
    insertDraft(h, { id: ULID(11), by: `session:${ULID(1)}`, hours: 25 });
    insertDraft(h, { id: ULID(12), by: `session:${ULID(1)}`, hours: 23 });
    insertDraft(h, { id: ULID(13), by: `session:${ULID(2)}`, hours: 48 });
    insertDraft(h, { id: ULID(14), by: `session:${ULID(3)}`, hours: 48 });
    insertDraft(h, { id: ULID(15), by: "user", hours: 25 });
    insertDraft(h, {
      id: ULID(16),
      by: `session:${ULID(1)}`,
      hours: 48,
      state: "submitted",
    });

    const deleted = await runRetention(h.deps, h.w.wp, LIMITS);

    const state = (/** @type {number} */ n) =>
      h.w.all("SELECT state FROM actions WHERE id = ?", ULID(n))[0].state;
    assert.deepEqual([11, 12, 13, 14, 15, 16].map(state), [
      "discarded",
      "draft",
      "draft",
      "draft",
      "discarded",
      "submitted",
    ]);
    assert.equal(deleted.drafts, 2);
    const log = h.w.all(
      "SELECT actor, to_state, data FROM actions_log WHERE action_id = ?",
      ULID(11),
    )[0];
    assert.equal(log.actor, "server");
    assert.equal(log.to_state, "discarded");
    assert.equal(JSON.parse(String(log.data)).note, "Never submitted");
    const notices = h.w.all(
      "SELECT mailbox, data FROM messages WHERE action_id = ? AND kind = 'notice'",
      ULID(11),
    );
    assert.equal(notices.length, 1);
    assert.deepEqual(JSON.parse(String(notices[0].data)), {
      state: "discarded",
      note: "Never submitted",
    });
  },
);

test(
  "behaviour:AC-40 the draft age follows outbox.draft_ttl_hours",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    h.settings.outbox = { draft_ttl_hours: 2 };
    insertSession(h, { id: ULID(1) });
    insertDraft(h, { id: ULID(11), by: `session:${ULID(1)}`, hours: 3 });
    insertDraft(h, { id: ULID(12), by: `session:${ULID(1)}`, hours: 1 });

    await runRetention(h.deps, h.w.wp, LIMITS);

    assert.deepEqual(
      h.w.all("SELECT id, state FROM actions ORDER BY id").map((r) => r.state),
      ["discarded", "draft"],
    );
  },
);

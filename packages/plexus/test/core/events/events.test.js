import assert from "node:assert/strict";
import test from "node:test";
import {
  appendEvent,
  EVENT_TYPES,
  EventError,
  listUnrendered,
  markRendered,
  needsRendering,
} from "../../../src/core/events/index.js";
import {
  ACTION,
  allEventRows,
  ITEM,
  MESSAGE,
  openHarness,
  PROPOSAL,
  REMINDER,
  SESSION,
  SESSION_2,
} from "./helpers.js";

const DAY = "2027-03-03";

/**
 * One case per row of state.md section 4 and per condition in it.
 * `journal` is the expected journal entry, or null when the event does not
 * render to the journal. `rendered` is the value it is inserted with.
 *
 * @typedef {object} Case
 * @property {string} [actor]
 * @property {string | null} [job]
 * @property {string | null} [run]
 * @property {string | null} [session]
 * @property {Record<string, unknown>} data
 * @property {0 | 1} rendered
 * @property {string | null} journal
 */

/** @type {Record<string, Case[]>} */
const CASES = {
  "job.created": [
    {
      job: "node22",
      data: { title: "Upgrade to Node 22", type: "task" },
      rendered: 0,
      journal: "- 10:02 node22: created: Upgrade to Node 22",
    },
  ],
  "job.status": [
    {
      job: "node22",
      data: {
        from: "active",
        to: "waiting",
        waiting_on: "CI runner image from example-team",
      },
      rendered: 0,
      journal:
        "- 10:02 node22: status active → waiting: CI runner image from example-team",
    },
    {
      job: "node22",
      data: { from: "active", to: "done", outcome: "completed" },
      rendered: 0,
      journal: "- 10:02 node22: status active → done (completed)",
    },
    {
      job: "node22",
      data: { from: "inbox", to: "active" },
      rendered: 0,
      journal: "- 10:02 node22: status inbox → active",
    },
  ],
  "job.updated": [
    {
      job: "node22",
      data: { fields: ["title", "rank"] },
      rendered: 1,
      journal: null,
    },
  ],
  "job.section": [
    { job: "node22", data: { section: "Summary" }, rendered: 1, journal: null },
  ],
  "job.charter": [
    {
      job: "node22",
      data: { rev: "3f2a9c1b" },
      rendered: 0,
      journal: "- 10:02 node22: charter changed",
    },
  ],
  "job.log": [
    {
      job: "node22",
      data: { text: "CI green on the second try" },
      rendered: 0,
      journal: "- 10:02 node22: note: CI green on the second try",
    },
  ],
  "job.decision": [
    {
      job: "node22",
      data: { text: "Use the LTS image" },
      rendered: 0,
      journal: "- 10:02 node22: decision: Use the LTS image",
    },
  ],
  "job.archived": [
    {
      job: "node22",
      data: { path: "archive/2027/node22" },
      rendered: 0,
      journal: "- 10:02 node22: archived to archive/2027/node22",
    },
  ],
  "job.restored": [
    {
      job: "node22",
      data: { path: "archive/2027/node22" },
      rendered: 0,
      journal: "- 10:02 node22: restored from archive/2027/node22",
    },
  ],
  "run.created": [
    {
      job: "node22",
      run: "3",
      data: { tier: "default" },
      rendered: 0,
      journal: "- 10:02 node22: run 3 created",
    },
  ],
  "run.status": [
    {
      job: "node22",
      run: "3",
      data: { from: "running", to: "done" },
      rendered: 0,
      journal: "- 10:02 node22: run 3 done",
    },
  ],
  "session.started": [
    {
      job: "node22",
      run: "3",
      session: SESSION,
      data: { role: "worker", host: "claude-code", name: "node22 run 3" },
      rendered: 0,
      journal: "- 10:02 node22: session 2N4H6CDE started (worker, run 3)",
    },
    {
      session: SESSION_2,
      data: { role: "orchestrator", host: "claude-code", name: "main" },
      rendered: 0,
      journal: "- 10:02 plexus: session 9W1Z6Y0D started (orchestrator)",
    },
  ],
  "session.state": [
    {
      session: SESSION,
      data: { from: "live", to: "lost", reason: "host_unreachable" },
      rendered: 0,
      journal: "- 10:02 plexus: session 2N4H6CDE lost",
    },
    {
      session: SESSION,
      data: { from: "lost", to: "live" },
      // The Sessions renderers use every session event (state.md 3, step 4).
      rendered: 0,
      journal: null,
    },
  ],
  "session.done": [
    {
      job: "node22",
      run: "3",
      session: SESSION,
      data: { run: "3" },
      rendered: 0,
      journal: "- 10:02 node22: session 2N4H6CDE done (run 3)",
    },
    {
      job: "node22",
      session: SESSION,
      data: {},
      rendered: 0,
      journal: "- 10:02 node22: session 2N4H6CDE done",
    },
  ],
  "lease.changed": [
    {
      session: SESSION_2,
      data: {
        role: "orchestrator",
        from_session: SESSION,
        to_session: SESSION_2,
      },
      rendered: 0,
      journal: "- 10:02 plexus: orchestrator lease → session 9W1Z6Y0D",
    },
    {
      session: SESSION,
      data: { role: "orchestrator", from_session: null, to_session: SESSION },
      rendered: 0,
      journal: "- 10:02 plexus: orchestrator lease → session 2N4H6CDE",
    },
  ],
  "message.created": [
    {
      data: { message_id: MESSAGE, mailbox: "user", kind: "note" },
      rendered: 1,
      journal: null,
    },
  ],
  "message.acked": [
    { data: { mailbox: "user", acked_seq: 4 }, rendered: 1, journal: null },
  ],
  "delivery.failed": [
    {
      data: {
        message_id: MESSAGE,
        mailbox: `session:${SESSION}`,
        kind: "request",
        attempt: 2,
        error: "host unreachable",
      },
      rendered: 0,
      journal: `- 10:02 plexus: wake for request to session:${SESSION} failed: host unreachable`,
    },
  ],
  "inbox.item": [
    {
      data: {
        item_id: ITEM,
        change: "seen",
        title: "Review requested: example-org/lib#77",
      },
      rendered: 0,
      journal:
        "- 10:02 plexus: inbox 7K4M2P9R new: Review requested: example-org/lib#77",
    },
    {
      data: { item_id: ITEM, change: "seen", title: "Two\r\nlines\nhere" },
      rendered: 0,
      journal: "- 10:02 plexus: inbox 7K4M2P9R new: Two lines here",
    },
    {
      data: { item_id: ITEM, change: "seen", title: "x".repeat(250) },
      rendered: 0,
      journal: `- 10:02 plexus: inbox 7K4M2P9R new: ${"x".repeat(200)}`,
    },
    {
      data: { item_id: ITEM, change: "changed", title: "Review requested" },
      rendered: 1,
      journal: null,
    },
    {
      data: { item_id: ITEM, change: "left_set", title: "Review requested" },
      rendered: 1,
      journal: null,
    },
    {
      data: { item_id: ITEM, change: "returned", title: "Review requested" },
      rendered: 1,
      journal: null,
    },
  ],
  "inbox.status": [
    {
      job: "node22",
      data: { item_id: ITEM, from: "new", to: "accepted", job: "node22" },
      rendered: 0,
      journal: "- 10:02 node22: inbox 7K4M2P9R accepted",
    },
    {
      data: { item_id: ITEM, from: "new", to: "dismissed" },
      rendered: 0,
      journal: "- 10:02 plexus: inbox 7K4M2P9R dismissed",
    },
  ],
  "action.state": [
    {
      job: "node22",
      data: {
        action_id: ACTION,
        integration: "github",
        action: "pr.create",
        from: null,
        to: "draft",
      },
      // The snapshot renderer uses every action.state (state.md 3, step 4).
      rendered: 0,
      journal: null,
    },
    {
      job: "node22",
      data: {
        action_id: ACTION,
        integration: "github",
        action: "pr.create",
        from: "draft",
        to: "submitted",
        policy: "ask",
        awaiting: "user",
      },
      rendered: 0,
      journal: "- 10:02 node22: action 0B3D6F9H pr.create submitted (ask)",
    },
    {
      job: "node22",
      data: {
        action_id: ACTION,
        integration: "github",
        action: "pr.create",
        from: "submitted",
        to: "sending",
      },
      rendered: 0,
      journal: null,
    },
    {
      job: "node22",
      data: {
        action_id: ACTION,
        integration: "github",
        action: "pr.create",
        from: "sending",
        to: "sent",
        url: "https://github.com/example-org/app/pull/413",
      },
      rendered: 0,
      journal:
        "- 10:02 node22: action 0B3D6F9H pr.create sent: https://github.com/example-org/app/pull/413",
    },
    {
      job: "node22",
      data: {
        action_id: ACTION,
        integration: "github",
        action: "pr.create",
        from: "sending",
        to: "failed",
        error: { code: "timeout", message: "The send timed out." },
      },
      rendered: 0,
      journal: "- 10:02 node22: action 0B3D6F9H pr.create failed: timeout",
    },
    {
      job: "node22",
      data: {
        action_id: ACTION,
        integration: "github",
        action: "pr.create",
        from: "submitted",
        to: "rejected",
      },
      rendered: 0,
      journal: "- 10:02 node22: action 0B3D6F9H pr.create rejected",
    },
  ],
  "policy.changed": [
    {
      data: { outlet: "github", before: "ask", after: "auto" },
      rendered: 0,
      journal: "- 10:02 plexus: send policy github changed",
    },
  ],
  "state.changed": [
    {
      data: { rev: "9b1e04aa" },
      rendered: 0,
      journal: "- 10:02 plexus: STATE.md updated",
    },
  ],
  "secret.changed": [
    {
      data: { name: "github-token", op: "set" },
      rendered: 0,
      journal: "- 10:02 plexus: secret github-token set",
    },
    {
      data: { name: "github-token", op: "deleted" },
      rendered: 0,
      journal: "- 10:02 plexus: secret github-token deleted",
    },
  ],
  "auth.changed": [
    {
      data: { credential: "agent", op: "rotated" },
      rendered: 0,
      journal: "- 10:02 plexus: agent credential rotated",
    },
    {
      data: { credential: "user", op: "signed_out", count: 2 },
      rendered: 0,
      journal: "- 10:02 plexus: user credential signed_out",
    },
  ],
  "config.changed": [
    {
      data: { file: "config/settings.yaml", keys: ["timezone"] },
      rendered: 0,
      journal: "- 10:02 plexus: config config/settings.yaml changed: timezone",
    },
  ],
  "proposal.state": [
    {
      job: "node22",
      data: {
        proposal_id: PROPOSAL,
        name: "ci-triage",
        from: null,
        to: "proposed",
        tier: "custom",
        reason: "Add a fragment for CI log triage",
      },
      rendered: 0,
      journal:
        "- 10:02 node22: proposal ci-triage proposed: Add a fragment for CI log triage",
    },
  ],
  "plugin.state": [
    {
      data: { plugin: "github", state: "crashed", reason: "exit 1" },
      rendered: 0,
      journal: "- 10:02 plexus: plugin github crashed",
    },
  ],
  "package.changed": [
    {
      data: { package: "plexus-github", op: "added", version: "1.0.0" },
      rendered: 0,
      journal: "- 10:02 plexus: package plexus-github added",
    },
  ],
  "reminder.state": [
    {
      data: { reminder_id: REMINDER, to: "created", text: "Check CI" },
      rendered: 0,
      journal: "- 10:02 plexus: reminder created: Check CI",
    },
    {
      job: "node22",
      data: { reminder_id: REMINDER, to: "done", text: "Check CI" },
      rendered: 0,
      journal: "- 10:02 node22: reminder done: Check CI",
    },
  ],
  "schedule.run": [
    {
      data: { entry: "core:retention", exit: "ok", duration_ms: 12 },
      rendered: 1,
      journal: null,
    },
    {
      data: {
        entry: "core:retention",
        exit: "failed",
        duration_ms: 40,
        error: "disk full",
      },
      rendered: 0,
      journal: "- 10:02 plexus: schedule core:retention failed",
    },
    {
      data: {
        entry: "core:retention",
        exit: "failed",
        duration_ms: 40,
        failures: 2,
        first_failed_at: 1,
      },
      rendered: 1,
      journal: null,
    },
    {
      data: {
        entry: "core:retention",
        exit: "ok",
        duration_ms: 40,
        recovered_after: 5,
      },
      rendered: 0,
      journal:
        "- 10:02 plexus: schedule core:retention recovered after 5 failures",
    },
    {
      data: { entry: "core:retention", exit: "timeout", duration_ms: 60000 },
      rendered: 0,
      journal: "- 10:02 plexus: schedule core:retention timeout",
    },
    {
      data: {
        entry: "core:retention",
        exit: "skipped",
        reason: "overlap",
        duration_ms: 0,
      },
      rendered: 1,
      journal: null,
    },
  ],
  "history.compacted": [
    {
      data: { paths: ["jobs/node22/job.md"], commits_rewritten: 3 },
      rendered: 0,
      journal: "- 10:02 plexus: history compacted: jobs/node22/job.md",
    },
  ],
  "backup.created": [
    {
      data: { dir: "backups/2027-03-03", attachments: true },
      rendered: 0,
      journal: "- 10:02 plexus: backup written to backups/2027-03-03",
    },
  ],
  "migration.applied": [
    {
      data: { step: "0002-proposals", from: 1, to: 2 },
      rendered: 0,
      journal:
        "- 10:02 plexus: migration 0002-proposals applied (format 1 → 2)",
    },
  ],
  "retention.run": [
    {
      data: { deleted: { events: 3, attachments: 1 } },
      rendered: 1,
      journal: null,
    },
  ],
  "doc.external_edit": [
    {
      job: "node22",
      data: { path: "jobs/node22/job.md", rev: "77aa0c3e" },
      rendered: 1,
      journal: null,
    },
  ],
  "git.commit_failed": [
    {
      data: { repo: "data", error: "index.lock exists" },
      rendered: 0,
      journal: "- 10:02 plexus: git commit failed (data): index.lock exists",
    },
  ],
};

test("data:event-catalogue-complete", () => {
  assert.deepEqual(
    [...EVENT_TYPES].sort(),
    Object.keys(CASES).sort(),
    "every catalogue type has a case and nothing else is a type",
  );
});

test("data:event-session-and-action-events-need-rendering", () => {
  // state.md section 3: step 4 runs the card and charter Sessions and the
  // action snapshot renderers, so these events are inserted rendered = 0.
  const sessionTypes = [...EVENT_TYPES].filter((t) => t.startsWith("session."));
  assert.ok(sessionTypes.length >= 3);
  for (const type of sessionTypes) {
    for (const to of ["live", "lost", "ended"]) {
      assert.equal(
        needsRendering({
          type,
          job: null,
          run: null,
          session: SESSION,
          data: { from: "starting", to },
        }),
        true,
        `${type} to ${to}`,
      );
    }
  }
  const states = [
    "draft",
    "submitted",
    "sending",
    "sent",
    "failed",
    "rejected",
    "discarded",
  ];
  for (const to of states) {
    assert.equal(
      needsRendering({
        type: "action.state",
        job: null,
        run: null,
        session: null,
        data: { action_id: ACTION, from: null, to },
      }),
      true,
      `action.state to ${to}`,
    );
  }
});

for (const [type, cases] of Object.entries(CASES)) {
  test(`data:event-${type}`, async (t) => {
    for (const c of cases) {
      const h = await openHarness(t);
      const input = {
        type,
        actor: c.actor ?? "user",
        job: c.job ?? null,
        run: c.run ?? null,
        session: c.session ?? null,
        data: c.data,
      };
      const appended = await h.state.writeTransaction((tx) =>
        appendEvent(tx, input),
      );
      const rows = allEventRows(h.state);
      assert.equal(rows.length, 1);
      const row = rows[0];
      assert.equal(row.type, type);
      assert.equal(row.actor, input.actor);
      assert.equal(row.job, input.job);
      assert.equal(row.run, input.run);
      assert.equal(row.session, input.session);
      assert.equal(row.ts, Date.parse("2027-03-03T10:02:00.000Z"));
      assert.equal(row.id.length, 26);
      assert.deepEqual(JSON.parse(row.data), c.data);
      assert.equal(row.rendered, c.rendered, `${type} rendered flag`);
      assert.equal(appended.seq, row.seq);
      assert.equal(appended.id, row.id);
      assert.equal(appended.rendered, c.rendered);

      await h.runner.run();
      assert.equal(allEventRows(h.state)[0].rendered, 1);
      const journal = await h.readJournal(DAY);
      if (c.journal === null) {
        assert.equal(journal, null, `${type} writes no journal line`);
      } else {
        assert.equal(journal, `# ${DAY}\n\n${c.journal}\n`);
      }

      const required = Object.keys(c.data)[0];
      if (required && type !== "session.done") {
        const { [required]: _dropped, ...missing } = c.data;
        await assert.rejects(
          h.state.writeTransaction((tx) =>
            appendEvent(tx, { ...input, data: missing }),
          ),
          EventError,
          `${type} without ${required}`,
        );
      }
      await assert.rejects(
        h.state.writeTransaction((tx) =>
          appendEvent(tx, { ...input, data: { ...c.data, zz_unknown: 1 } }),
        ),
        EventError,
        `${type} with an unknown data key`,
      );
      assert.equal(allEventRows(h.state).length, 1);
      await h.close();
    }
  });
}

test("data:event-validation", async (t) => {
  const h = await openHarness(t);
  await assert.rejects(
    h.state.writeTransaction((tx) =>
      appendEvent(tx, { type: "job.deleted", actor: "user", data: {} }),
    ),
    (err) => err instanceof EventError && err.code === "internal",
  );
  await assert.rejects(
    h.state.writeTransaction((tx) =>
      appendEvent(tx, {
        type: "secret.changed",
        actor: "user",
        data: { name: "x", op: "rotated" },
      }),
    ),
    EventError,
    "an enum value outside the catalogue",
  );
  await assert.rejects(
    h.state.writeTransaction((tx) =>
      appendEvent(tx, {
        type: "job.log",
        actor: "",
        job: "node22",
        data: { text: "x" },
      }),
    ),
    EventError,
    "an empty actor",
  );
  await assert.rejects(
    h.state.writeTransaction((tx) =>
      appendEvent(tx, { type: "job.log", actor: "user", data: { text: "x" } }),
    ),
    EventError,
    "a job event without a job",
  );

  // The event is part of the command's transaction: a rollback drops it.
  await assert.rejects(
    h.state.writeTransaction((tx) => {
      appendEvent(tx, {
        type: "job.log",
        actor: "user",
        job: "node22",
        data: { text: "x" },
      });
      throw new Error("later step failed");
    }),
    /later step failed/,
  );
  assert.equal(allEventRows(h.state).length, 0);

  // listUnrendered and markRendered work on the given connection.
  await h.state.writeTransaction((tx) => {
    appendEvent(tx, {
      type: "job.log",
      actor: "user",
      job: "node22",
      data: { text: "a" },
    });
    appendEvent(tx, {
      type: "job.updated",
      actor: "user",
      job: "node22",
      data: { fields: ["rank"] },
    });
    appendEvent(tx, {
      type: "job.log",
      actor: "user",
      job: "node22",
      data: { text: "b" },
    });
  });
  const pending = listUnrendered(h.state.db);
  assert.deepEqual(
    pending.map((e) => e.data),
    [{ text: "a" }, { text: "b" }],
  );
  assert.ok(pending[0].seq < pending[1].seq);
  assert.equal(listUnrendered(h.state.db, { limit: 1 }).length, 1);
  await h.state.writeTransaction((tx) => markRendered(tx.db, [pending[0].seq]));
  assert.deepEqual(
    listUnrendered(h.state.db).map((e) => e.seq),
    [pending[1].seq],
  );
});

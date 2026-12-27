// SE-3b: deliveries (behaviour `mailbox.md` wake-ups and overdue; data
// `state.md` deliveries; plugin `host.md` 2.2 and 3.1).

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { mintToken, PREFIX, sha256Hex } from "../../../src/core/auth/tokens.js";
import { createDelivery } from "../../../src/core/mail/delivery.js";
import {
  deliveryCounts,
  overdueBoxes,
} from "../../../src/core/records/overdue.js";
import { OPTS, openSessionsHarness } from "../sessions/harness.js";

const MINUTE = 60 * 1000;
const OVERDUE = 15 * MINUTE;

/** @param {number} n */
const wakeText = (n) =>
  `You have ${n} unread Plexus messages. Run: plexus mail read`;

let extra = 0;

/**
 * A live session on host `fake`, inserted as if the user had opened it.
 * @param {any} h
 */
function liveSession(h) {
  extra += 1;
  const id = `01JQD0000000000000000${String(extra).padStart(5, "0")}`;
  const token = mintToken(PREFIX.agent, (n) => Buffer.alloc(n, 90 + extra));
  const at = h.w.clock.nowMs();
  const ref = { host: "fake", id: `h-wake-${extra}`, name: "x" };
  h.sessions.state.db
    .prepare(
      `INSERT INTO sessions (id, role, job, name, host, runtime, host_ref, report_to, credential,
         token_sha256, state, created_at, started_at, last_seen_at)
       VALUES (?, 'orchestrator', NULL, ?, 'host-fake', 'runtime-fake', ?, 'user', 'agent', ?, 'live', ?, ?, ?)`,
    )
    .run(
      id,
      `wake-${extra}`,
      JSON.stringify(ref),
      sha256Hex(token),
      at,
      at,
      at,
    );
  return { id, token, ref, box: `session:${id}` };
}

/**
 * Changes how the fake host answers: its `wake` capability, and `send`.
 * @param {any} h
 * @param {{ wake?: string, send?: Record<string, unknown> }} o
 */
function hostAnswers(h, o) {
  const call = h.plugins.call;
  h.plugins.call = async (
    /** @type {string} */ id,
    /** @type {string} */ method,
    /** @type {any} */ params = {},
  ) => {
    if (id === "host-fake" && method === "describe" && o.wake) {
      const res = await call(id, method, params);
      return { ...res, capabilities: { ...res.capabilities, wake: o.wake } };
    }
    if (id === "host-fake" && method === "send" && o.send) {
      h.plugins.calls.push({ id, method, params: structuredClone(params) });
      return o.send;
    }
    return call(id, method, params);
  };
}

/** @param {any} h @returns {any[]} */
const sends = (h) => h.plugins.params("send");

/** @param {any} h */
const clearCalls = (h) => {
  h.plugins.calls.length = 0;
};

/** @param {any} h @returns {any[]} */
const deliveries = (h) =>
  h.all("SELECT * FROM deliveries ORDER BY at, message_id, attempt");

/** One `core:delivery` run. @param {any} h */
const runDelivery = (h) =>
  createDelivery(h.sessions).job({ writePath: h.w.wp });

/** @param {any} h @param {string} to @param {Record<string, unknown>} [o] */
const chat = (h, to, o = {}) =>
  h.ok("mail.send", { to, kind: "chat", body: "hello", ...o });

/** @param {any} h @returns {Promise<any[]>} */
async function failedDeliveryItems(h) {
  const board = await h.ok("board.show", {});
  return board.needs_you.filter(
    (/** @type {any} */ n) => n.kind === "failed_delivery",
  );
}

test(
  "behaviour:MB-01 a message to a live session on a wake: live host calls send once with the fixed text and writes one ok delivery",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const s = liveSession(h);
    const msg = await chat(h, s.box);
    assert.deepEqual(sends(h), [{ ref: s.ref, text: wakeText(1) }]);
    const rows = deliveries(h);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].message_id, msg.id);
    assert.equal(rows[0].attempt, 1);
    assert.equal(rows[0].channel, "host_send");
    assert.equal(rows[0].outcome, "ok");
    assert.equal(rows[0].at, h.w.clock.nowMs());
    assert.equal(rows[0].next_at, h.w.clock.nowMs() + MINUTE);
  },
);

test(
  "behaviour:MB-02 no wake text contains a subject or a body",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const s = liveSession(h);
    await chat(h, s.box, { subject: "SUBJ-XYZ", body: "BODY-XYZ" });
    await chat(h, s.box, { subject: "SUBJ-ABC", body: "BODY-ABC" });
    h.w.clock.advance(MINUTE);
    await runDelivery(h);
    const texts = sends(h).map((p) => p.text);
    assert.equal(texts.length, 3);
    for (const text of texts) {
      assert.match(
        text,
        /^You have \d+ unread Plexus messages\. Run: plexus mail read$/,
      );
      for (const secret of ["SUBJ", "BODY", "XYZ", "ABC", "hello"]) {
        assert.equal(text.includes(secret), false, text);
      }
    }
  },
);

test(
  "behaviour:MB-03 three unacknowledged messages get one wake that says 3",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const s = liveSession(h);
    await chat(h, s.box);
    await chat(h, s.box);
    await chat(h, s.box);
    clearCalls(h);
    h.w.clock.advance(MINUTE);
    await runDelivery(h);
    assert.deepEqual(sends(h), [{ ref: s.ref, text: wakeText(3) }]);
  },
);

test(
  "behaviour:MB-04 a wake: none host is never sent to and the message is readable",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    hostAnswers(h, { wake: "none" });
    const s = liveSession(h);
    const msg = await chat(h, s.box);
    h.w.clock.advance(MINUTE);
    await runDelivery(h);
    assert.deepEqual(sends(h), []);
    assert.deepEqual(deliveries(h), []);
    const read = await h.ok("mail.read", {}, s.token);
    assert.deepEqual(
      read.items.map((/** @type {any} */ m) => m.id),
      [msg.id],
    );
  },
);

test(
  "behaviour:MB-05 failing wakes are attempted at 0, 1, 5, 15, 45 and 75 minutes, each with a row and a delivery.failed event",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    h.settings.delivery.renotice_after = null;
    hostAnswers(h, {
      send: { ok: false, code: "unavailable", reason: "host down" },
    });
    const s = liveSession(h);
    const t0 = h.w.clock.nowMs();
    const msg = await chat(h, s.box);
    for (let m = 1; m <= 80; m++) {
      h.w.clock.set(t0 + m * MINUTE);
      await runDelivery(h);
    }
    const rows = deliveries(h);
    assert.deepEqual(
      rows.map((r) => (r.at - t0) / MINUTE),
      [0, 1, 5, 15, 45, 75],
    );
    assert.deepEqual(
      rows.map((r) => r.attempt),
      [1, 2, 3, 4, 5, 6],
    );
    for (const r of rows) {
      assert.equal(r.message_id, msg.id);
      assert.equal(r.outcome, "failed");
      assert.equal(typeof r.error, "string");
    }
    assert.deepEqual(
      rows.map((r) => (r.next_at - t0) / MINUTE),
      [1, 5, 15, 45, 75, 105],
    );
    const failed = h.events().filter((e) => e.type === "delivery.failed");
    assert.equal(failed.length, 6);
    assert.deepEqual(failed[0].data, {
      message_id: msg.id,
      mailbox: s.box,
      kind: "chat",
      attempt: 1,
      error: failed[0].data.error,
    });
    assert.deepEqual(
      failed.map((e) => e.data.attempt),
      [1, 2, 3, 4, 5, 6],
    );
    assert.equal(sends(h).length, 6);
    const stored = h.all("SELECT * FROM messages WHERE id = ?", msg.id)[0];
    assert.equal(stored.body, "hello");
  },
);

test(
  "behaviour:MB-06 a message unacknowledged for 15 minutes is one failed_delivery item and counts as overdue; after mail.ack it is gone and no wake follows",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const s = liveSession(h);
    await chat(h, s.box);
    const last = await chat(h, s.box);
    assert.deepEqual(await failedDeliveryItems(h), []);
    h.w.clock.advance(OVERDUE);
    const items = await failedDeliveryItems(h);
    assert.equal(items.length, 1);
    assert.equal(items[0].id, s.box);
    const db = h.sessions.state.db;
    const now = h.w.clock.nowMs();
    assert.equal(deliveryCounts(db, now, OVERDUE).overdue, 2);
    assert.equal(deliveryCounts(db, now, OVERDUE).unacked, 2);
    await h.ok("mail.ack", { upto: last.seq }, s.token);
    assert.deepEqual(await failedDeliveryItems(h), []);
    assert.equal(deliveryCounts(db, now, OVERDUE).overdue, 0);
    assert.equal(deliveryCounts(db, now, OVERDUE).unacked, 0);
    clearCalls(h);
    for (let m = 1; m <= 60; m++) {
      h.w.clock.advance(MINUTE);
      await runDelivery(h);
    }
    assert.deepEqual(sends(h), []);
  },
);

test(
  "behaviour:MB-16 mail unacknowledged in the box of an ended session is not overdue, but stays readable",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const s = liveSession(h);
    const live = liveSession(h);
    await chat(h, s.box);
    await chat(h, live.box);
    h.w.clock.advance(OVERDUE);
    assert.equal((await failedDeliveryItems(h)).length, 2);
    const db = h.sessions.state.db;
    db.prepare(
      "UPDATE sessions SET state = 'ended', ended_at = ? WHERE id = ?",
    ).run(h.w.clock.nowMs(), s.id);
    const items = await failedDeliveryItems(h);
    assert.deepEqual(
      items.map((/** @type {any} */ n) => n.id),
      [live.box],
    );
    const now = h.w.clock.nowMs();
    assert.equal(deliveryCounts(db, now, OVERDUE).overdue, 1);
    assert.deepEqual(
      overdueBoxes(db, now, OVERDUE).map((b) => b.box),
      [live.box],
    );
    const listed = await h.ok("session.list", {});
    const row = listed.items.find((/** @type {any} */ x) => x.id === s.id);
    assert.equal(row.delivery_overdue, false);
    const read = await h.ok("mail.read", { box: s.box });
    assert.equal(read.items.length, 1);
  },
);

test(
  "behaviour:MB-12 a role with no holder gets no wake, the message becomes overdue after 15 minutes, and the next holder reads it",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const msg = await chat(h, "role:orchestrator");
    h.w.clock.advance(OVERDUE);
    await runDelivery(h);
    assert.deepEqual(sends(h), []);
    assert.deepEqual(deliveries(h), []);
    const items = await failedDeliveryItems(h);
    assert.deepEqual(
      items.map((i) => i.id),
      ["role:orchestrator"],
    );
    const orch = await h.orchestrator();
    const read = await h.ok(
      "mail.read",
      { box: "role:orchestrator" },
      orch.token,
    );
    assert.deepEqual(
      read.items.map((/** @type {any} */ m) => m.id),
      [msg.id],
    );
  },
);

/**
 * The orchestrator and a job orchestrator of node22 it started, which reports
 * to `role:orchestrator`.
 * @param {any} h
 */
async function orchestratorAndChild(h) {
  const orch = await h.orchestrator();
  const started = await h.ok(
    "session.start",
    {
      role: "job_orchestrator",
      job: "node22",
      placement: {
        kind: "folder",
        path: path.resolve(h.w.dataDir, "..", "work"),
      },
    },
    orch.token,
  );
  const token = h.plugins.params("spawn").at(-1).env.PLEXUS_TOKEN;
  return { orch, child: { id: started.session.id, token } };
}

test(
  "plan:SE-3b-1 session.done on a host without completion_push wakes the coordinator at once",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { orch, child } = await orchestratorAndChild(h);
    clearCalls(h);
    await h.ok("session.done", {}, child.token);
    assert.deepEqual(sends(h), [
      { ref: orch.session.host_ref, text: wakeText(1) },
    ]);
    assert.equal(deliveries(h).length, 1);
  },
);

test(
  "plan:SE-3b-2 session.done on a completion_push host writes the message but does not call send at once",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, { host: { completion_push: true } });
    const { child } = await orchestratorAndChild(h);
    clearCalls(h);
    await h.ok("session.done", {}, child.token);
    assert.deepEqual(sends(h), []);
    const box = h.all(
      "SELECT kind FROM messages WHERE mailbox = 'role:orchestrator'",
    );
    assert.equal(box.length, 1);
    h.w.clock.advance(MINUTE);
    await runDelivery(h);
    assert.equal(sends(h).length, 1);
  },
);

test(
  "plan:SE-3b-3 a send that throws is recorded as a failed delivery and mail.send still succeeds",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const call = h.plugins.call;
    h.plugins.call = async (
      /** @type {string} */ id,
      /** @type {string} */ method,
      /** @type {any} */ params,
    ) => {
      if (method === "send") throw new Error("pipe closed");
      return call(id, method, params);
    };
    const s = liveSession(h);
    const res = await h.call("mail.send", {
      to: s.box,
      kind: "chat",
      body: "x",
    });
    assert.equal(res.ok, true);
    const rows = deliveries(h);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].outcome, "failed");
  },
);

/** Runs `core:delivery` once a minute for `minutes` minutes. @param {any} h @param {number} minutes */
async function runFor(h, minutes) {
  for (let m = 0; m < minutes; m++) {
    h.w.clock.advance(MINUTE);
    await runDelivery(h);
  }
}

/** The texts sent that are re-notices. @param {any} h @returns {string[]} */
const renotices = (h) =>
  sends(h)
    .map((p) => p.text)
    .filter((x) => x.includes("unacknowledged"));

test(
  "plan:DL-1-1 after the initial wakes a live recipient is re-noticed every 15 minutes, up to 8 times per message",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const s = liveSession(h);
    const t0 = h.w.clock.nowMs();
    await chat(h, s.box);
    await runFor(h, 400);
    const rows = deliveries(h);
    assert.deepEqual(
      rows.map((r) => (r.at - t0) / MINUTE),
      [0, 1, 5, 15, 30, 45, 60, 75, 90, 105, 120, 135],
    );
    assert.equal(renotices(h).length, 8);
    assert.equal(sends(h).length, 12);
  },
);

test(
  "plan:DL-1-2 a re-notice is one coalesced nudge with the count and kinds, and no message body",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const s = liveSession(h);
    await h.ok("mail.send", {
      to: s.box,
      kind: "notice",
      body: "BODY-ONE",
    });
    await chat(h, s.box, { body: "BODY-TWO" });
    await h.ok("mail.send", { to: s.box, kind: "notice", body: "BODY-3" });
    await runFor(h, 15);
    clearCalls(h);
    await runFor(h, 15);
    assert.deepEqual(renotices(h), [
      `You have 3 unacknowledged messages in ${s.box} (2 notice, 1 chat). Read your mail now and acknowledge each one you handle.`,
    ]);
    assert.equal(sends(h).length, 1);
    assert.equal(sends(h)[0].text.includes("BODY"), false);
  },
);

test(
  "plan:DL-1-3 re-notices stop once the box is acknowledged",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const s = liveSession(h);
    const msg = await chat(h, s.box);
    await runFor(h, 35);
    assert.equal(renotices(h).length, 1);
    await h.ok("mail.ack", { upto: msg.seq }, s.token);
    clearCalls(h);
    await runFor(h, 120);
    assert.deepEqual(sends(h), []);
  },
);

test(
  "plan:DL-1-4 a recipient that is not live is not re-noticed",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const s = liveSession(h);
    await chat(h, s.box);
    await runFor(h, 20);
    h.sessions.state.db
      .prepare("UPDATE sessions SET state = 'lost' WHERE id = ?")
      .run(s.id);
    clearCalls(h);
    await runFor(h, 120);
    assert.deepEqual(sends(h), []);
  },
);

test(
  "plan:DL-1-4b a host with wake: none is not re-noticed",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    hostAnswers(h, { wake: "none" });
    const s = liveSession(h);
    await chat(h, s.box);
    await runFor(h, 120);
    assert.deepEqual(sends(h), []);
  },
);

test(
  "plan:DL-1-5 a role box is re-noticed through its lease holder",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const orch = await h.orchestrator();
    await chat(h, "role:orchestrator");
    await runFor(h, 15);
    clearCalls(h);
    await runFor(h, 15);
    assert.equal(renotices(h).length, 1);
    assert.equal(sends(h)[0].ref.id, orch.session.host_ref.id);
    assert.match(sends(h)[0].text, /in role:orchestrator \(1 chat\)/);
  },
);

test(
  "plan:DL-1-6 re-notices continue after a server restart from the deliveries rows",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const s = liveSession(h);
    await chat(h, s.box);
    await runFor(h, 35);
    assert.equal(renotices(h).length, 1);
    // A new delivery object holds no state: the rows decide.
    clearCalls(h);
    await runFor(h, 9);
    assert.deepEqual(sends(h), []);
    await runFor(h, 2);
    assert.equal(renotices(h).length, 1);
  },
);

test(
  "plan:DL-1-7 renotice_after 0 or null turns re-notices off; renotice_max caps them",
  OPTS,
  async (t) => {
    for (const off of [0, null]) {
      const h = await openSessionsHarness(t);
      h.settings.delivery.renotice_after = off;
      const s = liveSession(h);
      await chat(h, s.box);
      await runFor(h, 20);
      clearCalls(h);
      await runFor(h, 15);
      assert.deepEqual(renotices(h), []);
    }
    const h = await openSessionsHarness(t);
    h.settings.delivery.renotice_max = 2;
    const s = liveSession(h);
    await chat(h, s.box);
    await runFor(h, 300);
    assert.equal(renotices(h).length, 2);
  },
);

test(
  "plan:DL-1-8 an overdue box reports how often it was re-sent",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const s = liveSession(h);
    await chat(h, s.box);
    await runFor(h, 50);
    const items = await failedDeliveryItems(h);
    assert.match(
      items[0].text,
      /overdue in session:\w+ \(re-sent 2 times, last /,
    );
  },
);

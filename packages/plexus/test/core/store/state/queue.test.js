import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { openStateDb } from "../../../../src/core/store/state/index.js";
import { id, openTempStateDb } from "./helpers.js";

const INSERT_REMINDER =
  "INSERT INTO reminders (id, due_at, text, created_at, created_by) VALUES (?, ?, ?, ?, ?)";

/** @param {number} n */
async function ticks(n) {
  for (let i = 0; i < n; i++) await tick();
}

/** @param {any} db */
function reminderTexts(db) {
  return db
    .prepare("SELECT text FROM reminders ORDER BY id")
    .all()
    .map((/** @type {any} */ r) => r.text);
}

test("data:DS-4-queue-01 concurrent writes run one at a time in call order", async (t) => {
  const { state } = await openTempStateDb(t, openStateDb);
  /** @type {string[]} */
  const trace = [];
  let active = 0;
  let maxActive = 0;
  const results = await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      state.writeTransaction(async (/** @type {any} */ tx) => {
        active++;
        maxActive = Math.max(maxActive, active);
        trace.push(`start ${i}`);
        await ticks(8 - i);
        tx.db
          .prepare(INSERT_REMINDER)
          .run(id(i + 1), 1, `r${i}`, tx.nowMs, "user");
        trace.push(`end ${i}`);
        active--;
        return i * 10;
      }),
    ),
  );
  assert.deepEqual(results, [0, 10, 20, 30, 40, 50, 60, 70]);
  assert.equal(maxActive, 1);
  assert.deepEqual(
    trace,
    Array.from({ length: 8 }, (_, i) => [`start ${i}`, `end ${i}`]).flat(),
  );
  assert.deepEqual(
    reminderTexts(state.db),
    Array.from({ length: 8 }, (_, i) => `r${i}`),
  );
});

test("data:DS-4-queue-02 a failed write rolls back and later queued writes still commit", async (t) => {
  const { state } = await openTempStateDb(t, openStateDb);
  const settled = await Promise.allSettled([
    state.writeTransaction((/** @type {any} */ tx) => {
      tx.db.prepare(INSERT_REMINDER).run(id(1), 1, "one", 1, "user");
    }),
    state.writeTransaction(async (/** @type {any} */ tx) => {
      tx.db.prepare(INSERT_REMINDER).run(id(2), 1, "two", 1, "user");
      await tick();
      throw new Error("boom");
    }),
    state.writeTransaction((/** @type {any} */ tx) => {
      tx.db.prepare(INSERT_REMINDER).run(id(3), 1, "three", 1, "user");
    }),
    state.writeTransaction((/** @type {any} */ tx) => {
      tx.db.prepare(INSERT_REMINDER).run(id(4), 1, "", 1, "user");
    }),
    state.writeTransaction((/** @type {any} */ tx) => {
      tx.db.prepare(INSERT_REMINDER).run(id(5), 1, "five", 1, "user");
    }),
  ]);
  assert.deepEqual(
    settled.map((s) => s.status),
    ["fulfilled", "rejected", "fulfilled", "rejected", "fulfilled"],
  );
  assert.equal(
    /** @type {PromiseRejectedResult} */ (settled[1]).reason.message,
    "boom",
  );
  assert.deepEqual(reminderTexts(state.db), ["one", "three", "five"]);
  await state.writeTransaction((/** @type {any} */ tx) => {
    tx.db.prepare(INSERT_REMINDER).run(id(6), 1, "six", 1, "user");
  });
  assert.deepEqual(reminderTexts(state.db), ["one", "three", "five", "six"]);
});

test("data:DS-4-queue-03 enqueueWrite serialises whole command steps around one transaction", async (t) => {
  const { state } = await openTempStateDb(t, openStateDb);
  /** @type {string[]} */
  const trace = [];
  await Promise.all(
    [1, 2].map((n) =>
      state.enqueueWrite(async (/** @type {any} */ ctx) => {
        trace.push(`validate ${n}`);
        await ticks(3);
        trace.push(`documents ${n}`);
        await ctx.transaction((/** @type {any} */ tx) => {
          tx.db
            .prepare(INSERT_REMINDER)
            .run(id(n), 1, `r${n}`, tx.nowMs, "user");
        });
        await ticks(3);
        trace.push(`render ${n}`);
      }),
    ),
  );
  assert.deepEqual(trace, [
    "validate 1",
    "documents 1",
    "render 1",
    "validate 2",
    "documents 2",
    "render 2",
  ]);
  assert.deepEqual(reminderTexts(state.db), ["r1", "r2"]);
});

test("data:DS-4-queue-04 a reader sees the committed snapshot while a writer holds BEGIN IMMEDIATE", async (t) => {
  const { state } = await openTempStateDb(t, openStateDb);
  await state.writeTransaction((/** @type {any} */ tx) => {
    tx.db.prepare(INSERT_REMINDER).run(id(1), 1, "committed", 1, "user");
  });
  const reader = state.openReader();
  assert.equal(reader.readOnly, true);
  /** @type {() => void} */
  let release = () => {};
  const gate = new Promise((/** @type {(v?: unknown) => void} */ resolve) => {
    release = resolve;
  });
  let busyErrors = 0;
  /** @param {any} db */
  const read = (db) => {
    try {
      return reminderTexts(db);
    } catch (err) {
      if (/busy|locked/i.test(String(/** @type {any} */ (err).message)))
        busyErrors++;
      throw err;
    }
  };
  /** @type {() => void} */
  let inside = () => {};
  const writerInside = new Promise(
    (/** @type {(v?: unknown) => void} */ resolve) => {
      inside = resolve;
    },
  );

  const write = state.writeTransaction(async (/** @type {any} */ tx) => {
    tx.db.prepare(INSERT_REMINDER).run(id(2), 1, "uncommitted", 1, "user");
    inside();
    await gate;
  });
  const queuedBehind = state.writeTransaction((/** @type {any} */ tx) => {
    tx.db.prepare(INSERT_REMINDER).run(id(3), 1, "later", 1, "user");
  });

  await writerInside;
  for (let i = 0; i < 200; i++) {
    assert.deepEqual(read(reader.db), ["committed"]);
  }
  const second = state.openReader();
  assert.deepEqual(read(second.db), ["committed"]);
  release();
  await write;
  await queuedBehind;
  assert.deepEqual(read(reader.db), ["committed", "uncommitted", "later"]);
  assert.deepEqual(read(second.db), ["committed", "uncommitted", "later"]);
  assert.equal(busyErrors, 0);
  second.close();
  assert.equal(second.closed, true);
});

test("data:DS-4-queue-05 close drains queued writes, then refuses new ones", async (t) => {
  const { state } = await openTempStateDb(t, openStateDb);
  const writes = [1, 2, 3].map((n) =>
    state.writeTransaction(async (/** @type {any} */ tx) => {
      await tick();
      tx.db.prepare(INSERT_REMINDER).run(id(n), 1, `r${n}`, 1, "user");
      return n;
    }),
  );
  const closing = state.close();
  await assert.rejects(
    state.writeTransaction(() => {}),
    {
      code: "unavailable",
    },
  );
  assert.deepEqual(await Promise.all(writes), [1, 2, 3]);
  await closing;
  assert.equal(state.closed, true);
});

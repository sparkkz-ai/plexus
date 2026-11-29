import assert from "node:assert/strict";
import test from "node:test";
import { createUlidGenerator } from "../../../../src/core/ids/index.js";
import {
  checkRowRev,
  formatRowRev,
  openStateDb,
  REV_TABLES,
  readRowRev,
  StateDbError,
  stateDbPath,
  storeRev,
  updateRowWithRev,
} from "../../../../src/core/store/state/index.js";
import { createClock, createTempFolders } from "../../../helpers/index.js";
import { id, openTempStateDb } from "./helpers.js";

const INSERT_REMINDER =
  "INSERT INTO reminders (id, due_at, text, created_at, created_by) VALUES (?, ?, ?, ?, ?)";

/** @param {unknown} err */
function isConflict(err, currentRev = "") {
  return (
    err instanceof StateDbError &&
    err.code === "conflict" &&
    /** @type {any} */ (err).details.current_rev === currentRev
  );
}

test("data:DS-4-rev-01 REV_TABLES lists the six tables with a rev column and their keys", () => {
  assert.deepEqual(
    { ...REV_TABLES },
    {
      sessions: "id",
      role_leases: "role",
      intake_items: "id",
      actions: "id",
      reminders: "id",
      proposals: "id",
    },
  );
  assert.ok(Object.isFrozen(REV_TABLES));
  assert.equal(formatRowRev(1), "1");
  assert.equal(formatRowRev(12), "12");
});

test("data:DS-4-rev-02 checkRowRev accepts a matching or absent expect_rev and refuses a stale one", () => {
  assert.doesNotThrow(() => checkRowRev({ rev: 3 }, undefined));
  assert.doesNotThrow(() => checkRowRev({ rev: 3 }, null));
  assert.doesNotThrow(() => checkRowRev({ rev: 3 }, "3"));
  assert.doesNotThrow(() => checkRowRev({ rev: 3 }, 3));
  assert.throws(
    () => checkRowRev({ rev: 3 }, "2"),
    (/** @type {any} */ err) => isConflict(err, "3"),
  );
});

test("data:DS-4-rev-03 rev is 1 on insert and +1 per update", async (t) => {
  const { state } = await openTempStateDb(t, openStateDb);
  await state.writeTransaction((/** @type {any} */ tx) => {
    tx.db.prepare(INSERT_REMINDER).run(id(1), 10, "first", 1, "user");
  });
  assert.equal(readRowRev(state.db, "reminders", id(1)), 1);

  const r2 = await state.writeTransaction((/** @type {any} */ tx) =>
    tx.updateRowWithRev("reminders", id(1), { text: "second" }),
  );
  assert.equal(r2, 2);
  const r3 = await state.writeTransaction((/** @type {any} */ tx) =>
    tx.updateRowWithRev(
      "reminders",
      id(1),
      { done_at: 20 },
      { expectRev: "2" },
    ),
  );
  assert.equal(r3, 3);
  const row = /** @type {any} */ (
    state.db
      .prepare("SELECT text, done_at, rev FROM reminders WHERE id = ?")
      .get(id(1))
  );
  assert.deepEqual({ ...row }, { text: "second", done_at: 20, rev: 3 });
  assert.equal(readRowRev(state.db, "reminders", id(2)), null);
});

test("data:DS-4-rev-04 a stale expect_rev fails with conflict and details.current_rev and changes nothing", async (t) => {
  const { state } = await openTempStateDb(t, openStateDb);
  await state.writeTransaction((/** @type {any} */ tx) => {
    tx.db.prepare(INSERT_REMINDER).run(id(1), 10, "first", 1, "user");
    tx.updateRowWithRev("reminders", id(1), { text: "second" });
  });
  await assert.rejects(
    state.writeTransaction((/** @type {any} */ tx) => {
      tx.db.prepare(INSERT_REMINDER).run(id(2), 10, "other", 1, "user");
      tx.updateRowWithRev(
        "reminders",
        id(1),
        { text: "lost" },
        { expectRev: "1" },
      );
    }),
    (/** @type {any} */ err) => isConflict(err, "2"),
  );
  const row = /** @type {any} */ (
    state.db.prepare("SELECT text, rev FROM reminders WHERE id = ?").get(id(1))
  );
  assert.deepEqual({ ...row }, { text: "second", rev: 2 });
  assert.equal(
    state.db.prepare("SELECT id FROM reminders WHERE id = ?").get(id(2)),
    undefined,
    "the whole transaction rolled back",
  );
});

test("data:DS-4-rev-05 updateRowWithRev refuses unknown tables, unknown columns, rev and key columns, and missing rows", async (t) => {
  const { state } = await openTempStateDb(t, openStateDb);
  state.db.prepare(INSERT_REMINDER).run(id(1), 10, "first", 1, "user");
  assert.throws(
    () => updateRowWithRev(state.db, "events", id(1), { type: "x" }),
    (/** @type {any} */ err) => err instanceof StateDbError,
  );
  assert.throws(
    () =>
      updateRowWithRev(state.db, "reminders; DROP TABLE meta", id(1), {
        text: "x",
      }),
    (/** @type {any} */ err) => err instanceof StateDbError,
  );
  assert.throws(
    () =>
      updateRowWithRev(state.db, "reminders", id(1), { "text = 'x', rev": 9 }),
    (/** @type {any} */ err) => err instanceof StateDbError,
  );
  assert.throws(
    () => updateRowWithRev(state.db, "reminders", id(1), { rev: 9 }),
    (/** @type {any} */ err) => err instanceof StateDbError,
  );
  assert.throws(
    () => updateRowWithRev(state.db, "reminders", id(1), { id: id(5) }),
    (/** @type {any} */ err) => err instanceof StateDbError,
  );
  assert.throws(
    () => updateRowWithRev(state.db, "reminders", id(1), {}),
    (/** @type {any} */ err) => err instanceof StateDbError,
  );
  assert.throws(
    () => updateRowWithRev(state.db, "reminders", id(9), { text: "x" }),
    (/** @type {any} */ err) =>
      err instanceof StateDbError && err.code === "not_found",
  );
  const row = /** @type {any} */ (
    state.db.prepare("SELECT text, rev FROM reminders WHERE id = ?").get(id(1))
  );
  assert.deepEqual({ ...row }, { text: "first", rev: 1 });
  assert.ok(state.db.prepare("SELECT count(*) AS n FROM meta").get());
});

test("data:DS-4-rev-06 role_leases use role as the key", async (t) => {
  const { state } = await openTempStateDb(t, openStateDb);
  const rev = await state.writeTransaction((/** @type {any} */ tx) => {
    tx.db
      .prepare(
        "INSERT INTO role_leases (role, session, acquired_at) VALUES (?, ?, ?)",
      )
      .run("orchestrator", id(1), tx.nowMs);
    return tx.updateRowWithRev(
      "role_leases",
      "orchestrator",
      { session: id(2), previous: id(1), acquired_at: tx.nowMs },
      { expectRev: 1 },
    );
  });
  assert.equal(rev, 2);
});

test("data:DS-4-rev-07 storeRev is 0 when events is empty, then MAX(events.seq)", async (t) => {
  const { state } = await openTempStateDb(t, openStateDb);
  assert.equal(state.storeRev(), 0);
  assert.equal(storeRev(state.db), 0);
  const seen = await state.writeTransaction((/** @type {any} */ tx) => {
    const ins = tx.db.prepare(
      "INSERT INTO events (id, ts, type, actor, data, rendered) VALUES (?, ?, ?, ?, ?, 1)",
    );
    ins.run(
      tx.nextId(),
      tx.nowMs,
      "job.updated",
      "user",
      '{"fields":["title"]}',
    );
    ins.run(
      tx.nextId(),
      tx.nowMs,
      "job.updated",
      "user",
      '{"fields":["rank"]}',
    );
    return tx.storeRev();
  });
  assert.equal(seen, 2);
  assert.equal(state.storeRev(), 2);
});

test("data:DS-4-rev-08 the transaction uses the injected clock and createUlidGenerator", async (t) => {
  const folders = await createTempFolders();
  const clock = createClock("2027-03-03T08:01:12.000Z");
  const idGenerator = createUlidGenerator({
    clock,
    randomBytes: (n) => new Uint8Array(n),
  });
  const state = openStateDb({
    dbPath: stateDbPath(folders.dataDir),
    clock,
    idGenerator,
  });
  t.after(async () => {
    await state.close();
    await folders.cleanup();
  });
  const out = await state.writeTransaction((/** @type {any} */ tx) => ({
    nowMs: tx.nowMs,
    a: tx.nextId(),
    b: tx.nextId(),
  }));
  assert.equal(out.nowMs, Date.parse("2027-03-03T08:01:12.000Z"));
  assert.match(out.a, /^[0-9A-HJKMNP-TV-Z]{26}$/);
  assert.ok(out.a < out.b, "ids are monotonic");
  assert.equal(out.a.slice(0, 10), out.b.slice(0, 10));
  clock.advance(5000);
  const later = await state.writeTransaction(
    (/** @type {any} */ tx) => tx.nowMs,
  );
  assert.equal(later, Date.parse("2027-03-03T08:01:17.000Z"));
});

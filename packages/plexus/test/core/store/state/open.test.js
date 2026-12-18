import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  FORMAT_VERSION,
  openStateDb,
  STATE_TABLES,
  StateDbError,
  stateDbPath,
} from "../../../../src/core/store/state/index.js";
import {
  createClock,
  createIdGenerator,
  createTempFolders,
} from "../../../helpers/index.js";
import { id, openTempStateDb } from "./helpers.js";

const EXPECTED_TABLES = [
  "acks",
  "actions",
  "actions_log",
  "browser_sessions",
  "cursors",
  "deliveries",
  "events",
  "intake_events",
  "intake_items",
  "messages",
  "meta",
  "plugin_state",
  "proposals",
  "ref_cache",
  "reminders",
  "role_leases",
  "schedules",
  "sessions",
  "watch_cache",
  "worktrees",
];

/** @param {any} db */
function tableNames(db) {
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((/** @type {any} */ r) => r.name);
}

test("data:DS-4-open-01 FORMAT_VERSION is 3 and stateDbPath is <data>/.plexus/state.db", () => {
  assert.equal(FORMAT_VERSION, 3);
  assert.equal(
    stateDbPath(path.join("x", "data")),
    path.join("x", "data", ".plexus", "state.db"),
  );
  assert.deepEqual([...STATE_TABLES], EXPECTED_TABLES);
});

test("data:DS-4-open-02 opening creates .plexus/state.db with every state.md section 1 pragma", async (t) => {
  const { state, dbPath } = await openTempStateDb(t, openStateDb);
  assert.ok(fs.existsSync(dbPath));
  assert.deepEqual(state.readPragmas(), {
    journal_mode: "wal",
    synchronous: 1,
    foreign_keys: 1,
    busy_timeout: 5000,
    wal_autocheckpoint: 1000,
    user_version: 3,
  });
  assert.equal(state.readOnly, false);
});

test("data:DS-4-open-03 a new database holds all 19 tables and the check-data columns", async (t) => {
  const { state } = await openTempStateDb(t, openStateDb);
  assert.deepEqual(tableNames(state.db), EXPECTED_TABLES);
  /** @param {string} table */
  const cols = (table) =>
    state.db
      .prepare(`SELECT name FROM pragma_table_info('${table}')`)
      .all()
      .map((/** @type {any} */ r) => r.name);
  assert.ok(!cols("messages").includes("delivery"));
  assert.ok(!cols("messages").includes("resolution"));
  assert.ok(cols("messages").includes("session"));
  assert.ok(cols("sessions").includes("token_sha256"));
  assert.ok(cols("sessions").includes("done_at"));
  assert.ok(!cols("sessions").includes("reviewer_token_sha256"));
  assert.ok(cols("actions").includes("awaiting"));
  for (const table of [
    "sessions",
    "role_leases",
    "intake_items",
    "actions",
    "reminders",
    "proposals",
  ]) {
    assert.ok(cols(table).includes("rev"), `${table} has rev`);
  }
});

test("data:DS-4-open-04 a new database records meta created_at from the injected clock", async (t) => {
  const { state, clock } = await openTempStateDb(t, openStateDb);
  const row = /** @type {any} */ (
    state.db.prepare("SELECT value FROM meta WHERE key = 'created_at'").get()
  );
  assert.equal(row.value, String(clock.nowMs()));
});

test("data:DS-4-open-05 reopening an existing database keeps rows and does not re-run the DDL", async (t) => {
  const folders = await createTempFolders(t);
  const clock = createClock("2027-03-03T08:00:00.000Z");
  const idGenerator = createIdGenerator({ clock });
  const dbPath = stateDbPath(folders.dataDir);

  const first = openStateDb({ dbPath, clock, idGenerator });
  const reminderId = idGenerator.next();
  await first.writeTransaction((/** @type {any} */ tx) => {
    tx.db
      .prepare(
        "INSERT INTO reminders (id, due_at, text, created_at, created_by) VALUES (?, ?, ?, ?, ?)",
      )
      .run(reminderId, tx.nowMs + 1000, "check CI", tx.nowMs, "user");
  });
  await first.close();

  clock.advance(60_000);
  const second = openStateDb({ dbPath, clock, idGenerator });
  try {
    assert.equal(second.readPragmas().user_version, 3);
    assert.equal(second.readPragmas().journal_mode, "wal");
    assert.deepEqual(tableNames(second.db), EXPECTED_TABLES);
    const row = /** @type {any} */ (
      second.db
        .prepare("SELECT text FROM reminders WHERE id = ?")
        .get(reminderId)
    );
    assert.equal(row.text, "check CI");
    const created = /** @type {any} */ (
      second.db.prepare("SELECT value FROM meta WHERE key = 'created_at'").get()
    );
    assert.equal(created.value, String(Date.parse("2027-03-03T08:00:00.000Z")));
  } finally {
    await second.close();
  }
});

test("data:DS-4-open-06 a read-only connection reads but refuses writes and creates nothing", async (t) => {
  const folders = await createTempFolders(t);
  const clock = createClock("2027-03-03T08:00:00.000Z");
  const idGenerator = createIdGenerator({ clock });
  const dbPath = stateDbPath(folders.dataDir);

  assert.throws(
    () => openStateDb({ dbPath, clock, idGenerator, readOnly: true }),
    (/** @type {any} */ err) =>
      err instanceof StateDbError && err.code === "not_found",
  );
  assert.equal(fs.existsSync(path.dirname(dbPath)), false);

  const writer = openStateDb({ dbPath, clock, idGenerator });
  await writer.close();

  const ro = openStateDb({ dbPath, clock, idGenerator, readOnly: true });
  try {
    assert.equal(ro.readOnly, true);
    const pragmas = ro.readPragmas();
    assert.equal(pragmas.user_version, 3);
    assert.equal(pragmas.journal_mode, "wal");
    assert.equal(pragmas.foreign_keys, 1);
    assert.equal(pragmas.busy_timeout, 5000);
    assert.deepEqual(tableNames(ro.db), EXPECTED_TABLES);
    assert.throws(() =>
      ro.db
        .prepare(
          "INSERT INTO meta (key, value) VALUES ('last_backup_dir', 'x')",
        )
        .run(),
    );
    await assert.rejects(
      ro.writeTransaction(() => {}),
      (/** @type {any} */ err) => err instanceof StateDbError,
    );
  } finally {
    await ro.close();
  }
});

test("data:DS-4-open-07 create false refuses a missing database", async (t) => {
  const folders = await createTempFolders(t);
  const clock = createClock();
  const dbPath = stateDbPath(folders.dataDir);
  assert.throws(
    () =>
      openStateDb({
        dbPath,
        clock,
        idGenerator: createIdGenerator({ clock }),
        create: false,
      }),
    (/** @type {any} */ err) =>
      err instanceof StateDbError && err.code === "not_found",
  );
  assert.equal(fs.existsSync(dbPath), false);
});

test("data:DS-4-open-08 a database from a newer format is refused", async (t) => {
  const { state, dbPath, clock, idGenerator } = await openTempStateDb(
    t,
    openStateDb,
  );
  state.db.exec("PRAGMA user_version = 4");
  await state.close();
  assert.throws(
    () => openStateDb({ dbPath, clock, idGenerator }),
    (/** @type {any} */ err) =>
      err instanceof StateDbError && err.details.user_version === 4,
  );
});

test("data:DS-4-open-09 close is idempotent and releases the database files", async (t) => {
  const { state, dbPath } = await openTempStateDb(t, openStateDb);
  await state.writeTransaction((/** @type {any} */ tx) => {
    tx.db
      .prepare(
        "INSERT INTO reminders (id, due_at, text, created_at, created_by) VALUES (?, ?, ?, ?, ?)",
      )
      .run(id(1), 1, "x", 1, "user");
  });
  const reader = state.openReader();
  assert.equal(
    /** @type {any} */ (
      reader.db.prepare("SELECT count(*) AS n FROM reminders").get()
    ).n,
    1,
  );
  await state.close();
  await state.close();
  assert.equal(state.closed, true);
  assert.equal(reader.closed, true);
  await assert.rejects(
    state.writeTransaction(() => {}),
    (/** @type {any} */ err) =>
      err instanceof StateDbError && err.code === "unavailable",
  );
  fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  assert.equal(fs.existsSync(dbPath), false);
});

test("plan:FU-6-1 a database at another user_version is refused with invalid and the three versions (SCR-008)", async (t) => {
  const { state, dbPath, clock, idGenerator } = await openTempStateDb(
    t,
    openStateDb,
  );
  state.db.exec("PRAGMA user_version = 4");
  await state.close();
  assert.throws(
    () => openStateDb({ dbPath, clock, idGenerator }),
    (/** @type {any} */ err) => {
      assert.ok(err instanceof StateDbError);
      assert.equal(err.code, "invalid");
      assert.deepEqual(err.details, {
        format_version: FORMAT_VERSION,
        server_format_version: FORMAT_VERSION,
        user_version: 4,
      });
      return true;
    },
  );
});

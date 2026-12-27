// Step 0005-one-home drops the columns that tracked copies kept in files.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import step from "../../../migrations/0005-one-home.mjs";

const SCHEMA = readFileSync(
  new URL("../../../src/core/store/state/schema.sql", import.meta.url),
  "utf8",
);

/** @param {DatabaseSync} db @param {string} table */
const columns = (db, table) =>
  db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map((c) => c.name);

/** @param {DatabaseSync} db @param {boolean} dryRun */
const apply = (db, dryRun) => step.apply(/** @type {any} */ ({ dryRun, db }));

test("iter:ONE-HOME step 0005 drops both columns, keeps the rows and runs twice", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA);
  const events = columns(db, "events");
  const actions = columns(db, "actions");
  db.exec("ALTER TABLE events ADD COLUMN rendered INTEGER NOT NULL DEFAULT 0");
  db.exec("CREATE INDEX events_unrendered ON events (seq) WHERE rendered = 0");
  db.exec("ALTER TABLE actions ADD COLUMN snapshot_path TEXT");
  db.exec(
    `INSERT INTO events (id, ts, type, actor, data)
     VALUES ('01JQ9C4RXT2M8B5K7Q3W1Z6Y0D', 1, 'job.log', 'user', '{}')`,
  );

  assert.equal((await apply(db, true)).changes.length, 2);
  assert.ok(columns(db, "events").includes("rendered"));

  assert.equal((await apply(db, false)).changes.length, 2);
  assert.deepEqual(columns(db, "events"), events);
  assert.deepEqual(columns(db, "actions"), actions);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM events").get()?.n, 1);
  assert.deepEqual((await apply(db, false)).changes, []);
  db.close();
});

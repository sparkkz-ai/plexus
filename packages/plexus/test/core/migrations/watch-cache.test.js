// Step 0003-watch-cache adds the watch_cache table (data operations.md 1.3).

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import step from "../../../migrations/0003-watch-cache.mjs";

/** @param {DatabaseSync} db */
const hasTable = (db) =>
  Boolean(
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'watch_cache'",
      )
      .get(),
  );

/** @param {DatabaseSync} db @param {boolean} dryRun */
const apply = (db, dryRun) =>
  step.apply(
    /** @type {any} */ ({ dryRun, db, docs: null, config: null, log() {} }),
  );

test("behaviour:MG-04 step 0003-watch-cache creates the table once and keeps other tables", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    db.exec("INSERT INTO meta VALUES ('created_at', '5')");
    assert.deepEqual([step.id, step.from, step.to], ["0003-watch-cache", 2, 3]);

    const dry = await apply(db, true);
    assert.equal(dry.changes.length, 1);
    assert.ok(!hasTable(db), "a dry run writes nothing");

    const first = await apply(db, false);
    assert.equal(first.changes.length, 1);
    assert.ok(hasTable(db));
    assert.equal(
      /** @type {any} */ (db.prepare("SELECT value FROM meta").get()).value,
      "5",
    );
    db.exec(
      "INSERT INTO watch_cache (project, ref, info, seen_at) VALUES ('p', 'jira:issue:A-1', '{}', 1)",
    );
    assert.throws(() =>
      db.exec(
        "INSERT INTO watch_cache (project, ref, info, seen_at) VALUES ('p', 'jira:issue:A-2', 'not json', 1)",
      ),
    );
    assert.throws(() =>
      db.exec(
        "INSERT INTO watch_cache (project, ref, info, seen_at) VALUES ('p', 'jira:issue:A-1', '{}', 2)",
      ),
    );

    const second = await apply(db, false);
    assert.deepEqual(second.changes, []);
    assert.equal(
      /** @type {any} */ (
        db.prepare("SELECT COUNT(*) AS n FROM watch_cache").get()
      ).n,
      1,
    );
  } finally {
    db.close();
  }
});

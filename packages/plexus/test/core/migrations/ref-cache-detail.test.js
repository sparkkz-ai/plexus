// Step 0002-ref-cache-detail adds ref_cache.detail (data operations.md 1.3).

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import step from "../../../migrations/0002-ref-cache-detail.mjs";

const FORMAT_1_REF_CACHE = `CREATE TABLE ref_cache (
  key TEXT PRIMARY KEY, system TEXT NOT NULL, kind TEXT NOT NULL,
  ref_id TEXT NOT NULL, title TEXT, state TEXT, url TEXT, parent TEXT,
  attention TEXT, fetched_at INTEGER NOT NULL, error TEXT
) STRICT`;

/** @param {DatabaseSync} db */
const columns = (db) =>
  /** @type {{ name: string }[]} */ (
    /** @type {unknown} */ (db.prepare("PRAGMA table_info(ref_cache)").all())
  ).map((c) => c.name);

/** @param {DatabaseSync} db @param {boolean} dryRun */
const apply = (db, dryRun) =>
  step.apply(
    /** @type {any} */ ({ dryRun, db, docs: null, config: null, log() {} }),
  );

test("behaviour:MG-04 step 0002-ref-cache-detail adds the column once and keeps rows", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(FORMAT_1_REF_CACHE);
    db.exec(
      "INSERT INTO ref_cache (key, system, kind, ref_id, title, fetched_at) VALUES ('github:pr:o/a#1', 'github', 'pr', 'o/a#1', 'T', 5)",
    );
    assert.deepEqual(
      [step.id, step.from, step.to],
      ["0002-ref-cache-detail", 1, 2],
    );

    const dry = await apply(db, true);
    assert.equal(dry.changes.length, 1);
    assert.ok(!columns(db).includes("detail"), "a dry run writes nothing");

    const first = await apply(db, false);
    assert.equal(first.changes.length, 1);
    assert.ok(columns(db).includes("detail"));
    const row = /** @type {any} */ (
      db.prepare("SELECT title, detail FROM ref_cache").get()
    );
    assert.equal(row.title, "T");
    assert.equal(row.detail, null);
    assert.throws(() => db.exec("UPDATE ref_cache SET detail = 'not json'"));

    const second = await apply(db, false);
    assert.deepEqual(second.changes, []);
  } finally {
    db.close();
  }
});

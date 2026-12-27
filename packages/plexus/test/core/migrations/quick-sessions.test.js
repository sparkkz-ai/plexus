// Step 0004-quick-sessions lets sessions.role be `quick`.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import step from "../../../migrations/0004-quick-sessions.mjs";

const SCHEMA = readFileSync(
  new URL("../../../src/core/store/state/schema.sql", import.meta.url),
  "utf8",
);
const NEW_ROLES = "'worker','poll','quick','reviewer'";
const NEW_JOB = "role NOT IN ('job_orchestrator','quick')";

/** The table as it was before the step. */
const OLD = SCHEMA.replace(NEW_ROLES, "'worker','poll','reviewer'").replace(
  NEW_JOB,
  "role <> 'job_orchestrator'",
);

/** @param {DatabaseSync} db @param {string} id @param {string} role @param {string | null} job */
const add = (db, id, role, job) =>
  db
    .prepare(
      `INSERT INTO sessions (id, role, job, run, name, host, runtime, report_to, credential, token_sha256, state, created_at)
       VALUES (?, ?, ?, ?, 'n', 'h', 'r', 'user', 'agent', ?, 'live', 1)`,
    )
    .run(
      id.padEnd(26, "0"),
      role,
      job,
      role === "worker" ? "1" : null,
      id.padEnd(64, "0"),
    );

/** @param {DatabaseSync} db */
const shape = (db) =>
  db
    .prepare(
      "SELECT type, name, sql FROM sqlite_master WHERE tbl_name = 'sessions' ORDER BY name",
    )
    .all()
    .map((r) => ({
      ...r,
      sql: String(r.sql ?? "")
        .replace(/--.*$/gm, "")
        .replace(/\s+/g, " "),
    }));

test("iter:ASK-1 step 0004 keeps every session in its order, allows quick, and gives the table of a new install", async () => {
  assert.notEqual(OLD, SCHEMA);
  const db = new DatabaseSync(":memory:");
  const fresh = new DatabaseSync(":memory:");
  try {
    db.exec(OLD);
    fresh.exec(SCHEMA);
    add(db, "B", "worker", "a");
    add(db, "A", "orchestrator", null);
    assert.throws(() => add(db, "Q", "quick", "a"));
    const before = db.prepare("SELECT rowid AS n, * FROM sessions").all();
    const run = (/** @type {boolean} */ dryRun) =>
      step.apply(
        /** @type {any} */ ({ dryRun, db, docs: null, config: null, log() {} }),
      );
    assert.equal((await run(true)).changes.length, 1);
    assert.throws(() => add(db, "Q", "quick", "a"), "a dry run writes nothing");
    assert.equal((await run(false)).changes.length, 1);
    assert.deepEqual(
      db.prepare("SELECT rowid AS n, * FROM sessions").all(),
      before,
    );
    add(db, "Q", "quick", "a");
    assert.throws(() => add(db, "R", "quick", null), "a question has a job");
    assert.deepEqual(shape(db), shape(fresh));
    assert.deepEqual((await run(false)).changes, []);
  } finally {
    db.close();
    fresh.close();
  }
});

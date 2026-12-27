// Step 0005-one-home: events no longer wait to be written to files, and
// actions have no snapshot file. Idempotent: a column that is gone stays gone.

/** @type {[string, string][]} */
const COLUMNS = [
  ["events", "rendered"],
  ["actions", "snapshot_path"],
];

export default {
  id: "0005-one-home",
  from: 4,
  to: 5,
  describe: "Drop the columns that tracked copies in files",

  /** @param {import("../src/core/migrations/index.js").StepContext} ctx */
  async apply({ dryRun, db }) {
    /** @type {import("../src/core/migrations/index.js").Change[]} */
    const changes = [];
    for (const [table, column] of COLUMNS) {
      const has = db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .some((c) => c.name === column);
      if (!has) continue;
      changes.push({
        target: `table:${table}`,
        op: "ddl",
        detail: `Drop ${column}`,
      });
      if (dryRun) continue;
      if (column === "rendered") {
        db.exec("DROP INDEX IF EXISTS events_unrendered");
      }
      db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
    }
    return { changes };
  },
};

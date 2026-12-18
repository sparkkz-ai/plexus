// Step 0003-watch-cache: adds the `watch_cache` table, where a project
// refresh stores the refs its tracker watch returned. Idempotent: a database
// that has the table is unchanged.

export default {
  id: "0003-watch-cache",
  from: 2,
  to: 3,
  describe: "Add the watch_cache table for project refresh",

  /** @param {import("../src/core/migrations/index.js").StepContext} ctx */
  async apply({ dryRun, db }) {
    /** @type {import("../src/core/migrations/index.js").Change[]} */
    const changes = [];
    const exists = db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'watch_cache'",
      )
      .get();
    if (!exists) {
      changes.push({
        target: "table:watch_cache",
        op: "ddl",
        detail: "CREATE TABLE",
      });
      if (!dryRun) {
        db.exec(
          `CREATE TABLE watch_cache (
            project   TEXT NOT NULL,
            ref       TEXT NOT NULL,
            info      TEXT NOT NULL CHECK (json_valid(info)),
            seen_at   INTEGER NOT NULL,
            PRIMARY KEY (project, ref)
          ) STRICT`,
        );
      }
    }
    return { changes };
  },
};

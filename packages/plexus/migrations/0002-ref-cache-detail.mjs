// Step 0002-ref-cache-detail: adds `ref_cache.detail`, the JSON of an
// integration's extra `refs.get` fields (a GitHub PR's checks and
// mergeability). Idempotent: a database that has the column is unchanged.

export default {
  id: "0002-ref-cache-detail",
  from: 1,
  to: 2,
  describe: "Add ref_cache.detail for integration extras of refs.get",

  /** @param {import("../src/core/migrations/index.js").StepContext} ctx */
  async apply({ dryRun, db }) {
    /** @type {import("../src/core/migrations/index.js").Change[]} */
    const changes = [];
    const columns = /** @type {{ name: string }[]} */ (
      /** @type {unknown} */ (db.prepare("PRAGMA table_info(ref_cache)").all())
    );
    if (columns.length > 0 && !columns.some((c) => c.name === "detail")) {
      changes.push({
        target: "table:ref_cache",
        op: "ddl",
        detail: "ADD COLUMN detail",
      });
      if (!dryRun) {
        db.exec(
          "ALTER TABLE ref_cache ADD COLUMN detail TEXT CHECK (detail IS NULL OR json_valid(detail))",
        );
      }
    }
    return { changes };
  },
};

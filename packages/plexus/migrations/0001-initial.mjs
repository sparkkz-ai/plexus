// Step 0001-initial: creates format-1 folders (data operations.md 1.3).
// Writes plexus.yaml and both .gitignore files, creates the empty folders
// and runs schema.sql. Idempotent: a second run changes nothing.

import fs from "node:fs/promises";
import path from "node:path";
import { SCHEMA_SQL_PATH } from "../src/core/store/state/index.js";
import { GITIGNORE_LINES } from "../src/core/store/write.js";

const DATA_FOLDERS = ["jobs", "archive", "actions", "journal"];
const CONFIG_FOLDERS = ["config", "custom"];

/**
 * @param {string} file
 * @returns {Promise<string | null>}
 */
async function readOptional(file) {
  try {
    return await fs.readFile(file, "utf8");
  } catch {
    return null;
  }
}

export default {
  id: "0001-initial",
  from: 0,
  to: 1,
  describe: "Create the data and config folders and the state database",

  /** @param {import("../src/core/migrations/index.js").StepContext} ctx */
  async apply({ dryRun, docs, config, db }) {
    /** @type {import("../src/core/migrations/index.js").Change[]} */
    const changes = [];

    if ((await readOptional(path.join(config.root, "plexus.yaml"))) === null) {
      changes.push({ target: "config:plexus.yaml", op: "create" });
      if (!dryRun) {
        await config.write(
          "plexus.yaml",
          "format_version: 1\nmigrations:\n  - 0001-initial\n",
        );
      }
    }

    for (const [folder, lines, prefix] of /** @type {const} */ ([
      [docs, GITIGNORE_LINES.data, "file"],
      [config, GITIGNORE_LINES.config, "config"],
    ])) {
      const old = await readOptional(path.join(folder.root, ".gitignore"));
      const have = new Set((old ?? "").split(/\r?\n/));
      const missing = lines.filter((l) => !have.has(l));
      if (missing.length === 0) continue;
      changes.push({
        target: `${prefix}:.gitignore`,
        op: old === null ? "create" : "update",
        detail: missing.join(", "),
      });
      if (!dryRun) {
        const sep = old && !old.endsWith("\n") ? "\n" : "";
        await folder.write(
          ".gitignore",
          `${old ?? ""}${sep}${missing.join("\n")}\n`,
        );
      }
    }

    for (const [root, names, prefix] of /** @type {const} */ ([
      [docs.root, DATA_FOLDERS, "file"],
      [config.root, CONFIG_FOLDERS, "config"],
    ])) {
      for (const name of names) {
        const dir = path.join(root, name);
        if ((await fs.stat(dir).catch(() => null))?.isDirectory()) continue;
        changes.push({ target: `${prefix}:${name}/`, op: "create" });
        if (!dryRun) await fs.mkdir(dir, { recursive: true });
      }
    }

    const tables = Number(
      db
        .prepare(
          "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
        )
        .get()?.n,
    );
    if (tables === 0) {
      changes.push({ target: "table:*", op: "ddl", detail: "schema.sql" });
      if (!dryRun) {
        // The runner holds a transaction, in which the journal mode cannot
        // change; the server sets WAL when it opens the database.
        const sql = (await fs.readFile(SCHEMA_SQL_PATH, "utf8")).replace(
          /^PRAGMA journal_mode = WAL;$/m,
          "",
        );
        db.exec(sql);
      }
    }

    return { changes };
  },
};

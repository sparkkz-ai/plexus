import path from "node:path";
import {
  createClock,
  createIdGenerator,
  createTempFolders,
} from "../../../helpers/index.js";

/**
 * Opens a fresh state database in a temporary data folder. The database is
 * closed before the folder is removed, so Windows releases its handles.
 *
 * @param {import("node:test").TestContext} t
 * @param {(opts: any) => any} openStateDb
 * @param {Record<string, unknown>} [extra]
 */
export async function openTempStateDb(t, openStateDb, extra = {}) {
  const folders = await createTempFolders();
  const clock = createClock("2027-03-03T08:00:00.000Z");
  const idGenerator = createIdGenerator({ clock });
  const dbPath = path.join(folders.dataDir, ".plexus", "state.db");
  const state = openStateDb({ dbPath, clock, idGenerator, ...extra });
  t.after(async () => {
    await state.close();
    await folders.cleanup();
  });
  return { state, dbPath, clock, idGenerator, folders };
}

/**
 * Check-data style id: 26 characters, Crockford-safe.
 *
 * @param {number} n
 * @returns {string}
 */
export function id(n) {
  return `01JQ${String(n).padStart(22, "0")}`.replace(/[ILOU]/g, "0");
}

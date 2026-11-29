import fs from "node:fs/promises";
import path from "node:path";
import {
  createJournalRenderer,
  createRenderRunner,
} from "../../../src/core/render/index.js";
import { createDocumentStore } from "../../../src/core/store/documents/index.js";
import { openStateDb } from "../../../src/core/store/state/index.js";
import {
  createClock,
  createIdGenerator,
  createTempFolders,
} from "../../helpers/index.js";

/**
 * @typedef {object} Harness
 * @property {import("../../../src/core/store/state/index.js").StateDb} state
 * @property {ReturnType<typeof createDocumentStore>} store
 * @property {ReturnType<typeof createRenderRunner>} runner
 * @property {ReturnType<typeof createClock>} clock
 * @property {ReturnType<typeof createIdGenerator>} idGenerator
 * @property {{ dataDir: string, configDir: string, rootDir: string }} folders
 * @property {string} dbPath
 * @property {(day: string) => string} journalPath
 * @property {(day: string) => Promise<string | null>} readJournal
 * @property {() => Promise<void>} reopen Closes the database and opens it again with a new store and runner, as a restarted server does.
 * @property {() => Promise<void>} close
 */

/**
 * Opens a state database, a document store and a render runner with the
 * journal renderer, in temporary folders. The database is closed before the
 * folders are removed.
 *
 * @param {import("node:test").TestContext} t
 * @param {{ timezone?: string | (() => string), start?: string }} [options]
 * @returns {Promise<Harness>}
 */
export async function openHarness(t, options = {}) {
  const timezone = options.timezone ?? "UTC";
  const folders = await createTempFolders();
  const clock = createClock(options.start ?? "2027-03-03T10:02:00.000Z");
  const idGenerator = createIdGenerator({ clock });
  const dbPath = path.join(folders.dataDir, ".plexus", "state.db");

  /** @type {Harness} */
  const h = /** @type {any} */ ({
    clock,
    idGenerator,
    folders,
    dbPath,
    journalPath: (/** @type {string} */ day) =>
      path.join(folders.dataDir, "journal", `${day}.md`),
  });

  const open = () => {
    h.state = openStateDb({ dbPath, clock, idGenerator });
    h.store = createDocumentStore({
      dataDir: folders.dataDir,
      configDir: folders.configDir,
      clock,
    });
    h.runner = createRenderRunner({
      state: h.state,
      renderers: [
        createJournalRenderer({
          store: h.store,
          dataDir: folders.dataDir,
          timezone,
        }),
      ],
    });
  };
  open();

  h.readJournal = async (day) => {
    try {
      return await fs.readFile(h.journalPath(day), "utf8");
    } catch (err) {
      if (/** @type {any} */ (err)?.code === "ENOENT") return null;
      throw err;
    }
  };
  h.reopen = async () => {
    await h.state.close();
    open();
  };
  let closed = false;
  h.close = async () => {
    if (closed) return;
    closed = true;
    await h.state.close();
    await folders.cleanup();
  };
  t.after(() => h.close());
  return h;
}

/**
 * @param {import("../../../src/core/store/state/index.js").StateDb} state
 * @returns {{ seq: number, id: string, ts: number, type: string, actor: string, job: string | null, run: string | null, session: string | null, data: string, rendered: number }[]}
 */
export function allEventRows(state) {
  return /** @type {any} */ (
    state.db.prepare("SELECT * FROM events ORDER BY seq").all()
  );
}

export const SESSION = "01JQ9C4RXT2M8B5K7Q2N4H6CDE";
export const SESSION_2 = "01JQ9C4RXT2M8B5K7Q9W1Z6Y0D";
export const ACTION = "01JQ9C4RXT5N7Q2M8W0B3D6F9H";
export const ITEM = "01JQ9C4RXT5N7Q2M8W7K4M2P9R";
export const MESSAGE = "01JQ9C4RXT5N7Q2M8W1A2B3C4D";
export const REMINDER = "01JQ9C4RXT5N7Q2M8W5E6F7G8H";
export const PROPOSAL = "01JQ9C4RXT5N7Q2M8W9J0K1M2N";

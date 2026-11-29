import { createCardRenderer, createSessionsRenderer } from "./cards.js";
import { createJournalRenderer } from "./journal.js";
import { createSnapshotRenderer } from "./snapshot.js";

export {
  createCardRenderer,
  createSessionsRenderer,
  ENDED_SESSIONS_SHOWN,
  listedSessions,
  logEntry,
  sessionLine,
} from "./cards.js";
export {
  compactEntries,
  DECISIONS_KEEP,
  DECISIONS_MAX_BYTES,
  ENTRY_DEDUP_WINDOW,
  historyWithEntries,
  LOG_KEEP,
} from "./compaction.js";
export {
  createJournalRenderer,
  JOURNAL_DEDUP_WINDOW,
  journalEntry,
  localDayTime,
} from "./journal.js";
export { createRenderRunner } from "./runner.js";
export {
  createSnapshotRenderer,
  snapshotFrontMatter,
  snapshotPath,
  snapshotText,
} from "./snapshot.js";
export { isoWithOffset } from "./time.js";

/**
 * @typedef {object} CoreRendererOptions
 * @property {import("../store/state/index.js").StateDb} state
 * @property {ReturnType<typeof import("../store/documents/index.js").createDocumentStore>} store
 * @property {string} dataDir
 * @property {string | (() => string)} timezone
 * @property {(job: string) => import("../store/documents/kinds.js").KindOptions | undefined} [kindOptions]
 */

/**
 * Every core renderer, in the order of state.md section 3 step 4: card Log,
 * card and charter Sessions, journal, action snapshots. Pass `list`
 * to `createRenderRunner` wherever a runner is created, since the runner
 * marks an event rendered once every registered renderer has run.
 * @param {CoreRendererOptions} options
 */
export function createCoreRenderers(options) {
  const cards = createCardRenderer(options);
  const sessions = createSessionsRenderer(options);
  const journal = createJournalRenderer(options);
  const snapshots = createSnapshotRenderer(options);
  return {
    cards,
    sessions,
    journal,
    snapshots,
    list: [cards, sessions, journal, snapshots],
  };
}

// The text log lines an event leaves in the data folder: one in the day's
// journal, and one in the Log of the job card it is about.

import path from "node:path";
import { eventText, usesCardLog, usesJournal } from "../events/index.js";
import {
  parseDocument,
  prepareDocument,
  setSection,
} from "../store/documents/index.js";
import { dayTime, localDayTime, zoneGetter } from "../time/index.js";
import {
  compactEntries,
  historyWithEntries,
  LOG_KEEP,
  sectionEntries,
} from "./compaction.js";

const CARD_KIND = "Job card";
const HISTORY_KIND = "History";
const JOURNAL_KIND = "Journal day";

/**
 * @typedef {import("../events/index.js").EventRecord} EventRecord
 * @typedef {import("../store/documents/kinds.js").KindOptions} KindOptions
 *
 * @typedef {object} LogsOptions
 * @property {ReturnType<typeof import("../store/documents/index.js").createDocumentStore>} store
 * @property {import("../store/state/index.js").StateDb} state
 * @property {string} dataDir
 * @property {string | (() => string)} timezone The `timezone` setting, or a getter read at each write.
 * @property {(job: string) => KindOptions | undefined} [kindOptions] The job's resolved job type, for its sections.
 * @property {(message: string, error: unknown) => void} log Server log.
 */

/**
 * The card Log entry of an event: `- <date> <HH:MM> <text>`.
 * @param {EventRecord} event
 * @param {string} timezone
 */
export function logEntry(event, timezone) {
  return `- ${dayTime(event.ts, timezone)} ${eventText(event)}`;
}

/**
 * The journal entry of an event: `- <HH:MM> <subject>: <text>`, where the
 * subject is the event's job id or `plexus`.
 * @param {EventRecord} event
 * @param {string} timezone
 * @returns {{ day: string, line: string }}
 */
export function journalEntry(event, timezone) {
  const { day, time } = localDayTime(event.ts, timezone);
  const subject = String(event.job ?? "plexus").replace(/\r\n|\r|\n/g, " ");
  return { day, line: `- ${time} ${subject}: ${eventText(event)}` };
}

/**
 * @template T
 * @param {Map<string, T[]>} map
 * @param {string} key
 * @param {T} value
 */
function push(map, key, value) {
  map.set(key, [...(map.get(key) ?? []), value]);
}

/** @param {LogsOptions} options */
export function createLogs(options) {
  const { store, state, dataDir } = options;
  const zone = zoneGetter(options.timezone);

  /**
   * The job an event is about: its own `job`, or that of its session.
   * @param {EventRecord} event
   * @returns {string | null}
   */
  function jobOf(event) {
    const job =
      event.job ??
      event.data?.job ??
      (event.session
        ? /** @type {any} */ (
            state.db
              .prepare("SELECT job FROM sessions WHERE id = ?")
              .get(event.session)
          )?.job
        : null);
    return typeof job === "string" && job !== "" ? job : null;
  }

  /**
   * @param {string} day
   * @param {string[]} lines
   */
  async function appendJournal(day, lines) {
    const file = path.join(dataDir, "journal", `${day}.md`);
    const text = (await store.read(file))?.text
      .replace(/\r\n?/g, "\n")
      .replace(/^\uFEFF/, "");
    const head = text?.trim() ? text.replace(/\n?$/, "\n") : `# ${day}\n\n`;
    await store.write(file, `${head}${lines.join("\n")}\n`, JOURNAL_KIND);
  }

  /**
   * Appends lines to the Log of a job's card and moves the oldest beyond
   * `LOG_KEEP` to `history.md`. The new card is checked before `history.md`
   * is written, so a card no write can pass leaves both files alone. A job
   * without a live card is skipped.
   * @param {string} job
   * @param {string[]} lines
   */
  async function appendCardLog(job, lines) {
    const cardPath = path.join(dataDir, "jobs", job, "job.md");
    const card = await store.read(cardPath);
    if (!card) return;
    const kindOptions = options.kindOptions?.(job);
    const { kept, moved } = compactEntries(
      [
        ...sectionEntries(
          parseDocument(card.text, CARD_KIND, kindOptions),
          "Log",
        ),
        ...lines,
      ],
      { keep: LOG_KEEP },
    );
    const next = prepareDocument(
      setSection(card.text, CARD_KIND, "Log", kept.join("\n"), kindOptions),
      CARD_KIND,
      kindOptions,
    );
    if (moved.length > 0) {
      const historyPath = path.join(dataDir, "jobs", job, "history.md");
      const history = (await store.read(historyPath))?.text ?? null;
      await store.write(
        historyPath,
        historyWithEntries(history, job, "Log", moved, kindOptions),
        HISTORY_KIND,
        { kindOptions },
      );
    }
    await store.write(cardPath, next, CARD_KIND, { kindOptions });
  }

  return {
    /**
     * Writes the log lines of events that have just been committed. Never
     * throws: the events are the record, so a file that cannot take a line
     * (a card broken by hand) misses it, and the server log says so.
     * @param {EventRecord[]} events
     */
    async append(events) {
      const timezone = zone();
      /** @type {Map<string, string[]>} */
      const days = new Map();
      /** @type {Map<string, string[]>} */
      const cards = new Map();
      for (const event of events) {
        if (usesJournal(event)) {
          const { day, line } = journalEntry(event, timezone);
          push(days, day, line);
        }
        const job = usesCardLog(event) ? jobOf(event) : null;
        if (job) push(cards, job, logEntry(event, timezone));
      }
      /** @param {string} name @param {() => Promise<void>} write */
      const attempt = (name, write) =>
        write().catch((err) =>
          options.log(
            `writing to ${name} failed: ${err instanceof Error ? err.message : String(err)}`,
            err,
          ),
        );
      for (const [day, lines] of days) {
        await attempt(`journal ${day}`, () => appendJournal(day, lines));
      }
      for (const [job, lines] of cards) {
        await attempt(`the log of ${job}`, () => appendCardLog(job, lines));
      }
    },
  };
}

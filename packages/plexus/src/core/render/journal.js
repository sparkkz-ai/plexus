import path from "node:path";
import { eventText, usesJournal } from "../events/index.js";

/**
 * Number of trailing entries of a target a renderer compares a new entry
 * line against (state.md section 3), so re-rendering is idempotent.
 */
export const JOURNAL_DEDUP_WINDOW = 20;

const JOURNAL_KIND = "Journal day";

/** @type {Map<string, Intl.DateTimeFormat>} */
const formatters = new Map();

/**
 * @param {string} timezone An IANA name or `system`.
 * @returns {Intl.DateTimeFormat}
 */
function formatter(timezone) {
  let f = formatters.get(timezone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone === "system" ? undefined : timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(timezone, f);
  }
  return f;
}

/**
 * The local date and time of an instant in a zone (documents.md 1.1).
 * @param {number} ts Epoch milliseconds.
 * @param {string} timezone An IANA name or `system`.
 * @returns {{ day: string, time: string }} `YYYY-MM-DD` and `HH:MM`.
 */
export function localDayTime(ts, timezone) {
  /** @type {Record<string, string>} */
  const p = {};
  for (const part of formatter(timezone).formatToParts(new Date(ts))) {
    p[part.type] = part.value;
  }
  return {
    day: `${p.year}-${p.month}-${p.day}`,
    time: `${p.hour}:${p.minute}`,
  };
}

/**
 * The journal entry of an event: `- <HH:MM> <subject>: <text>`, where the
 * subject is the event's job id or `plexus` (documents.md section 10).
 * @param {import("../events/index.js").EventRecord} event
 * @param {string} timezone
 * @returns {{ day: string, line: string }}
 */
export function journalEntry(event, timezone) {
  const { day, time } = localDayTime(event.ts, timezone);
  const subject = event.job ?? "plexus";
  return { day, line: `- ${time} ${subject}: ${eventText(event)}` };
}

/**
 * First lines of the entries in a journal day's text (documents.md 1.4).
 * Lines that are not entries, such as the preamble, are ignored.
 * @param {string} text
 * @returns {string[]}
 */
function entryLines(text) {
  return text.split("\n").filter((l) => l.startsWith("- "));
}

/**
 * @typedef {object} JournalRendererOptions
 * @property {ReturnType<typeof import("../store/documents/index.js").createDocumentStore>} store
 * @property {string} dataDir
 * @property {string | (() => string)} timezone The `timezone` setting, or a getter read at each render.
 */

/**
 * The journal renderer: appends one entry per event with `journal: yes` to
 * `journal/<yyyy-mm-dd>.md` in the data folder, the day in `timezone`.
 * @param {JournalRendererOptions} options
 * @returns {import("./runner.js").Renderer}
 */
export function createJournalRenderer(options) {
  const { store, dataDir } = options;
  const zone = () =>
    typeof options.timezone === "function"
      ? options.timezone()
      : options.timezone;

  return {
    name: "journal",
    applies: usesJournal,
    async render(events) {
      const timezone = zone();
      /** @type {Map<string, string[]>} */
      const byDay = new Map();
      for (const event of events) {
        const { day, line } = journalEntry(event, timezone);
        const lines = byDay.get(day) ?? [];
        lines.push(line);
        byDay.set(day, lines);
      }
      for (const [day, lines] of byDay) {
        await appendDay(day, lines);
      }
    },
  };

  /**
   * @param {string} day
   * @param {string[]} lines
   */
  async function appendDay(day, lines) {
    const file = path.join(dataDir, "journal", `${day}.md`);
    const current = await store.read(file);
    const existing = current
      ? current.text.replace(/\r\n?/g, "\n").replace(/^\uFEFF/, "")
      : null;
    const recent = existing ? entryLines(existing) : [];
    /** @type {string[]} */
    const added = [];
    for (const line of lines) {
      const window = recent.slice(-JOURNAL_DEDUP_WINDOW);
      if (window.includes(line)) continue;
      recent.push(line);
      added.push(line);
    }
    if (added.length === 0) return;
    let head;
    if (existing === null || existing.trim() === "") {
      head = `# ${day}\n\n`;
    } else {
      head = existing.endsWith("\n") ? existing : `${existing}\n`;
    }
    const text = `${head}${added.join("\n")}\n`;
    await store.write(file, text, JOURNAL_KIND, {
      expectRev: current?.rev ?? null,
    });
  }
}

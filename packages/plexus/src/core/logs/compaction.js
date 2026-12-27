import {
  parseDocument,
  parseEntries,
  setSection,
} from "../store/documents/index.js";

/** Entries the card Log keeps (documents.md 1.5; decision S7). */
export const LOG_KEEP = 10;
/** Entries and body bytes the card Decisions section keeps. */
export const DECISIONS_KEEP = 20;
export const DECISIONS_MAX_BYTES = 4096;

const HISTORY_KIND = "History";

/**
 * Compaction steps 1 to 3 (documents.md section 4): while the entries exceed
 * `keep`, or their body exceeds `maxBytes` and more than one remains, the
 * oldest moves to `moved`.
 * @param {string[]} entries Oldest first.
 * @param {{ keep: number, maxBytes?: number }} limits
 * @returns {{ kept: string[], moved: string[] }}
 */
export function compactEntries(entries, limits) {
  const kept = [...entries];
  /** @type {string[]} */
  const moved = [];
  const over = () =>
    limits.maxBytes !== undefined &&
    kept.length > 1 &&
    Buffer.byteLength(kept.join("\n"), "utf8") > limits.maxBytes;
  while (kept.length > limits.keep || over()) {
    moved.push(/** @type {string} */ (kept.shift()));
  }
  return { kept, moved };
}

/**
 * The entries of one section of a parsed document.
 * @param {import("../store/documents/parse.js").ParsedDocument | null} doc
 * @param {string} name
 * @returns {string[]}
 */
export function sectionEntries(doc, name) {
  const section = doc?.sections.find((s) => s.name === name);
  return section ? parseEntries(section.body) : [];
}

/**
 * `history.md` with `entries` appended to `section`, starting the file with
 * `# History: <job>` when absent.
 * @param {string | null} text Current history.md, or null when absent.
 * @param {string} job
 * @param {string} section
 * @param {string[]} entries
 * @param {import("../store/documents/kinds.js").KindOptions} [kindOptions]
 * @returns {string} The new text.
 */
export function historyWithEntries(text, job, section, entries, kindOptions) {
  const current = text ?? `# History: ${job}\n`;
  const doc = parseDocument(current, HISTORY_KIND, kindOptions);
  return setSection(
    current,
    HISTORY_KIND,
    section,
    [...sectionEntries(doc, section), ...entries].join("\n"),
    kindOptions,
  );
}

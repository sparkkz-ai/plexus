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

/**
 * Number of trailing entries of a target a renderer compares a new entry
 * line against (state.md section 3), so re-rendering is idempotent.
 */
export const ENTRY_DEDUP_WINDOW = 20;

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

/** @param {string} entry */
export function firstLine(entry) {
  const nl = entry.indexOf("\n");
  return nl === -1 ? entry : entry.slice(0, nl);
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
 * Entries of `candidates` whose first line is not among the last
 * ENTRY_DEDUP_WINDOW entries of `existing` plus those already accepted.
 * @param {string[]} existing
 * @param {string[]} candidates
 * @returns {string[]}
 */
export function newEntries(existing, candidates) {
  const seen = existing.map(firstLine);
  /** @type {string[]} */
  const added = [];
  for (const entry of candidates) {
    const line = firstLine(entry);
    if (seen.slice(-ENTRY_DEDUP_WINDOW).includes(line)) continue;
    seen.push(line);
    added.push(entry);
  }
  return added;
}

/**
 * Compaction step 4: `history.md` with `entries` appended to `section`,
 * creating the file with preamble `# History: <job>` and the section when
 * absent. Entries already among the section's last 20 are skipped, so a
 * re-render after a crash between the two writes moves nothing twice.
 * @param {string | null} text Current history.md, or null when absent.
 * @param {string} job
 * @param {string} section
 * @param {string[]} entries
 * @param {import("../store/documents/kinds.js").KindOptions} [kindOptions]
 * @returns {string | null} The new text, or null when nothing changes.
 */
export function historyWithEntries(text, job, section, entries, kindOptions) {
  const current = text ?? `# History: ${job}\n`;
  const doc = parseDocument(current, HISTORY_KIND, kindOptions);
  const existing = sectionEntries(doc, section);
  const added = newEntries(existing, entries);
  if (added.length === 0) return null;
  return setSection(
    current,
    HISTORY_KIND,
    section,
    [...existing, ...added].join("\n"),
    kindOptions,
  );
}

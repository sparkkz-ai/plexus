import { typeSections } from "./kinds.js";
import { DocumentError, parseEntries } from "./parse.js";

/**
 * @typedef {import("./parse.js").ParsedDocument} ParsedDocument
 * @typedef {import("./kinds.js").KindOptions} KindOptions
 */

const KIB = 1024;

/** Whole-file limits in bytes (documents.md 1.5). @type {Record<string, number>} */
export const FILE_LIMITS = {
  "Job card": 64 * KIB,
  Brief: 64 * KIB,
  Report: 128 * KIB,
  Handover: 32 * KIB,
  Profile: 16 * KIB,
};

export const TITLE_LIMIT = 120;
export const DECISION_ENTRY_LIMIT = 1000;
export const LOG_TEXT_LIMIT = 300;
export const TYPE_REPLACE_DEFAULT_LIMIT = 4000;

/** @param {string} text */
const chars = (text) => [...text].length;

/**
 * @param {string} what
 * @param {string} text
 * @param {number} limit
 * @param {boolean} oneLine
 */
function checkText(what, text, limit, oneLine) {
  if (oneLine && text.includes("\n")) {
    throw new DocumentError(`${what} must be one line`, "documents.md 1.5");
  }
  const n = chars(text);
  if (n > limit) {
    throw new DocumentError(
      `${what} has ${n} characters; the limit is ${limit}`,
      "documents.md 1.5",
    );
  }
}

/**
 * Checks the text given to `job.log`: one line, 300 characters.
 * @param {string} text
 */
export function checkLogText(text) {
  checkText("log text", text, LOG_TEXT_LIMIT, true);
}

/**
 * Section limits for a kind: name to [characters, one line].
 * @param {string} kind
 * @param {KindOptions} [options]
 * @returns {Map<string, [number, boolean]>}
 */
function sectionLimits(kind, options) {
  /** @type {Map<string, [number, boolean]>} */
  const limits = new Map();
  if (kind === "Job card") {
    limits.set("Card", [160, true]);
    limits.set("Summary", [2000, false]);
    limits.set("Where I am", [4000, false]);
    limits.set("Next steps", [4000, false]);
    for (const s of typeSections(options)) {
      if (s.mode === "replace") {
        limits.set(s.name, [s.limit ?? TYPE_REPLACE_DEFAULT_LIMIT, false]);
      }
    }
  } else if (kind === "Charter") {
    limits.set("Instructions", [8000, false]);
    limits.set("Current state", [4000, false]);
  }
  return limits;
}

/**
 * Enforces the limits of documents.md 1.5 whose excess is `invalid`.
 * Compacted limits (Decisions count and bytes, Log, append sections) are not
 * checked here.
 * @param {string} text Text to be written.
 * @param {ParsedDocument} doc The same text, parsed.
 * @param {string} kind
 * @param {KindOptions} [options]
 */
export function checkLimits(text, doc, kind, options) {
  const fileLimit = FILE_LIMITS[kind];
  if (fileLimit !== undefined) {
    const size = Buffer.byteLength(text, "utf8");
    if (size > fileLimit) {
      throw new DocumentError(
        `${kind} is ${size} bytes; the limit is ${fileLimit}`,
        "documents.md 1.5",
      );
    }
  }
  const title = doc.frontMatter?.title;
  if (typeof title === "string") {
    checkText("title", title, TITLE_LIMIT, true);
  }
  const limits = sectionLimits(kind, options);
  for (const section of doc.sections) {
    const limit = limits.get(section.name);
    if (limit) checkText(section.name, section.body, limit[0], limit[1]);
  }
  if (kind === "Job card") {
    const decisions = doc.sections.find((s) => s.name === "Decisions");
    for (const entry of parseEntries(decisions?.body ?? "")) {
      const text = entry.replace(/^- \d{4}-\d{2}-\d{2} /, "");
      checkText("decision entry", text, DECISION_ENTRY_LIMIT, true);
    }
  }
}

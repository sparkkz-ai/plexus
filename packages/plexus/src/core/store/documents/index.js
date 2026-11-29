import fs from "node:fs/promises";
import { checkLimits } from "./limits.js";
import { normaliseText, parseDocument } from "./parse.js";
import { renderDocument } from "./render.js";

export { KINDS } from "./kinds.js";
export {
  checkLimits,
  checkLogText,
  DECISION_ENTRY_LIMIT,
  FILE_LIMITS,
  LOG_TEXT_LIMIT,
  TITLE_LIMIT,
} from "./limits.js";
export {
  DocumentError,
  normaliseBody,
  normaliseText,
  parseDocument,
  parseEntries,
} from "./parse.js";
export { renderDocument, serialiseFrontMatter, setSection } from "./render.js";

/**
 * Prepares the bytes the server writes: LF line endings, no byte-order mark,
 * exactly one final newline (documents.md 1.1).
 * @param {string | import("./parse.js").ParsedDocument} content
 * @param {string} kind
 * @param {import("./kinds.js").KindOptions} [options]
 * @returns {string}
 */
export function prepareDocument(content, kind, options) {
  const rendered =
    typeof content === "string" ? content : renderDocument(content, kind);
  const text = normaliseText(rendered).replace(/\n*$/, "\n");
  const doc = parseDocument(text, kind, options);
  checkLimits(text, doc, kind, options);
  return text;
}

/**
 * Validates and writes a document. A document that breaks the grammar,
 * its schema or a limit fails with `invalid` and the file is not touched.
 * Atomic replacement belongs to the document store (DS-3b).
 * @param {string} filePath
 * @param {string | import("./parse.js").ParsedDocument} content
 * @param {string} kind
 * @param {import("./kinds.js").KindOptions} [options]
 * @returns {Promise<string>} The text written.
 */
export async function writeDocument(filePath, content, kind, options) {
  const text = prepareDocument(content, kind, options);
  await fs.writeFile(filePath, text, "utf8");
  return text;
}

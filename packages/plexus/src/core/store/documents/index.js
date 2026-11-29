import { atomicWrite, prepareDocument } from "./store.js";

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
export {
  atomicWrite,
  createDocumentStore,
  documentRev,
  prepareDocument,
  StoreError,
} from "./store.js";

/**
 * Validates and writes a document atomically. A document that breaks the
 * grammar, its schema or a limit fails with `invalid` and the file is not
 * touched.
 *
 * Low level, for tests and tools only: it runs no zone or symbolic link
 * check, so the server must never use it. Every server write goes through
 * `createDocumentStore`.
 * @param {string} filePath
 * @param {string | import("./parse.js").ParsedDocument} content
 * @param {string} kind
 * @param {import("./kinds.js").KindOptions} [options]
 * @returns {Promise<string>} The text written.
 */
export async function writeDocument(filePath, content, kind, options) {
  const text = prepareDocument(content, kind, options);
  await atomicWrite(filePath, text);
  return text;
}

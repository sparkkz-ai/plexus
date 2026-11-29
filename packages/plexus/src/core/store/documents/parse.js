import YAML from "yaml";
import { validate } from "../../schemas/index.js";
import { entryListSections, kindSpec, REPORT_SECTIONS } from "./kinds.js";

/**
 * @typedef {import("./kinds.js").KindOptions} KindOptions
 *
 * @typedef {object} Section
 * @property {string} name
 * @property {string} body Normalised body (documents.md 1.3 rule 6).
 *
 * @typedef {object} ParsedDocument
 * @property {Record<string, unknown> | null} frontMatter
 * @property {string} preamble Text before the first heading line, as written.
 * @property {Section[]} sections
 *
 * @typedef {object} RawSection
 * @property {string} name
 * @property {number} start Offset of the heading line within the body.
 * @property {number} end Offset just past the section (next heading or end).
 * @property {string} raw Text after the heading line up to `end`.
 */

/** Error with API code `invalid`. */
export class DocumentError extends Error {
  /**
   * @param {string} message
   * @param {string} rule Spec rule broken, e.g. "documents.md 1.3 rule 5".
   */
  constructor(message, rule) {
    super(message);
    this.name = "DocumentError";
    this.code = "invalid";
    this.rule = rule;
  }
}

/**
 * Removes a leading byte-order mark and converts CRLF and CR to LF.
 * @param {string} text
 */
export function normaliseText(text) {
  const noBom = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return noBom.replace(/\r\n?/g, "\n");
}

const HEADING = /^## +(\S.*?)\s*$/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const FENCE_CLOSE = /^ *(`{3,}|~{3,}) *$/;
const BLANK = /^[ \t]*$/;

/**
 * Removes leading and trailing blank lines.
 * @param {string} text
 */
export function normaliseBody(text) {
  const lines = text.split("\n");
  let from = 0;
  let to = lines.length;
  while (from < to && BLANK.test(lines[from])) from++;
  while (to > from && BLANK.test(lines[to - 1])) to--;
  return lines.slice(from, to).join("\n");
}

/**
 * Splits normalised text into the front matter block and the body.
 * @param {string} text Normalised text.
 * @param {string} kind
 * @returns {{ frontMatter: Record<string, unknown> | null, bodyStart: number }}
 */
export function splitFrontMatter(text, kind) {
  const spec = kindSpec(kind);
  if (spec.frontMatter === "none") return { frontMatter: null, bodyStart: 0 };
  if (!(text.startsWith("---\n") || text === "---")) {
    if (spec.frontMatter === "required") {
      throw new DocumentError(
        `${kind} requires front matter`,
        "documents.md 1.2",
      );
    }
    return { frontMatter: {}, bodyStart: 0 };
  }
  let pos = 4;
  let close = -1;
  while (pos <= text.length) {
    const nl = text.indexOf("\n", pos);
    const lineEnd = nl === -1 ? text.length : nl;
    if (text.slice(pos, lineEnd) === "---") {
      close = pos;
      break;
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  if (close === -1) {
    throw new DocumentError("front matter is not closed", "documents.md 1.2");
  }
  const yamlText = text.slice(4, close);
  const bodyStart = Math.min(close + 4, text.length);
  const doc = YAML.parseDocument(yamlText, { version: "1.2" });
  if (doc.errors.length > 0) {
    throw new DocumentError(
      `front matter: ${doc.errors[0].message}`,
      "documents.md 1.2",
    );
  }
  if (!YAML.isMap(doc.contents)) {
    throw new DocumentError(
      "front matter must be a mapping",
      "documents.md 1.2",
    );
  }
  const value = /** @type {Record<string, unknown>} */ (doc.toJS());
  if (spec.schema) {
    const result = validate(spec.schema, value);
    if (!result.ok) {
      const e = result.errors[0];
      throw new DocumentError(
        `front matter ${e.pointer || "/"}: ${e.message}`,
        `schema ${spec.schema}`,
      );
    }
  }
  return { frontMatter: value, bodyStart };
}

/**
 * Finds heading lines outside fences (documents.md 1.3 rules 1 to 4).
 * @param {string} body
 * @returns {{ preambleEnd: number, sections: RawSection[] }}
 */
export function scanSections(body) {
  /** @type {RawSection[]} */
  const sections = [];
  /** @type {{ char: string, len: number } | null} */
  let fence = null;
  let pos = 0;
  /** @type {{ name: string, start: number, contentStart: number } | null} */
  let open = null;
  const finish = (/** @type {number} */ end) => {
    if (open) {
      sections.push({
        name: open.name,
        start: open.start,
        end,
        raw: body.slice(open.contentStart, end),
      });
    }
  };
  while (pos < body.length) {
    const nl = body.indexOf("\n", pos);
    const next = nl === -1 ? body.length : nl + 1;
    const line = body.slice(pos, nl === -1 ? body.length : nl);
    if (fence) {
      const m = FENCE_CLOSE.exec(line);
      if (m && m[1][0] === fence.char && m[1].length >= fence.len) {
        fence = null;
      }
    } else {
      const f = FENCE_OPEN.exec(line);
      const h = f ? null : HEADING.exec(line);
      if (f) {
        fence = { char: f[1][0], len: f[1].length };
      } else if (h) {
        finish(pos);
        open = {
          name: h[1].replace(/ +#+$/, ""),
          start: pos,
          contentStart: next,
        };
      }
    }
    pos = next;
  }
  finish(body.length);
  const preambleEnd = sections.length > 0 ? sections[0].start : body.length;
  return { preambleEnd, sections };
}

/**
 * Parses an entry-list section body (documents.md 1.4).
 * @param {string} body Normalised body.
 * @returns {string[]} Entries, each with its continuation lines.
 */
export function parseEntries(body) {
  if (body === "") return [];
  const lines = body.split("\n");
  /** @type {string[][]} */
  const entries = [];
  let i = 0;
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("- ")) {
      entries.push([line]);
      continue;
    }
    const current = entries[entries.length - 1];
    if (!current) break;
    if (line.startsWith("  ")) {
      current.push(line);
      continue;
    }
    if (line === "") {
      let j = i;
      while (j < lines.length && lines[j] === "") j++;
      if (j < lines.length && lines[j].startsWith("  ")) {
        current.push(...lines.slice(i, j));
        i = j - 1;
        continue;
      }
    }
    break;
  }
  if (i < lines.length) {
    throw new DocumentError(
      `text after the entry list: ${lines[i].slice(0, 40)}`,
      "documents.md 1.4",
    );
  }
  return entries.map((e) => e.join("\n"));
}

/**
 * @param {ParsedDocument} doc
 * @param {string} kind
 * @param {KindOptions} [options]
 */
function checkKindRules(doc, kind, options) {
  const names = doc.sections.map((s) => s.name);
  const lists = new Set(entryListSections(kind, options));
  for (const section of doc.sections) {
    if (lists.has(section.name)) parseEntries(section.body);
  }
  if (kind === "Brief" && !names.includes("Goal")) {
    throw new DocumentError("brief has no Goal section", "documents.md 6.1");
  }
  if (kind === "Report") {
    REPORT_SECTIONS.forEach((name, i) => {
      if (names[i] !== name) {
        throw new DocumentError(
          `report section ${i + 1} must be ${name}`,
          "documents.md 6.2",
        );
      }
      if (doc.sections[i].body === "") {
        throw new DocumentError(
          `report section ${name} is empty`,
          "documents.md 6.2",
        );
      }
    });
    const first = (doc.sections[0].body.split(/\s/, 1)[0] ?? "")
      .toLowerCase()
      .replace(/[:.]$/, "");
    if (first !== doc.frontMatter?.result) {
      throw new DocumentError(
        "first word of Result does not match result",
        "documents.md 6.2",
      );
    }
  }
}

/**
 * Parses a document of a kind in documents.md section 2.
 * @param {string} text Text as read from disk.
 * @param {string} kind
 * @param {KindOptions} [options]
 * @returns {ParsedDocument}
 */
export function parseDocument(text, kind, options) {
  const spec = kindSpec(kind);
  const normalised = normaliseText(text);
  const { frontMatter, bodyStart } = splitFrontMatter(normalised, kind);
  const body = normalised.slice(bodyStart);
  if (!spec.sections) return { frontMatter, preamble: body, sections: [] };
  const scan = scanSections(body);
  const seen = new Set();
  /** @type {Section[]} */
  const sections = [];
  for (const raw of scan.sections) {
    if (seen.has(raw.name)) {
      throw new DocumentError(
        `duplicate section ${raw.name}`,
        "documents.md 1.3 rule 5",
      );
    }
    seen.add(raw.name);
    sections.push({ name: raw.name, body: normaliseBody(raw.raw) });
  }
  const doc = {
    frontMatter,
    preamble: body.slice(0, scan.preambleEnd),
    sections,
  };
  checkKindRules(doc, kind, options);
  return doc;
}

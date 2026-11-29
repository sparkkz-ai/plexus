import { sha256Hex } from "../jcs/index.js";

/**
 * Section model of layers.md 2.1. It differs from the document grammar of
 * documents.md 1.3, so the store's scanner is not reused.
 *
 * @typedef {object} ResourceSection
 * @property {string} heading Text captured by `^## (.+?)\s*$` without a
 *   closing `#` sequence, or a setext heading's trimmed text.
 * @property {string} line The heading line as written, with its newline; for
 *   a setext heading, the text line and its underline.
 * @property {string} content Text after the heading line up to the next section.
 *
 * @typedef {object} ParsedResource
 * @property {string} frontMatter The front matter block with its `---` lines, or "".
 * @property {string} preamble Text between the front matter and the first section.
 * @property {ResourceSection[]} sections
 */

const HEADING = /^## (.+?)\s*$/;
const CLOSING = /[ \t]+#+$/;
const SETEXT_2 = /^ {0,3}-+[ \t]*$/;
// Lines that cannot be the text of a setext heading: blank, indented code,
// ATX headings, list items, block quotes and thematic breaks.
const NOT_SETEXT_TEXT =
  /^(?:[ \t]*$| {4}|\t| {0,3}(?:#{1,6}(?:[ \t]|$)|[-*+][ \t]|\d{1,9}[.)][ \t]|>|(?:[-*_][ \t]*){3,}$))/;

/**
 * Case-folds a heading and collapses its white space, for the L4
 * comparison (layers.md 3).
 * @param {string} heading
 */
export function normaliseHeading(heading) {
  return heading.trim().replace(/\s+/g, " ").toLowerCase();
}
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const BLANK = /^[ \t]*$/;

/**
 * Converts CRLF and CR line endings to LF.
 * @param {string} text
 */
export function normaliseLineEndings(text) {
  return text.replace(/\r\n?/g, "\n");
}

/**
 * SHA-256 of a resource as UTF-8 with LF endings, front matter included
 * (layers.md 2.3).
 * @param {string} text
 */
export function resourceSha256(text) {
  return sha256Hex(Buffer.from(normaliseLineEndings(text), "utf8"));
}

/**
 * Splits the front matter block from normalised text.
 * @param {string} text
 * @returns {{ frontMatter: string, rest: string }}
 */
export function splitFrontMatter(text) {
  if (!text.startsWith("---\n")) return { frontMatter: "", rest: text };
  let pos = 4;
  while (pos <= text.length) {
    const nl = text.indexOf("\n", pos);
    const end = nl === -1 ? text.length : nl;
    if (text.slice(pos, end) === "---") {
      const close = nl === -1 ? text.length : nl + 1;
      return { frontMatter: text.slice(0, close), rest: text.slice(close) };
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  return { frontMatter: "", rest: text };
}

/**
 * Parses a Markdown resource into front matter, preamble and sections.
 * @param {string} text
 * @returns {ParsedResource}
 */
export function parseResource(text) {
  const { frontMatter, rest } = splitFrontMatter(normaliseLineEndings(text));
  /** @type {ResourceSection[]} */
  const sections = [];
  /** @type {{ char: string, len: number } | null} */
  let fence = null;
  let preamble = "";
  /** @type {ResourceSection | null} */
  let current = null;
  // The previous line when it is paragraph text that a setext underline
  // would make a heading.
  /** @type {{ line: string, raw: string } | null} */
  let para = null;
  let pos = 0;
  while (pos < rest.length) {
    const nl = rest.indexOf("\n", pos);
    const next = nl === -1 ? rest.length : nl + 1;
    const line = rest.slice(pos, nl === -1 ? rest.length : nl);
    const raw = rest.slice(pos, next);
    const previous = para;
    para = null;
    /** @type {{ heading: string, line: string } | null} */
    let heading = null;
    if (fence) {
      const m = FENCE_CLOSE.exec(line);
      if (m && m[1][0] === fence.char && m[1].length >= fence.len) fence = null;
    } else {
      const f = FENCE_OPEN.exec(line);
      const atx = f ? null : HEADING.exec(line);
      if (f) {
        fence = { char: f[1][0], len: f[1].length };
      } else if (atx) {
        heading = { heading: atx[1].replace(CLOSING, ""), line: raw };
      } else if (previous && SETEXT_2.test(line)) {
        // The text line was already added; it moves into the heading.
        if (current)
          current.content = current.content.slice(0, -previous.raw.length);
        else preamble = preamble.slice(0, -previous.raw.length);
        heading = { heading: previous.line.trim(), line: previous.raw + raw };
      } else if (!NOT_SETEXT_TEXT.test(line)) {
        para = { line, raw };
      }
    }
    if (heading) {
      current = { ...heading, content: "" };
      sections.push(current);
    } else if (current) {
      current.content += raw;
    } else {
      preamble += raw;
    }
    pos = next;
  }
  return { frontMatter, preamble, sections };
}

/**
 * @param {ParsedResource} parsed
 * @returns {string}
 */
export function renderResource(parsed) {
  return (
    parsed.frontMatter +
    parsed.preamble +
    parsed.sections.map((s) => s.line + s.content).join("")
  );
}

/**
 * Adds a final newline to non-empty text that lacks one.
 * @param {string} text
 */
export function withNewline(text) {
  return text === "" || text.endsWith("\n") ? text : `${text}\n`;
}

/**
 * Splits section content into leading blank lines, the body, and trailing
 * blank lines.
 * @param {string} content
 * @returns {{ lead: string, body: string, trail: string }}
 */
export function splitBlankLines(content) {
  const lead = /^(?:[ \t]*\n)*/.exec(content)?.[0] ?? "";
  const rest = content.slice(lead.length);
  const lines = rest.split("\n");
  let last = lines.length - 1;
  while (last >= 0 && BLANK.test(lines[last])) last--;
  if (last < 0) return { lead, body: "", trail: rest };
  const body =
    lines.slice(0, last + 1).join("\n") + (last < lines.length - 1 ? "\n" : "");
  return { lead, body, trail: rest.slice(body.length) };
}

/**
 * True when text holds only blank lines.
 * @param {string} text
 */
export function isBlank(text) {
  return text.split("\n").every((l) => BLANK.test(l));
}

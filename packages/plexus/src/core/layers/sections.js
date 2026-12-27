import { sha256Hex } from "../jcs/index.js";

/**
 * The sections of an instruction file. The rules differ from those of the
 * store's documents, so its scanner is not reused.
 *
 * @typedef {object} ResourceSection
 * @property {string} heading Text of a `## ` heading line without a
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

const HEADING = /^ {0,3}##[ \t](.+?)\s*$/;
const CLOSING = /[ \t]+#+$/;
const SETEXT_2 = /^ {0,3}-+[ \t]*$/;
// Lines that cannot be the text of a setext heading: blank, indented code,
// ATX headings, list items, block quotes and thematic breaks.
const NOT_SETEXT_TEXT =
  /^(?:[ \t]*$| {4}|\t| {0,3}(?:#{1,6}(?:[ \t]|$)|[-*+][ \t]|\d{1,9}[.)][ \t]|>|(?:[-*_][ \t]*){3,}$))/;

/**
 * Case-folds a heading and collapses its white space, to compare it with a
 * protected one.
 * @param {string} heading
 */
export function normaliseHeading(heading) {
  return heading.trim().replace(/\s+/g, " ").toLowerCase();
}
// Backticks after a backtick fence make the line inline code, not a fence.
export const FENCE_OPEN = /^ {0,3}(`{3,}(?!.*`)|~{3,})/;
export const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

/**
 * Converts CRLF and CR line endings to LF.
 * @param {string} text
 */
export function normaliseLineEndings(text) {
  return text.replace(/\r\n?/g, "\n");
}

/**
 * SHA-256 of a resource as UTF-8 with LF endings, front matter included.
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
 * The YAML between the `---` lines of a front matter block.
 * @param {string} frontMatter
 */
export function frontMatterYaml(frontMatter) {
  return frontMatter.slice(4).replace(/---\n?$/, "");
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

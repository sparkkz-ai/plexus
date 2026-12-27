// A small Markdown renderer for agent text (ux/README.md section 1,
// "Untrusted text"). It builds DOM nodes and sets all text as text, so raw
// HTML is shown as typed and never parsed. It covers paragraphs, headings,
// lists, fenced code, `code`, **strong**, *em*, http(s) and mailto links, and
// links `job:<id>`, `action:<id>` and `question:<id>` to the card popup, approval view
// and attention popup.

import { h } from "../dom.js";

/**
 * @typedef {{ type: "heading", text: string }
 *   | { type: "para", lines: string[] }
 *   | { type: "list", ordered: boolean, items: string[] }
 *   | { type: "code", text: string }} Block
 * @typedef {{ type: "text" | "code" | "strong" | "em", text: string }
 *   | { type: "link" | "ref", text: string, href: string }} Inline
 */

const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;
const HEADING = /^#{1,6}\s+(.*)$/;
const INLINE =
  /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*|\[([^\]]+)\]\(([^)\s]+)\)|\b(job:[a-z0-9][a-z0-9-]{0,62})|\b(action:[0-9A-HJKMNP-TV-Z]{26})|\b(question:[0-9A-HJKMNP-TV-Z]{26})/g;
const SAFE_URL = /^(?:https?:|mailto:)/i;

/**
 * Splits text into blocks.
 * @param {string} text
 * @returns {Block[]}
 */
export function parseBlocks(text) {
  /** @type {Block[]} */
  const blocks = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") {
      i++;
    } else if (line.startsWith("```")) {
      const code = [];
      for (i++; i < lines.length && !lines[i].startsWith("```"); i++) {
        code.push(lines[i]);
      }
      i++;
      blocks.push({ type: "code", text: code.join("\n") });
    } else if (HEADING.test(line)) {
      blocks.push({
        type: "heading",
        text: /** @type {RegExpExecArray} */ (HEADING.exec(line))[1],
      });
      i++;
    } else if (BULLET.test(line) || NUMBERED.test(line)) {
      const ordered = NUMBERED.test(line);
      const marker = ordered ? NUMBERED : BULLET;
      const items = [];
      for (
        let item = marker.exec(lines[i]);
        item;
        item = marker.exec(lines[i] ?? "")
      ) {
        items.push(item[1]);
        i++;
      }
      blocks.push({ type: "list", ordered, items });
    } else {
      const para = [line];
      for (i++; i < lines.length; i++) {
        const next = lines[i];
        if (
          next.trim() === "" ||
          next.startsWith("```") ||
          HEADING.test(next) ||
          BULLET.test(next) ||
          NUMBERED.test(next)
        ) {
          break;
        }
        para.push(next);
      }
      blocks.push({ type: "para", lines: para });
    }
  }
  return blocks;
}

/**
 * Splits a line into inline pieces; adjacent text is joined.
 * @param {string} text
 * @returns {Inline[]}
 */
export function parseInline(text) {
  /** @type {Inline[]} */
  const out = [];
  /** @param {string} t */
  const addText = (t) => {
    if (t === "") return;
    const last = out.at(-1);
    if (last?.type === "text") last.text += t;
    else out.push({ type: "text", text: t });
  };
  let at = 0;
  for (const match of text.matchAll(INLINE)) {
    const index = /** @type {number} */ (match.index);
    addText(text.slice(at, index));
    at = index + match[0].length;
    const [all, code, strong, em, label, url, job, action, question] = match;
    if (code !== undefined) out.push({ type: "code", text: code });
    else if (strong !== undefined) out.push({ type: "strong", text: strong });
    else if (em !== undefined) out.push({ type: "em", text: em });
    else if (label !== undefined) {
      if (SAFE_URL.test(url))
        out.push({ type: "link", text: label, href: url });
      else addText(all);
    } else if (job !== undefined) {
      out.push({ type: "ref", text: job, href: `#/card/${job}` });
    } else if (action !== undefined) {
      const id = action.slice("action:".length);
      out.push({ type: "ref", text: action, href: `#/approvals/action:${id}` });
    } else {
      const id = question.slice("question:".length);
      out.push({ type: "ref", text: question, href: `#/attention/${id}` });
    }
  }
  addText(text.slice(at));
  return out;
}

/** @param {string} text */
function inlineNodes(text) {
  return parseInline(text).map((piece) => {
    switch (piece.type) {
      case "code":
        return h("code", {}, piece.text);
      case "strong":
        return h("strong", {}, piece.text);
      case "em":
        return h("em", {}, piece.text);
      case "link":
        return h(
          "a",
          { href: piece.href, target: "_blank", rel: "noopener noreferrer" },
          piece.text,
        );
      case "ref":
        return h("a", { href: piece.href }, piece.text);
      default:
        return document.createTextNode(piece.text);
    }
  });
}

/**
 * Renders Markdown as DOM nodes; raw HTML stays text.
 * @param {string} text
 * @param {{ softBreaks?: boolean }} [options] `softBreaks`: a line break
 *   inside a paragraph is a space, as in a hard-wrapped document.
 * @returns {HTMLElement}
 */
export function renderMarkdown(text, options = {}) {
  return h(
    "div",
    { class: "px-md" },
    parseBlocks(text).map((block) => {
      switch (block.type) {
        case "heading":
          return h("p", {}, h("strong", {}, inlineNodes(block.text)));
        case "code":
          return h("pre", {}, h("code", {}, block.text));
        case "list":
          return h(
            block.ordered ? "ol" : "ul",
            {},
            block.items.map((item) => h("li", {}, inlineNodes(item))),
          );
        default:
          return h(
            "p",
            {},
            options.softBreaks
              ? inlineNodes(block.lines.join(" "))
              : block.lines.flatMap((line, i) =>
                  i === 0 ? inlineNodes(line) : [h("br"), ...inlineNodes(line)],
                ),
          );
      }
    }),
  );
}

// Markdown to Atlassian Document Format (plugin/integration.md 6): the
// conversion of string content for Jira Cloud. A list whose every item
// starts `[ ]` or `[x]` and holds one paragraph becomes a task list, so
// Acceptance Criteria with inline code stay checklists.
import MarkdownIt from "markdown-it";

const md = new MarkdownIt({ html: false, linkify: false }).disable([
  "table",
  "image",
]);
const TASK = /^\[( |x|X)\] /;

/**
 * @typedef {{type: string, attrs?: Record<string, any>, content?: Node[], text?: string, marks?: any[], version?: number}} Node
 * @typedef {import("markdown-it").Token} Token
 */

/**
 * Converts Markdown to an ADF document. Task list and task item ids are
 * numbered in document order, so the same text gives the same document.
 * @param {string} text @returns {Node}
 */
export function markdownToAdf(text) {
  const tokens = md.parse(text, {});
  let ids = 0;
  const localId = () =>
    `00000000-0000-4000-8000-${(++ids).toString(16).padStart(12, "0")}`;

  /** @param {Token[]} children @returns {Node[]} */
  function inline(children) {
    /** @type {Node[]} */
    const out = [];
    /** @type {any[]} */
    let marks = [];
    /** @param {string} s @param {any[]} m */
    const push = (s, m) => {
      if (s)
        out.push(
          m.length
            ? { type: "text", text: s, marks: m }
            : { type: "text", text: s },
        );
    };
    for (const t of children) {
      switch (t.type) {
        case "text":
          push(t.content, marks);
          break;
        case "code_inline": {
          // The code mark combines only with link.
          const link = marks.filter((m) => m.type === "link");
          push(t.content, [...link, { type: "code" }]);
          break;
        }
        case "softbreak":
          push(" ", marks);
          break;
        case "hardbreak":
          out.push({ type: "hardBreak" });
          break;
        case "strong_open":
          marks = [...marks, { type: "strong" }];
          break;
        case "em_open":
          marks = [...marks, { type: "em" }];
          break;
        case "s_open":
          marks = [...marks, { type: "strike" }];
          break;
        case "link_open":
          marks = [
            ...marks,
            { type: "link", attrs: { href: String(t.attrGet("href") ?? "") } },
          ];
          break;
        case "strong_close":
        case "em_close":
        case "s_close":
        case "link_close": {
          const type = {
            strong_close: "strong",
            em_close: "em",
            s_close: "strike",
            link_close: "link",
          }[t.type];
          const i = marks.map((m) => m.type).lastIndexOf(type);
          if (i >= 0) marks = [...marks.slice(0, i), ...marks.slice(i + 1)];
          break;
        }
        default:
          push(t.content, marks);
      }
    }
    return out;
  }

  /**
   * Reads blocks from `i` until the closing token `until`.
   * @param {number} i @param {string | null} until
   * @returns {{nodes: Node[], next: number}}
   */
  function blocks(i, until) {
    /** @type {Node[]} */
    const nodes = [];
    while (i < tokens.length && tokens[i].type !== until) {
      const t = tokens[i];
      if (t.type === "paragraph_open") {
        const content = inline(tokens[i + 1].children ?? []);
        nodes.push(
          content.length
            ? { type: "paragraph", content }
            : { type: "paragraph" },
        );
        i += 3;
      } else if (t.type === "heading_open") {
        const content = inline(tokens[i + 1].children ?? []);
        nodes.push({
          type: "heading",
          attrs: { level: Number(t.tag.slice(1)) },
          ...(content.length ? { content } : {}),
        });
        i += 3;
      } else if (t.type === "fence" || t.type === "code_block") {
        const code = t.content.replace(/\n$/, "");
        const language = t.info.trim().split(/\s+/)[0];
        nodes.push({
          type: "codeBlock",
          ...(language ? { attrs: { language } } : {}),
          ...(code ? { content: [{ type: "text", text: code }] } : {}),
        });
        i += 1;
      } else if (t.type === "hr") {
        nodes.push({ type: "rule" });
        i += 1;
      } else if (t.type === "blockquote_open") {
        const r = blocks(i + 1, "blockquote_close");
        nodes.push({ type: "blockquote", content: r.nodes });
        i = r.next + 1;
      } else if (
        t.type === "bullet_list_open" ||
        t.type === "ordered_list_open"
      ) {
        const r = list(i);
        nodes.push(r.node);
        i = r.next;
      } else {
        i += 1;
      }
    }
    return { nodes, next: i };
  }

  /** @param {number} i at a list open token @returns {{node: Node, next: number}} */
  function list(i) {
    const open = tokens[i];
    const close = open.type.replace("_open", "_close");
    /** @type {Node[][]} */
    const items = [];
    let j = i + 1;
    while (tokens[j].type !== close) {
      const r = blocks(j + 1, "list_item_close");
      items.push(r.nodes);
      j = r.next + 1;
    }
    const next = j + 1;
    const isTask = (/** @type {Node[]} */ item) =>
      item.length >= 1 &&
      item[0].type === "paragraph" &&
      item[0].content?.[0]?.type === "text" &&
      !item[0].content[0].marks &&
      TASK.test(String(item[0].content[0].text)) &&
      item.slice(1).every((n) => n.type === "taskList");
    if (
      open.type === "bullet_list_open" &&
      items.length &&
      items.every(isTask)
    ) {
      /** @type {Node[]} */
      const content = [];
      const listId = localId();
      for (const item of items) {
        const [first, ...rest] = /** @type {any} */ (item[0].content);
        const done = first.text[1] !== " ";
        const text = first.text.replace(TASK, "");
        const inlineContent = text ? [{ ...first, text }, ...rest] : rest;
        content.push({
          type: "taskItem",
          attrs: { localId: localId(), state: done ? "DONE" : "TODO" },
          ...(inlineContent.length ? { content: inlineContent } : {}),
        });
        content.push(...item.slice(1));
      }
      return {
        node: { type: "taskList", attrs: { localId: listId }, content },
        next,
      };
    }
    const listItems = items.map((item) => ({
      type: "listItem",
      content: item.length ? item : [{ type: "paragraph" }],
    }));
    if (open.type === "ordered_list_open") {
      const start = Number(open.attrGet("start") ?? 1);
      return {
        node: {
          type: "orderedList",
          attrs: { order: start },
          content: listItems,
        },
        next,
      };
    }
    return { node: { type: "bulletList", content: listItems }, next };
  }

  return { type: "doc", version: 1, content: blocks(0, null).nodes };
}

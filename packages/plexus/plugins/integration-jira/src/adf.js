// Markdown to Atlassian Document Format (plugin/integration.md 6 and 8): the
// conversion of string content for Jira Cloud and Confluence. A list whose
// every item starts `[ ]` or `[x]` and holds one paragraph becomes a task
// list, so Acceptance Criteria with inline code stay checklists. Tables are
// converted only when asked (Confluence pages); for Jira they stay text.
import MarkdownIt from "markdown-it";

const md = new MarkdownIt({ html: false, linkify: false }).disable([
  "table",
  "image",
]);
/** As `md`, with Markdown tables. */
const mdTables = new MarkdownIt({ html: false, linkify: false }).disable([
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
 * @param {string} text
 * @param {{tables?: boolean}} [options] `tables`: a Markdown table becomes an
 *   ADF table, its first row header cells.
 * @returns {Node}
 */
export function markdownToAdf(text, options = {}) {
  const tokens = (options.tables ? mdTables : md).parse(text, {});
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
      } else if (t.type === "table_open") {
        const r = table(i);
        nodes.push(r.node);
        i = r.next;
      } else {
        i += 1;
      }
    }
    return { nodes, next: i };
  }

  /** @param {number} i at a table open token @returns {{node: Node, next: number}} */
  function table(i) {
    /** @type {Node[]} */
    const rows = [];
    /** @type {Node[] | null} */
    let cells = null;
    let j = i + 1;
    for (; j < tokens.length && tokens[j].type !== "table_close"; j++) {
      const t = tokens[j];
      if (t.type === "tr_open") cells = [];
      else if (t.type === "tr_close" && cells) {
        rows.push({ type: "tableRow", content: cells });
        cells = null;
      } else if ((t.type === "th_open" || t.type === "td_open") && cells) {
        const next = tokens[j + 1];
        const content =
          next?.type === "inline" ? inline(next.children ?? []) : [];
        cells.push({
          type: t.type === "th_open" ? "tableHeader" : "tableCell",
          content: [
            content.length
              ? { type: "paragraph", content }
              : { type: "paragraph" },
          ],
        });
      }
    }
    return {
      node: {
        type: "table",
        attrs: { isNumberColumnEnabled: false, layout: "default" },
        content: rows,
      },
      next: j + 1,
    };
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

/** Characters that would start Markdown syntax in plain text. */
const ESCAPE = /([\\`*_[\]<>])/g;

/**
 * An ADF document as Markdown, for the approver to read (plugin/integration.md
 * 6, preview). Nodes Markdown has no form for show their text; a node with no
 * text shows as `[<type>]`.
 * @param {Node} doc @returns {string}
 */
export function adfToMarkdown(doc) {
  /** @param {Node[] | undefined} nodes @returns {string} */
  function inline(nodes) {
    let out = "";
    for (const n of nodes ?? []) {
      if (n.type === "text") {
        const marks = n.marks ?? [];
        const code = marks.some((m) => m.type === "code");
        let s = code
          ? `\`${String(n.text ?? "")}\``
          : String(n.text ?? "").replace(ESCAPE, "\\$1");
        for (const m of marks) {
          if (m.type === "strong") s = `**${s}**`;
          else if (m.type === "em") s = `*${s}*`;
          else if (m.type === "strike") s = `~~${s}~~`;
        }
        const link = marks.find((m) => m.type === "link");
        if (link) s = `[${s}](${String(link.attrs?.href ?? "")})`;
        out += s;
      } else if (n.type === "hardBreak") {
        out += "  \n";
      } else if (n.type === "mention") {
        out += String(n.attrs?.text ?? `@${n.attrs?.id ?? ""}`);
      } else if (n.type === "emoji") {
        out += String(n.attrs?.text ?? n.attrs?.shortName ?? "");
      } else if (n.type === "inlineCard") {
        const url = String(n.attrs?.url ?? "");
        out += url ? `<${url}>` : "[inlineCard]";
      } else if (n.type === "date") {
        const ts = Number(n.attrs?.timestamp);
        out += Number.isFinite(ts)
          ? new Date(ts).toISOString().slice(0, 10)
          : "[date]";
      } else if (n.type === "status") {
        out += `[${String(n.attrs?.text ?? "")}]`;
      } else if (n.content) {
        out += inline(n.content);
      } else {
        out += `[${n.type}]`;
      }
    }
    return out;
  }

  /**
   * Block nodes as Markdown lines, without the trailing blank line. In a
   * list item (`tight`) a nested list follows its text without one.
   * @param {Node[] | undefined} nodes @param {boolean} [tight]
   * @returns {string[]}
   */
  function blocks(nodes, tight = false) {
    /** @type {string[]} */
    const out = [];
    for (const n of nodes ?? []) {
      if (out.length && !(tight && /List$/.test(n.type))) out.push("");
      out.push(...block(n));
    }
    return out;
  }

  /** @param {string[]} lines @param {string} first @param {string} rest */
  const indent = (lines, first, rest) =>
    lines.map((l, i) => (i === 0 ? first : l ? rest : "") + l);

  /** @param {Node} n @returns {string[]} */
  function block(n) {
    switch (n.type) {
      case "paragraph":
        return inline(n.content).split("\n");
      case "heading": {
        const level = Math.min(Math.max(Number(n.attrs?.level) || 1, 1), 6);
        return [`${"#".repeat(level)} ${inline(n.content)}`];
      }
      case "codeBlock": {
        const lang = String(n.attrs?.language ?? "");
        const code = (n.content ?? []).map((t) => t.text ?? "").join("");
        const fence = code.includes("```") ? "~~~" : "```";
        return [`${fence}${lang}`, ...code.split("\n"), fence];
      }
      case "rule":
        return ["---"];
      case "blockquote":
      case "panel":
        return blocks(n.content).map((l) => (l ? `> ${l}` : ">"));
      case "bulletList":
        return items(n.content, () => "- ");
      case "orderedList": {
        const start = Number(n.attrs?.order ?? 1) || 1;
        return items(n.content, (i) => `${start + i}. `);
      }
      case "taskList":
        return (n.content ?? []).flatMap((item) =>
          item.type === "taskItem"
            ? indent(
                [inline(item.content)],
                item.attrs?.state === "DONE" ? "- [x] " : "- [ ] ",
                "      ",
              )
            : indent(block(item), "  ", "  "),
        );
      case "table":
        return table(n);
      case "mediaSingle":
      case "mediaGroup":
      case "media":
        return ["[media]"];
      default: {
        if (n.content) {
          const isBlock = n.content.some((c) => c.type !== "text");
          return isBlock ? blocks(n.content) : [inline(n.content)];
        }
        return [n.text ?? `[${n.type}]`];
      }
    }
  }

  /** @param {Node[] | undefined} list @param {(i: number) => string} marker */
  function items(list, marker) {
    return (list ?? []).flatMap((item, i) => {
      const m = marker(i);
      return indent(blocks(item.content, true), m, " ".repeat(m.length));
    });
  }

  /** @param {Node} n */
  function table(n) {
    const rows = (n.content ?? []).map((r) =>
      (r.content ?? []).map((cell) =>
        blocks(cell.content).join(" ").replaceAll("|", "\\|"),
      ),
    );
    if (!rows.length) return ["[table]"];
    const width = Math.max(...rows.map((r) => r.length));
    const line = (/** @type {string[]} */ r) =>
      `| ${Array.from({ length: width }, (_, i) => r[i] ?? "").join(" | ")} |`;
    return [
      line(rows[0]),
      `|${" --- |".repeat(width)}`,
      ...rows.slice(1).map(line),
    ];
  }

  return blocks(doc.content).join("\n");
}

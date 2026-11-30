// Settings > Board (ux/settings.md section 1): the YAML editor of
// `board.columns` and its check against `schemas/board-config.schema.json`.
// The page has no YAML library, so this reads and writes the part of YAML a
// column list needs: block lists and maps, flow lists and maps, quoted and
// plain scalars, and comments.

/**
 * @typedef {{ indent: number, text: string, no: number }} Line
 */

/**
 * @param {number} no
 * @param {string} message
 */
const fail = (no, message) =>
  new Error(`Not valid YAML at line ${no}: ${message}`);

/**
 * The text before a comment (`#` at the start or after a space, outside
 * quotes).
 * @param {string} text
 */
function stripComment(text) {
  /** @type {string | null} */
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === "#" && (i === 0 || /\s/.test(text[i - 1]))) {
      return text.slice(0, i);
    }
  }
  return text;
}

/**
 * A plain scalar's value: null, a boolean, a number or the text.
 * @param {string} text
 */
function plain(text) {
  if (text === "" || text === "~" || text === "null") return null;
  if (text === "true") return true;
  if (text === "false") return false;
  if (/^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(text)) return Number(text);
  return text;
}

/**
 * Reads one inline value: a flow list or map, a quoted or a plain scalar.
 * @param {string} text
 * @param {number} no
 */
function inline(text, no) {
  let i = 0;
  const space = () => {
    while (i < text.length && /\s/.test(text[i])) i++;
  };
  /** @param {boolean} flow @returns {any} */
  const value = (flow) => {
    space();
    const c = text[i];
    if (c === "[") {
      i++;
      /** @type {any[]} */
      const list = [];
      space();
      if (text[i] === "]") {
        i++;
        return list;
      }
      for (;;) {
        list.push(value(true));
        space();
        if (text[i] === ",") i++;
        else if (text[i] === "]") {
          i++;
          return list;
        } else throw fail(no, "a list is not closed with ]");
      }
    }
    if (c === "{") {
      i++;
      /** @type {Record<string, any>} */
      const map = {};
      space();
      if (text[i] === "}") {
        i++;
        return map;
      }
      for (;;) {
        space();
        const key = scalar(true, true);
        space();
        if (text[i] !== ":") throw fail(no, "a map key has no colon");
        i++;
        map[String(key)] = value(true);
        space();
        if (text[i] === ",") i++;
        else if (text[i] === "}") {
          i++;
          return map;
        } else throw fail(no, "a map is not closed with }");
      }
    }
    return scalar(flow, false);
  };
  /** @param {boolean} flow @param {boolean} key */
  const scalar = (flow, key) => {
    const c = text[i];
    if (c === '"') {
      const end = /^"(?:[^"\\]|\\.)*"/.exec(text.slice(i));
      if (!end) throw fail(no, "a quote is not closed");
      i += end[0].length;
      return JSON.parse(end[0]);
    }
    if (c === "'") {
      const end = /^'(?:[^']|'')*'/.exec(text.slice(i));
      if (!end) throw fail(no, "a quote is not closed");
      i += end[0].length;
      return end[0].slice(1, -1).replaceAll("''", "'");
    }
    const start = i;
    const stop = key ? /[:,\]}]/ : flow ? /[,\]}]/ : null;
    while (i < text.length && !stop?.test(text[i])) i++;
    return plain(text.slice(start, i).trim());
  };
  const result = value(false);
  space();
  if (i < text.length) throw fail(no, `unexpected "${text.slice(i)}"`);
  return result;
}

const KEY =
  /^((?:"(?:[^"\\]|\\.)*")|(?:'(?:[^']|'')*')|[^\s"'#[\]{},:-][^:]*?|-[^\s:][^:]*?):(?:\s+(.*))?$/;

/**
 * Parses YAML text.
 * @param {string} text
 * @returns {any} null for empty text.
 * @throws {Error} "Not valid YAML at line <n>: …"
 */
export function parseYaml(text) {
  /** @type {Line[]} */
  const lines = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const body = stripComment(raw).trimEnd();
    if (body.trim() === "") return;
    const lead = /^[ \t]*/.exec(body)?.[0] ?? "";
    if (lead.includes("\t")) throw fail(index + 1, "indent with spaces");
    lines.push({ indent: lead.length, text: body.trim(), no: index + 1 });
  });
  let at = 0;

  /** @param {Line} line */
  const isItem = (line) => line.text === "-" || line.text.startsWith("- ");

  /**
   * The value of an entry with nothing after its `-` or `key:`.
   * @param {number} indent The entry's indent.
   * @param {boolean} inMap A map value may be a list at the same indent.
   */
  const nested = (indent, inMap) => {
    const next = lines[at];
    if (!next) return null;
    if (next.indent > indent) return block(next.indent);
    if (inMap && next.indent === indent && isItem(next)) return block(indent);
    return null;
  };

  /** @param {number} indent @returns {any} */
  const block = (indent) => {
    const first = lines[at];
    if (isItem(first)) {
      /** @type {any[]} */
      const list = [];
      while (at < lines.length && lines[at].indent === indent) {
        const line = lines[at];
        if (!isItem(line)) break;
        const rest = line.text.slice(1).trimStart();
        if (rest === "") {
          at++;
          list.push(nested(indent, false));
        } else if (KEY.test(rest)) {
          // `- key: value` starts a map indented as far as `key`.
          const inner = indent + line.text.length - rest.length;
          lines[at] = { indent: inner, text: rest, no: line.no };
          list.push(block(inner));
        } else {
          at++;
          list.push(inline(rest, line.no));
        }
        if (at < lines.length && lines[at].indent > indent) {
          throw fail(lines[at].no, "unexpected indentation");
        }
      }
      return list;
    }
    if (KEY.test(first.text)) {
      /** @type {Record<string, any>} */
      const map = {};
      while (at < lines.length && lines[at].indent === indent) {
        const line = lines[at];
        const m = KEY.exec(line.text);
        if (!m) {
          if (isItem(line)) break;
          throw fail(line.no, "expected key: value");
        }
        at++;
        const key = String(inline(m[1], line.no));
        map[key] =
          m[2] === undefined || m[2] === ""
            ? nested(indent, true)
            : inline(m[2], line.no);
        if (at < lines.length && lines[at].indent > indent) {
          throw fail(lines[at].no, "unexpected indentation");
        }
      }
      return map;
    }
    at++;
    return inline(first.text, first.no);
  };

  if (lines.length === 0) return null;
  const value = block(lines[0].indent);
  if (at < lines.length) throw fail(lines[at].no, "unexpected text");
  return value;
}

/** @param {unknown} v */
const isScalar = (v) => v === null || typeof v !== "object";

/** @param {unknown} v */
const isInline = (v) =>
  isScalar(v) ||
  (Array.isArray(v) && v.every(isScalar)) ||
  (typeof v === "object" &&
    Object.keys(/** @type {object} */ (v)).length === 0);

/** @param {unknown} v */
function scalarText(v) {
  if (typeof v !== "string") return String(v);
  const safe =
    /^[A-Za-z0-9_./][A-Za-z0-9 _./:@-]*$/.test(v) &&
    !v.endsWith(" ") &&
    !v.includes(": ") &&
    typeof plain(v) === "string";
  return safe ? v : JSON.stringify(v);
}

/** @param {unknown} v */
function inlineText(v) {
  if (isScalar(v)) return scalarText(v);
  if (Array.isArray(v)) return `[${v.map(scalarText).join(", ")}]`;
  return "{}";
}

/**
 * @param {any} v
 * @param {string} pad
 * @returns {string[]}
 */
function blockLines(v, pad) {
  if (Array.isArray(v)) {
    return v.flatMap((item) => {
      if (isInline(item)) return [`${pad}- ${inlineText(item)}`];
      const sub = blockLines(item, `${pad}  `);
      sub[0] = `${pad}- ${sub[0].slice(pad.length + 2)}`;
      return sub;
    });
  }
  return Object.entries(v).flatMap(([key, value]) =>
    isInline(value)
      ? [`${pad}${scalarText(key)}: ${inlineText(value)}`]
      : [`${pad}${scalarText(key)}:`, ...blockLines(value, `${pad}  `)],
  );
}

/**
 * Writes a value as YAML that `parseYaml` reads back.
 * @param {unknown} value
 */
export function dumpYaml(value) {
  if (isInline(value)) return `${inlineText(value)}\n`;
  return `${blockLines(value, "").join("\n")}\n`;
}

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const LABEL = /^[a-z0-9][a-z0-9._-]*(:[a-z0-9][a-z0-9._/-]*)?$/;
const RESERVED = ["inbox", "todo", "active", "waiting", "parked", "done"];
const STATUSES = ["todo", "active", "waiting", "parked", "done"];
/** @type {Record<string, (s: string) => boolean>} */
const CRITERIA = {
  status: (s) => STATUSES.includes(s),
  type: (s) => s.length <= 64 && SLUG.test(s),
  labels_any: (s) => s.length <= 64 && LABEL.test(s),
  labels_all: (s) => s.length <= 64 && LABEL.test(s),
  ref_system: (s) => s.length <= 64 && SLUG.test(s),
  ref_kind: (s) => s.length <= 64 && SLUG.test(s),
};

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isMap = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * What is wrong with a `board.columns` value under
 * `board-config.schema.json` (`properties.columns`); empty when it is valid.
 * @param {unknown} columns
 * @returns {string[]}
 */
export function columnErrors(columns) {
  if (!Array.isArray(columns)) return ["The columns must be a list."];
  /** @type {string[]} */
  const errors = [];
  if (columns.length > 20) errors.push("At most 20 work columns.");
  columns.forEach((column, index) => {
    const at = `Column ${index + 1}`;
    if (!isMap(column)) {
      errors.push(`${at}: must have id, title and match.`);
      return;
    }
    for (const key of Object.keys(column)) {
      if (!["id", "title", "match"].includes(key)) {
        errors.push(`${at}: unknown field ${key}.`);
      }
    }
    const { id, title, match } = column;
    if (typeof id !== "string" || id.length > 64 || !SLUG.test(id)) {
      errors.push(`${at}: id must be lower-case words joined by hyphens.`);
    } else if (RESERVED.includes(id)) {
      errors.push(`${at}: id ${id} is reserved for a status column.`);
    }
    if (typeof title !== "string" || title.length < 1 || title.length > 40) {
      errors.push(`${at}: title must be 1 to 40 characters.`);
    }
    if (!isMap(match) || Object.keys(match).length === 0) {
      errors.push(`${at}: match must name at least one criterion.`);
      return;
    }
    for (const [name, values] of Object.entries(match)) {
      const ok = CRITERIA[name];
      if (!ok) {
        errors.push(`${at}: unknown match criterion ${name}.`);
      } else if (
        !Array.isArray(values) ||
        values.length === 0 ||
        !values.every((v) => typeof v === "string" && ok(v))
      ) {
        errors.push(`${at}: match ${name} must be a list of valid values.`);
      } else if (name === "status" && new Set(values).size !== values.length) {
        errors.push(`${at}: match status repeats a value.`);
      }
    }
  });
  return errors;
}

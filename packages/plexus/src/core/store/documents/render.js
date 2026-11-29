import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { canonicalOrder, kindSpec } from "./kinds.js";
import {
  normaliseBody,
  normaliseText,
  parseDocument,
  scanSections,
  splitFrontMatter,
} from "./parse.js";

/**
 * @typedef {import("./parse.js").ParsedDocument} ParsedDocument
 * @typedef {import("./kinds.js").KindOptions} KindOptions
 * @typedef {Record<string, any>} SchemaNode
 */

const DEFS = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "schemas",
  "defs",
);

/** @type {Record<string, string>} */
const SCHEMA_FILES = {
  job: path.join(DEFS, "data", "job.schema.json"),
  charter: path.join(DEFS, "data", "charter.schema.json"),
  brief: path.join(DEFS, "data", "brief.schema.json"),
  report: path.join(DEFS, "data", "report.schema.json"),
  "action-snapshot": path.join(DEFS, "data", "action-snapshot.schema.json"),
  fragment: path.join(DEFS, "data", "fragment.schema.json"),
  overlay: path.join(DEFS, "plugin", "overlay.schema.json"),
};

/** @type {Map<string, SchemaNode>} */
const schemaCache = new Map();

/** @param {string} file */
function loadSchema(file) {
  let schema = schemaCache.get(file);
  if (!schema) {
    schema = JSON.parse(fs.readFileSync(file, "utf8"));
    schemaCache.set(file, /** @type {SchemaNode} */ (schema));
  }
  return /** @type {SchemaNode} */ (schema);
}

/**
 * Follows `$ref` chains.
 * @param {SchemaNode | undefined} node
 * @param {string} file
 * @returns {{ node: SchemaNode | undefined, file: string }}
 */
function deref(node, file) {
  let current = node;
  let currentFile = file;
  for (let i = 0; i < 16 && current && typeof current.$ref === "string"; i++) {
    const [target, pointer = ""] = current.$ref.split("#");
    if (target) currentFile = path.join(path.dirname(currentFile), target);
    /** @type {any} */
    let next = loadSchema(currentFile);
    for (const part of pointer.split("/").filter(Boolean)) {
      next = next?.[part.replace(/~1/g, "/").replace(/~0/g, "~")];
    }
    current = next;
  }
  return { node: current, file: currentFile };
}

/**
 * Finds the object schema that lists properties, looking through combinators.
 * @param {SchemaNode | undefined} node
 * @param {string} file
 * @returns {{ node: SchemaNode | undefined, file: string }}
 */
function objectSchema(node, file) {
  const r = deref(node, file);
  if (!r.node || r.node.properties) return r;
  for (const key of ["oneOf", "anyOf", "allOf"]) {
    for (const branch of r.node[key] ?? []) {
      const b = objectSchema(branch, r.file);
      if (b.node?.properties) return b;
    }
  }
  return r;
}

/**
 * Orders mapping keys as the schema lists them, unknown keys after in their
 * own order, then `ext` last.
 * @param {unknown} value
 * @param {SchemaNode | undefined} node
 * @param {string} file
 * @returns {unknown}
 */
function orderValue(value, node, file) {
  if (Array.isArray(value)) {
    const r = deref(node, file);
    return value.map((v) => orderValue(v, r.node?.items, r.file));
  }
  if (value === null || typeof value !== "object") return value;
  const r = objectSchema(node, file);
  const props = /** @type {SchemaNode} */ (r.node?.properties ?? {});
  const obj = /** @type {Record<string, unknown>} */ (value);
  const keys = Object.keys(obj);
  const ordered = [
    ...Object.keys(props).filter((k) => k !== "ext" && k in obj),
    ...keys.filter((k) => k !== "ext" && !(k in props)),
    ...keys.filter((k) => k === "ext"),
  ];
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const key of ordered) {
    const child =
      props[key] ??
      (typeof r.node?.additionalProperties === "object"
        ? r.node.additionalProperties
        : undefined);
    out[key] = orderValue(obj[key], child, r.file);
  }
  return out;
}

const STRINGIFY = /** @type {const} */ ({
  flowCollectionPadding: false,
  lineWidth: 0,
});

/**
 * Serialises front matter per documents.md 1.2, without the `---` lines.
 * @param {Record<string, unknown>} value
 * @param {string} kind
 * @returns {string}
 */
export function serialiseFrontMatter(value, kind) {
  const schemaKind = kindSpec(kind).schema;
  const file = schemaKind ? SCHEMA_FILES[schemaKind] : undefined;
  const ordered = file
    ? orderValue(value, loadSchema(file), file)
    : orderValue(value, undefined, "");
  const doc = new YAML.Document(ordered, { version: "1.2" });
  YAML.visit(doc, {
    Map(_, node) {
      if (node === doc.contents) return;
      node.flow = fitsFlow(node);
    },
    Seq(_, node) {
      node.flow = fitsFlow(node);
    },
  });
  return doc.toString(STRINGIFY);
}

/**
 * @param {import("yaml").YAMLMap | import("yaml").YAMLSeq} node
 */
function fitsFlow(node) {
  const flow = YAML.stringify(node.toJSON(), {
    ...STRINGIFY,
    collectionStyle: "flow",
  }).replace(/\n$/, "");
  return [...flow].length <= 100;
}

/**
 * @param {string} name
 * @param {string} body Normalised body.
 * @param {boolean} last
 */
function renderSection(name, body, last) {
  const head = `## ${name}\n`;
  if (body === "") return last ? head : `${head}\n`;
  return last ? `${head}\n${body}\n` : `${head}\n${body}\n\n`;
}

/**
 * @param {Record<string, unknown> | null} frontMatter
 * @param {string} kind
 */
function renderFrontMatter(frontMatter, kind) {
  const spec = kindSpec(kind);
  if (spec.frontMatter === "none" || frontMatter === null) return "";
  if (spec.frontMatter === "optional" && Object.keys(frontMatter).length === 0)
    return "";
  return `---\n${serialiseFrontMatter(frontMatter, kind)}---\n`;
}

/**
 * Renders a parsed document (documents.md 1.2 and 1.3 rule 7).
 * @param {ParsedDocument} doc
 * @param {string} kind
 * @returns {string}
 */
export function renderDocument(doc, kind) {
  const fm = renderFrontMatter(doc.frontMatter, kind);
  const sections = doc.sections.map((s, i) =>
    renderSection(s.name, normaliseBody(s.body), i === doc.sections.length - 1),
  );
  let body = doc.preamble + sections.join("");
  if (sections.length === 0 && body !== "") body = body.replace(/\n*$/, "\n");
  return fm + body;
}

/**
 * Rewrites one section, leaving every other byte as it is, or inserts it at
 * its canonical position (documents.md 1.3 rule 8). The result is validated.
 * @param {string} text Current document text.
 * @param {string} kind
 * @param {string} name Section name.
 * @param {string} body New body.
 * @param {KindOptions} [options]
 * @returns {string}
 */
export function setSection(text, kind, name, body, options) {
  if (!kindSpec(kind).sections) {
    throw new RangeError(`${kind} has no sections`);
  }
  const normalised = normaliseText(text);
  const { bodyStart } = splitFrontMatter(normalised, kind);
  const head = normalised.slice(0, bodyStart);
  const docBody = normalised.slice(bodyStart);
  const { sections } = scanSections(docBody);
  const content = normaliseBody(normaliseText(body));
  const index = sections.findIndex((s) => s.name === name);
  let out;
  if (index !== -1) {
    const s = sections[index];
    out =
      docBody.slice(0, s.start) +
      renderSection(name, content, index === sections.length - 1) +
      docBody.slice(s.end);
  } else {
    const order = canonicalOrder(kind, options);
    const at = order.indexOf(name);
    let after = -1;
    for (let j = at - 1; j >= 0 && after === -1; j--) {
      after = sections.findIndex((s) => s.name === order[j]);
    }
    if (at === -1) after = sections.length - 1;
    if (after === -1 && sections.length > 0) {
      const first = sections[0].start;
      out =
        docBody.slice(0, first) +
        renderSection(name, content, false) +
        docBody.slice(first);
    } else if (after === -1 || after === sections.length - 1) {
      const before =
        after === -1 ? docBody : docBody.slice(0, sections[after].end);
      const sep = before === "" ? "" : before.replace(/\n*$/, "\n\n");
      out = sep + renderSection(name, content, true);
    } else {
      const end = sections[after].end;
      out =
        docBody.slice(0, end) +
        renderSection(name, content, false) +
        docBody.slice(end);
    }
  }
  const result = head + out;
  parseDocument(result, kind, options);
  return result;
}

// integration-jira actions (plugin/integration.md 4 and 6): the action list,
// validate, preview and send for comment.add, issue.transition, issue.edit,
// issue.create and issue.link. Jira Cloud (`auth: basic`) writes through
// /rest/api/3, which takes ADF; Data Center (`auth: bearer`) has only
// /rest/api/2, which takes text. A body string that holds an ADF document
// (JSON with `type: "doc"`) is that document, not text.
import { adfToMarkdown, markdownToAdf } from "./adf.js";

const KEY = "^[A-Z][A-Z0-9]{1,9}-[1-9][0-9]*$";
const PROJECT = "^[A-Z][A-Z0-9]{1,9}$";
const CUSTOM = "^customfield_[0-9]+$";
const MAX_TEXT = 65536;
const MAX_LINE = 400;
const MAX_REASON = 300;
/** The longest preview `text`; longer text is cut with a note. */
const MAX_PREVIEW_TEXT = 65536;
/** The query of refs.get, so validate and preview reuse its reads. */
const ISSUE = "?fields=summary,status,parent";
const ISSUE_KEY = { type: "string", pattern: KEY };
const ADF = {
  type: "object",
  required: ["type", "version", "content"],
  properties: {
    type: { const: "doc" },
    version: { const: 1 },
    content: { type: "array" },
  },
};
/** Markdown text, or an ADF document (Jira Cloud only). */
const BODY = { oneOf: [{ type: "string", maxLength: MAX_TEXT }, ADF] };
const NON_EMPTY_BODY = {
  oneOf: [{ type: "string", minLength: 1, maxLength: MAX_TEXT }, ADF],
};
/** The issue fields an action may set; `fields` holds custom fields by id. */
const FIELD_PROPERTIES = {
  summary: {
    type: "string",
    minLength: 1,
    maxLength: 255,
    pattern: "^[^\\r\\n]+$",
  },
  description: BODY,
  labels: {
    type: "array",
    maxItems: 50,
    uniqueItems: true,
    items: { type: "string", minLength: 1, maxLength: 255, pattern: "^\\S+$" },
  },
  assignee: { type: "string", minLength: 1, maxLength: 128 },
  fields: {
    type: "object",
    maxProperties: 50,
    propertyNames: { pattern: CUSTOM },
    additionalProperties: { not: { type: "null" } },
  },
};
/** The `schema.custom` of a Team field in editmeta and in the field list. */
const TEAM_FIELD =
  "com.atlassian.jira.plugin.system.customfieldtypes:atlassian-team";

/** @param {any} meta A field's editmeta or field-list entry. */
const isTeam = (meta) => meta?.schema?.custom === TEAM_FIELD;

/** Display order of the named fields in a preview and in editmeta checks. */
const NAMED = ["summary", "description", "parent", "labels", "assignee"];

/** @param {string[]} required @param {Record<string, any>} properties */
const objectSchema = (required, properties) => ({
  type: "object",
  required,
  additionalProperties: false,
  properties,
});

/** integration.md 6, actions table. */
const ACTIONS = Object.freeze([
  {
    name: "comment.add",
    summary: "Comment on an issue; the content is Markdown or an ADF document",
    target_schema: objectSchema(["key"], { key: ISSUE_KEY }),
    content_schema: NON_EMPTY_BODY,
  },
  {
    name: "issue.transition",
    summary:
      "Apply a workflow transition by name; the content is an optional comment",
    target_schema: objectSchema(["key", "to"], {
      key: ISSUE_KEY,
      to: { type: "string", minLength: 1, maxLength: 255 },
    }),
    content_schema: BODY,
  },
  {
    name: "issue.edit",
    summary: "Set fields of an issue; the content names each field to set",
    target_schema: objectSchema(["key"], { key: ISSUE_KEY }),
    content_schema: {
      ...objectSchema([], {
        ...FIELD_PROPERTIES,
        parent: ISSUE_KEY,
      }),
      minProperties: 1,
    },
  },
  {
    name: "issue.create",
    summary: "Create an issue; the content holds its summary and fields",
    target_schema: objectSchema(["project", "type"], {
      project: { type: "string", pattern: PROJECT },
      type: { type: "string", minLength: 1, maxLength: 255 },
      parent: ISSUE_KEY,
    }),
    content_schema: objectSchema(["summary"], FIELD_PROPERTIES),
  },
  {
    name: "issue.link",
    summary:
      "Link two issues with a link type, sent as Jira's inwardIssue and outwardIssue",
    target_schema: objectSchema(["type", "inward", "outward"], {
      type: { type: "string", minLength: 1, maxLength: 255 },
      inward: ISSUE_KEY,
      outward: ISSUE_KEY,
    }),
    content_schema: { type: "string", maxLength: 0 },
  },
]);

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObject = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** @param {string} code @param {string} reason @param {string} [field] */
const fail = (code, reason, field = undefined) =>
  field === undefined
    ? { ok: false, code, reason }
    : { ok: false, code, reason, field };

/** @param {string} reason @param {string} field */
const invalid = (reason, field) => fail("invalid", reason, field);

/**
 * The first error of `value` against `schema`, for the keywords the action
 * schemas use.
 * @param {any} schema @param {unknown} value @param {string} at
 * @returns {{reason: string, field: string} | null}
 */
function schemaError(schema, value, at) {
  const bad = (/** @type {string} */ what) => ({
    reason: `${at} ${what}`,
    field: at,
  });
  if (schema.oneOf) {
    // The alternatives are a string and an object, so the value's type picks one.
    const pick = schema.oneOf.find(
      (/** @type {any} */ s) =>
        (s.type === "string") === (typeof value === "string"),
    );
    return schemaError(pick, value, at);
  }
  if (schema.not?.type === "null" && value === null)
    return bad("must not be null");
  if ("const" in schema && value !== schema.const)
    return bad(`must be ${JSON.stringify(schema.const)}`);
  if (schema.type === "object") {
    if (!isObject(value)) return bad("must be an object");
    for (const k of schema.required ?? []) {
      if (!(k in value))
        return { reason: `${at}/${k} is required`, field: `${at}/${k}` };
    }
    const keys = Object.keys(value);
    if (
      schema.minProperties !== undefined &&
      keys.length < schema.minProperties
    )
      return bad("must name at least one field");
    if (
      schema.maxProperties !== undefined &&
      keys.length > schema.maxProperties
    )
      return bad(`must have at most ${schema.maxProperties} entries`);
    for (const [k, v] of Object.entries(value)) {
      if (
        schema.propertyNames?.pattern &&
        !new RegExp(schema.propertyNames.pattern).test(k)
      ) {
        return {
          reason: `${at}/${k} is not a custom field id like customfield_10010`,
          field: `${at}/${k}`,
        };
      }
      const sub =
        schema.properties?.[k] ??
        (isObject(schema.additionalProperties)
          ? schema.additionalProperties
          : undefined);
      if (!sub) {
        if (schema.additionalProperties === false)
          return { reason: `${at}/${k} is not allowed`, field: `${at}/${k}` };
        continue;
      }
      const e = schemaError(sub, v, `${at}/${k}`);
      if (e) return e;
    }
    return null;
  }
  if (schema.type === "array") {
    if (!Array.isArray(value)) return bad("must be a list");
    if (schema.maxItems !== undefined && value.length > schema.maxItems)
      return bad(`must have at most ${schema.maxItems} items`);
    if (schema.uniqueItems && new Set(value).size !== value.length)
      return bad("must not repeat an item");
    for (const [i, v] of schema.items ? value.entries() : []) {
      const e = schemaError(schema.items, v, `${at}/${i}`);
      if (e) return e;
    }
    return null;
  }
  if (schema.type === "string") {
    if (typeof value !== "string") return bad("must be a string");
    if (schema.minLength !== undefined && value.length < schema.minLength)
      return bad(schema.minLength === 1 ? "must not be empty" : "is too short");
    if (schema.maxLength !== undefined && value.length > schema.maxLength)
      return bad(schema.maxLength === 0 ? "must be empty" : "is too long");
    if (schema.pattern && !new RegExp(schema.pattern).test(value))
      return bad(
        schema.pattern === KEY
          ? "must be an issue key like ABC-12"
          : schema.pattern === PROJECT
            ? "must be a project key like ABC"
            : "has the wrong form",
      );
  }
  return null;
}

/** @param {unknown} v */
const isAdf = (v) => isObject(v);

/**
 * The ADF document a body string holds, or undefined for text. A string is
 * a document when it parses as a JSON object whose `type` is `doc`.
 * @param {unknown} v
 */
function adfInString(v) {
  if (typeof v !== "string" || !/^\s*\{/.test(v)) return undefined;
  try {
    const parsed = JSON.parse(v);
    return isObject(parsed) && parsed.type === "doc" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** A body with an ADF document in a string read as that document. @param {unknown} v */
const asBody = (v) => adfInString(v) ?? v;

/** Comment bodies are the content itself; issue fields hold a description. @param {string} name */
const fielded = (name) => name === "issue.edit" || name === "issue.create";

/** The first line of a value, cut for a preview line. @param {unknown} v */
const shown = (v) => {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.split(/\r?\n/)[0].slice(0, 200);
};

/**
 * A custom field's value in words: an option's value or name, from the
 * field's allowed values when the content names it by id; otherwise the
 * value as it is.
 * @param {unknown} v @param {any} meta The field's editmeta entry, if read.
 * @returns {string}
 */
function readable(v, meta) {
  if (Array.isArray(v)) return v.map((x) => readable(x, meta)).join(", ");
  if (isObject(v)) {
    for (const k of ["value", "name", "key"]) {
      if (typeof v[k] === "string") return shown(v[k]);
    }
    if (v.id !== undefined && Array.isArray(meta?.allowedValues)) {
      const found = meta.allowedValues.find(
        (/** @type {any} */ o) => String(o?.id) === String(v.id),
      );
      const name = found?.value ?? found?.name;
      if (typeof name === "string") return shown(name);
    }
  }
  return shown(v);
}

/**
 * Jira's error text from a failed response body, cut to fit a reason.
 * @param {any} body
 */
function jiraErrors(body) {
  const messages = [
    ...(Array.isArray(body?.errorMessages) ? body.errorMessages : []),
    ...Object.entries(isObject(body?.errors) ? body.errors : {}).map(
      ([k, v]) => `${k}: ${v}`,
    ),
  ].filter((m) => typeof m === "string" && m);
  return messages.join("; ");
}

/**
 * @typedef {{status: number, ok: boolean, headers: Headers, json(): Promise<any>}} HttpResponse
 * @typedef {{http: (url: string, options?: any) => Promise<HttpResponse>}} Ctx
 * @typedef {{body: any, date: string | null} | {miss: any, status?: number}} Read
 * @typedef {{name: string, target: Record<string, any>, content: any}} Checked
 */

/**
 * Builds the actions group.
 * @param {{
 *   read: (ctx: Ctx, path: string) => Promise<Read>,
 *   failed: (miss: any) => Record<string, any>,
 *   write: (ctx: Ctx, method: string, path: string, body: unknown) => Promise<HttpResponse>,
 *   base: () => string,
 *   cloud: () => boolean,
 * }} deps
 */
export function createActions({ read, failed, write, base, cloud }) {
  /** @param {string} key */
  const browse = (key) => `${base()}/browse/${key}`;

  /** @param {Read} r */
  const missing = (r) => "miss" in r && r.miss?.code === "not_found";

  /**
   * GET a path: the body, or the failure; `gone` is used for 404.
   * @param {Ctx} ctx @param {string} p @param {() => Record<string, any>} [gone]
   */
  async function get(ctx, p, gone) {
    const r = await read(ctx, p);
    if (missing(r) && gone) return { failed: gone() };
    if ("miss" in r) return { failed: failed(r.miss) };
    return { body: r.body };
  }

  /** @param {Ctx} ctx @param {string} key @param {string} field */
  const issueExists = (ctx, key, field) =>
    get(ctx, `/issue/${key}${ISSUE}`, () =>
      invalid(`issue ${key} does not exist`, field),
    );

  /**
   * The draft checked against its action's schemas, and ADF refused on Data
   * Center.
   * @param {any} params @returns {Checked | {failed: Record<string, any>}}
   */
  function checked(params) {
    const def = ACTIONS.find((a) => a.name === params?.action);
    if (!def) {
      return {
        failed: invalid(
          "action is not one this integration declares",
          "/action",
        ),
      };
    }
    const e =
      schemaError(def.target_schema, params.target, "/target") ??
      schemaError(def.content_schema, params.content, "/content");
    if (e) return { failed: invalid(e.reason, e.field) };
    const withDescription = fielded(def.name);
    const raw = withDescription
      ? params.content.description
      : def.name === "issue.link"
        ? undefined
        : params.content;
    const at = withDescription ? "/content/description" : "/content";
    const inString = adfInString(raw);
    if (inString) {
      const bad = schemaError(ADF, inString, at);
      if (bad) {
        return {
          failed: invalid(
            `${bad.reason} (the string holds an ADF document)`,
            bad.field,
          ),
        };
      }
    }
    const content = !inString
      ? params.content
      : withDescription
        ? { ...params.content, description: inString }
        : inString;
    if (!cloud()) {
      const c = content;
      const adfAt = !withDescription
        ? isAdf(c)
          ? ""
          : null
        : isAdf(c.description)
          ? "/description"
          : null;
      if (adfAt !== null) {
        return {
          failed: invalid(
            "ADF content needs Jira Cloud (auth basic); send Markdown text instead",
            `/content${adfAt}`,
          ),
        };
      }
    }
    return { name: def.name, target: params.target, content };
  }

  /** A comment or description body in the format the API takes. @param {unknown} v */
  const body = (v) =>
    !cloud() ? v : typeof v === "string" ? markdownToAdf(v) : asBody(v);

  /**
   * The text a body will read as once sent, as Markdown: an ADF document,
   * or Markdown sent as ADF, converted back; text on Data Center unchanged.
   * @param {unknown} v
   */
  function bodyText(v) {
    const sent = body(v);
    const text =
      typeof sent === "string"
        ? sent
        : adfToMarkdown(/** @type {any} */ (sent));
    return text.length > MAX_PREVIEW_TEXT
      ? `${text.slice(0, MAX_PREVIEW_TEXT - 40)}\n\n(cut: the text is longer)`
      : text;
  }

  /**
   * The Jira `fields` object for content of issue.create or issue.edit.
   * @param {Record<string, any>} c
   */
  function issueFields(c) {
    /** @type {Record<string, unknown>} */
    const out = {};
    if (c.summary !== undefined) out.summary = c.summary;
    if (c.description !== undefined) out.description = body(c.description);
    if (c.parent !== undefined) out.parent = { key: c.parent };
    if (c.labels !== undefined) out.labels = c.labels;
    if (c.assignee !== undefined) {
      out.assignee = cloud() ? { accountId: c.assignee } : { name: c.assignee };
    }
    Object.assign(out, c.fields ?? {});
    return out;
  }

  /**
   * Preview lines for the fields an issue.create or issue.edit sets. A custom
   * field shows its name and readable value when `meta` (editmeta or the
   * field list) has them, and its id otherwise.
   * @param {Record<string, any>} c @param {Record<string, any>} meta
   * @param {Record<string, string>} [labels] Issue labels by key, for parent.
   * @param {Record<string, string>} [words] Ready-made values by field id (teams).
   */
  function fieldLines(c, meta, labels = {}, words = {}) {
    /** @type {string[]} */
    const lines = [];
    for (const k of NAMED) {
      if (c[k] === undefined) continue;
      if (k === "description") {
        const n = bodyText(c.description).split("\n").length;
        lines.push(
          `Description: ${n} ${n === 1 ? "line" : "lines"}, shown as the text`,
        );
      } else if (k === "labels") {
        lines.push(`Labels: ${c.labels.join(", ") || "none"}`);
      } else if (k === "parent") {
        lines.push(`Parent: ${labels[c.parent] ?? c.parent}`);
      } else {
        lines.push(`${k[0].toUpperCase()}${k.slice(1)}: ${shown(c[k])}`);
      }
    }
    for (const [id, v] of Object.entries(c.fields ?? {})) {
      lines.push(
        `${fieldName(id, meta)}: ${words[id] ?? readable(v, meta[id])}`,
      );
    }
    return lines.map((l) => l.slice(0, MAX_LINE));
  }

  /** A field's name from `meta`, or its id. @param {string} id @param {Record<string, any>} meta */
  const fieldName = (id, meta) =>
    typeof meta[id]?.name === "string" ? `${meta[id].name}` : id;

  /**
   * The fields of an issue's editmeta by id, for names and allowed values;
   * empty when the read fails, so the preview shows ids.
   * @param {Ctx} ctx @param {string} key
   */
  async function editMeta(ctx, key) {
    const r = await read(ctx, `/issue/${key}/editmeta`);
    const fields = "body" in r ? r.body?.fields : undefined;
    return isObject(fields) ? fields : {};
  }

  /**
   * Field names by id from the field list, for an issue.create preview;
   * empty when the read fails.
   * @param {Ctx} ctx
   */
  async function fieldList(ctx) {
    const r = await read(ctx, "/field");
    /** @type {Record<string, {name: string, schema?: any}>} */
    const out = {};
    for (const x of "body" in r && Array.isArray(r.body) ? r.body : []) {
      if (typeof x?.id === "string" && typeof x?.name === "string") {
        out[x.id] = { name: x.name, ...(x.schema ? { schema: x.schema } : {}) };
      }
    }
    return out;
  }

  /**
   * The name of the team with id `team` in field `id`, from the first issue
   * that has it: Jira has no read that resolves a team id on its own with
   * this plugin's credentials. Empty when no issue has the team or the read
   * fails.
   * @param {Ctx} ctx @param {string} id @param {string} team
   */
  async function teamName(ctx, id, team) {
    const n = /^customfield_(\d+)$/.exec(id)?.[1];
    if (!n) return "";
    const q = `jql=${encodeURIComponent(`cf[${n}] = "${team.replace(/["\\]/g, "")}"`)}&fields=${id}&maxResults=1`;
    const r = await read(ctx, cloud() ? `/search/jql?${q}` : `/search?${q}`);
    const found = "body" in r ? r.body?.issues?.[0]?.fields?.[id] : undefined;
    return typeof found?.name === "string" ? found.name : "";
  }

  /**
   * Team fields in `c.fields` by id as preview text: the team's name, and
   * for an edit `from <current> to <new>`. A value whose name cannot be read
   * is left out, so the line shows the id.
   * @param {Ctx} ctx @param {Record<string, any>} c @param {Record<string, any>} meta
   * @param {string} [key] The issue being edited.
   */
  async function teamWords(ctx, c, meta, key) {
    /** @type {Record<string, string>} */
    const out = {};
    const ids = Object.keys(c.fields ?? {}).filter(
      (id) => isTeam(meta[id]) && typeof c.fields[id] === "string",
    );
    if (ids.length === 0) return out;
    /** @type {any} */
    let current;
    if (key) {
      const r = await read(ctx, `/issue/${key}?fields=${ids.join(",")}`);
      current = "body" in r ? r.body?.fields : undefined;
    }
    for (const id of ids) {
      const now = current?.[id];
      const was = typeof now?.name === "string" ? now.name : "";
      const to =
        now?.id === c.fields[id] && was
          ? was
          : await teamName(ctx, id, c.fields[id]);
      if (!to) continue;
      out[id] =
        current === undefined || now?.id === c.fields[id]
          ? to
          : `from ${was || (now ? now.id : "none")} to ${to}`;
    }
    return out;
  }

  /**
   * The issue's `<key>: <summary>` label and status name, read for a preview.
   * @param {Ctx} ctx @param {string} key
   */
  async function issueInfo(ctx, key) {
    const r = await read(ctx, `/issue/${key}${ISSUE}`);
    const fields = "body" in r ? r.body?.fields : undefined;
    const summary = String(fields?.summary ?? "");
    return {
      label: (summary ? `${key}: ${summary}` : key).slice(0, 300),
      status: String(fields?.status?.name ?? ""),
    };
  }

  /** @param {Ctx} ctx @param {string} key the issue key and summary for a label */
  const label = async (ctx, key) => (await issueInfo(ctx, key)).label;

  /** The link types the tracker knows. @param {Ctx} ctx */
  async function linkTypes(ctx) {
    const r = await get(ctx, "/issueLinkType");
    if ("failed" in r) return r;
    const types = Array.isArray(r.body?.issueLinkTypes)
      ? r.body.issueLinkTypes.filter(
          (/** @type {any} */ x) => typeof x?.name === "string",
        )
      : [];
    return { types };
  }

  /** @type {Record<string, (ctx: Ctx, t: Record<string, any>, content: any) => Promise<Record<string, any>>>} */
  const validators = {
    async "comment.add"(ctx, t) {
      const r = await issueExists(ctx, t.key, "/target/key");
      return "failed" in r ? r.failed : { ok: true };
    },

    async "issue.transition"(ctx, t) {
      const r = await get(ctx, `/issue/${t.key}/transitions`, () =>
        invalid(`issue ${t.key} does not exist`, "/target/key"),
      );
      if ("failed" in r) return r.failed;
      const names = (
        Array.isArray(r.body?.transitions) ? r.body.transitions : []
      )
        .map((/** @type {any} */ x) => x?.name)
        .filter((/** @type {unknown} */ n) => typeof n === "string");
      if (!names.includes(t.to)) {
        return invalid(
          `"${t.to}" is not an available transition of ${t.key} now; available: ${names.join(", ") || "none"}`,
          "/target/to",
        );
      }
      return { ok: true };
    },

    async "issue.edit"(ctx, t, c) {
      const r = await get(ctx, `/issue/${t.key}/editmeta`, () =>
        invalid(`issue ${t.key} does not exist`, "/target/key"),
      );
      if ("failed" in r) return r.failed;
      const editable = isObject(r.body?.fields) ? r.body.fields : {};
      const named = [
        ...NAMED.filter((k) => c[k] !== undefined).map((k) => [
          k,
          `/content/${k}`,
        ]),
        ...Object.keys(c.fields ?? {}).map((k) => [k, `/content/fields/${k}`]),
      ];
      for (const [id, at] of named) {
        if (!Object.hasOwn(editable, id)) {
          return invalid(`field ${id} is not editable on ${t.key}`, at);
        }
      }
      if (c.parent !== undefined) {
        const p = await issueExists(ctx, c.parent, "/content/parent");
        if ("failed" in p) return p.failed;
      }
      return { ok: true };
    },

    async "issue.create"(ctx, t) {
      const r = await get(ctx, `/project/${t.project}`, () =>
        invalid(`project ${t.project} does not exist`, "/target/project"),
      );
      if ("failed" in r) return r.failed;
      const types = (
        Array.isArray(r.body?.issueTypes) ? r.body.issueTypes : []
      ).map((/** @type {any} */ x) => x?.name);
      if (!types.includes(t.type)) {
        return invalid(
          `project ${t.project} has no issue type "${t.type}"`,
          "/target/type",
        );
      }
      if (t.parent !== undefined) {
        const p = await issueExists(ctx, t.parent, "/target/parent");
        if ("failed" in p) return p.failed;
      }
      return { ok: true };
    },

    async "issue.link"(ctx, t) {
      if (t.inward === t.outward) {
        return invalid(
          "an issue cannot be linked to itself",
          "/target/outward",
        );
      }
      const lt = await linkTypes(ctx);
      if ("failed" in lt) return lt.failed;
      const names = lt.types.map((/** @type {any} */ x) => x.name);
      if (!names.includes(t.type)) {
        return invalid(
          `"${t.type}" is not a link type; available: ${names.join(", ") || "none"}`,
          "/target/type",
        );
      }
      for (const k of ["inward", "outward"]) {
        const r = await issueExists(ctx, t[k], `/target/${k}`);
        if ("failed" in r) return r.failed;
      }
      return { ok: true };
    },
  };

  /** @type {Record<string, (ctx: Ctx, t: Record<string, any>, content: any) => Promise<Record<string, any>>>} */
  const previews = {
    async "comment.add"(ctx, t, c) {
      return {
        title: `Comment on ${t.key}`,
        target_label: await label(ctx, t.key),
        url: browse(t.key),
        text: bodyText(c),
      };
    },

    async "issue.transition"(ctx, t, c) {
      const info = await issueInfo(ctx, t.key);
      const r = await read(ctx, `/issue/${t.key}/transitions`);
      const found = (
        "body" in r && Array.isArray(r.body?.transitions)
          ? r.body.transitions
          : []
      ).find((/** @type {any} */ x) => x?.name === t.to);
      const to = String(found?.to?.name ?? "");
      return {
        title: `Transition ${t.key}: ${t.to}`.slice(0, 200),
        target_label: info.label,
        url: browse(t.key),
        lines: [
          `Status: ${info.status || "unknown"} → ${to || "unknown"} (transition "${t.to}")`.slice(
            0,
            MAX_LINE,
          ),
          c === "" ? "No comment" : "With a comment, shown as the text",
        ],
        ...(c === "" ? {} : { text: bodyText(c) }),
      };
    },

    async "issue.edit"(ctx, t, c) {
      const custom = Object.keys(c.fields ?? {});
      const meta = custom.length > 0 ? await editMeta(ctx, t.key) : {};
      const names = [
        ...NAMED.filter((k) => c[k] !== undefined),
        ...custom.map((id) => fieldName(id, meta)),
      ];
      const parent =
        c.parent === undefined
          ? {}
          : { [c.parent]: await label(ctx, c.parent) };
      return {
        title: `Edit ${t.key}: ${names.join(", ")}`.slice(0, 200),
        target_label: await label(ctx, t.key),
        url: browse(t.key),
        lines: fieldLines(
          c,
          meta,
          parent,
          await teamWords(ctx, c, meta, t.key),
        ),
        ...(c.description === undefined
          ? {}
          : { text: bodyText(c.description) }),
      };
    },

    async "issue.create"(ctx, t, c) {
      const meta =
        Object.keys(c.fields ?? {}).length > 0 ? await fieldList(ctx) : {};
      const parent = t.parent === undefined ? null : await label(ctx, t.parent);
      return {
        title: `Create ${t.type} in ${t.project}: ${c.summary}`.slice(0, 200),
        target_label:
          `${t.project} ${t.type}${t.parent ? ` under ${t.parent}` : ""}`.slice(
            0,
            300,
          ),
        url: browse(t.parent ?? t.project),
        lines: [
          `Project: ${t.project}`,
          `Issue type: ${t.type}`,
          ...(parent === null ? [] : [`Parent: ${parent}`]),
          ...fieldLines(c, meta, {}, await teamWords(ctx, c, meta)),
        ].map((l) => l.slice(0, MAX_LINE)),
        ...(c.description === undefined
          ? {}
          : { text: bodyText(c.description) }),
      };
    },

    async "issue.link"(ctx, t) {
      const lt = await linkTypes(ctx);
      if ("failed" in lt) return lt;
      const type = lt.types.find((/** @type {any} */ x) => x.name === t.type);
      const inward = await label(ctx, t.inward);
      const outward = await label(ctx, t.outward);
      return {
        title: `Link ${t.inward} and ${t.outward}: ${t.type}`.slice(0, 200),
        target_label: `${t.inward}, ${t.outward}`,
        url: browse(t.inward),
        lines: [
          `Inward issue ${inward}`.slice(0, MAX_LINE),
          `Outward issue ${outward}`.slice(0, MAX_LINE),
          `${t.type}: inward "${String(type?.inward ?? "")}", outward "${String(type?.outward ?? "")}"`.slice(
            0,
            MAX_LINE,
          ),
        ],
      };
    },
  };

  /**
   * Sends a write request; the parsed response (null when empty) and the
   * response, or the send failure.
   * @param {Ctx} ctx @param {string} verb @param {string} p @param {unknown} payload
   */
  async function send(ctx, verb, p, payload) {
    let res;
    try {
      res = await write(ctx, verb, p, payload);
    } catch {
      return {
        failed: fail(
          "unavailable",
          "the tracker could not be reached; the outcome is unknown",
        ),
      };
    }
    const parsed = await res.json().catch(() => null);
    if (res.ok) return { body: parsed, res };
    if (res.status === 429) {
      const after = Number(res.headers.get("retry-after"));
      return {
        failed: {
          ok: false,
          code: "rate_limited",
          reason: "the tracker's rate limit was reached",
          retry_after_s:
            Number.isFinite(after) && after > 0 ? Math.ceil(after) : 60,
        },
      };
    }
    const detail = jiraErrors(parsed);
    const reason =
      `the tracker answered ${res.status}${detail ? `: ${detail}` : ""}`.slice(
        0,
        MAX_REASON,
      );
    const code =
      res.status === 400 || res.status === 404
        ? "invalid"
        : res.status === 409
          ? "conflict"
          : res.status === 401 || res.status === 403
            ? "unauthorized"
            : res.status >= 500
              ? "unavailable"
              : "internal";
    return { failed: fail(code, reason) };
  }

  /** @param {string} key @param {string} [id] */
  const done = (key, id = key) => ({
    ok: true,
    url: browse(key),
    external_id: id,
  });

  /** @type {Record<string, (ctx: Ctx, t: Record<string, any>, content: any) => Promise<Record<string, any>>>} */
  const senders = {
    async "comment.add"(ctx, t, c) {
      const r = await send(ctx, "POST", `/issue/${t.key}/comment`, {
        body: body(c),
      });
      if ("failed" in r) return r.failed;
      const id = String(r.body?.id ?? "");
      return {
        ok: true,
        url: id ? `${browse(t.key)}?focusedCommentId=${id}` : browse(t.key),
        external_id: id,
      };
    },

    async "issue.transition"(ctx, t, c) {
      const r = await get(ctx, `/issue/${t.key}/transitions`, () =>
        invalid(`issue ${t.key} does not exist`, "/target/key"),
      );
      if ("failed" in r) return r.failed;
      const found = (
        Array.isArray(r.body?.transitions) ? r.body.transitions : []
      ).find((/** @type {any} */ x) => x?.name === t.to);
      if (!found || typeof found.id !== "string") {
        return fail(
          "conflict",
          `"${t.to}" is no longer an available transition of ${t.key}`,
        );
      }
      /** @type {Record<string, unknown>} */
      const payload = { transition: { id: found.id } };
      if (c !== "") payload.update = { comment: [{ add: { body: body(c) } }] };
      const s = await send(ctx, "POST", `/issue/${t.key}/transitions`, payload);
      return "failed" in s ? s.failed : done(t.key);
    },

    async "issue.edit"(ctx, t, c) {
      const s = await send(ctx, "PUT", `/issue/${t.key}`, {
        fields: issueFields(c),
      });
      return "failed" in s ? s.failed : done(t.key);
    },

    async "issue.create"(ctx, t, c) {
      // The type goes by id: a project may have two types of one name.
      const r = await get(ctx, `/project/${t.project}`, () =>
        invalid(`project ${t.project} does not exist`, "/target/project"),
      );
      if ("failed" in r) return r.failed;
      const type = (
        Array.isArray(r.body?.issueTypes) ? r.body.issueTypes : []
      ).find((/** @type {any} */ x) => x?.name === t.type);
      if (!type || typeof type.id !== "string") {
        return invalid(
          `project ${t.project} has no issue type "${t.type}"`,
          "/target/type",
        );
      }
      const s = await send(ctx, "POST", "/issue", {
        fields: {
          project: { key: t.project },
          issuetype: { id: type.id },
          ...(t.parent ? { parent: { key: t.parent } } : {}),
          ...issueFields(c),
        },
      });
      if ("failed" in s) return s.failed;
      const key = String(s.body?.key ?? "");
      return key
        ? done(key)
        : fail("internal", "the tracker returned no issue key");
    },

    async "issue.link"(ctx, t) {
      const s = await send(ctx, "POST", "/issueLink", {
        type: { name: t.type },
        inwardIssue: { key: t.inward },
        outwardIssue: { key: t.outward },
      });
      if ("failed" in s) return s.failed;
      const id = /\/issueLink\/(\d+)$/.exec(
        String(s.res.headers.get("location") ?? ""),
      )?.[1];
      return done(t.inward, id ?? `${t.inward}/${t.type}/${t.outward}`);
    },
  };

  /**
   * @param {Record<string, Function>} table
   * @param {(r: Record<string, any>) => Record<string, any>} wrap
   */
  const method =
    (table, wrap = (r) => r) =>
    /** @param {any} params @param {Ctx} ctx */
    async (params, ctx) => {
      const c = checked(params);
      if ("failed" in c) return c.failed;
      const r = await table[c.name](ctx, c.target, c.content);
      if ("failed" in r) return r.failed;
      if (r.ok === false) return r;
      return wrap(r);
    };

  return {
    /** Offline. @param {any} [_params] @param {Ctx} [_ctx] */
    async list(_params, _ctx) {
      return { ok: true, actions: structuredClone(ACTIONS) };
    },
    validate: method(validators),
    preview: method(previews, (preview) => ({ ok: true, preview })),
    send: method(senders),
  };
}

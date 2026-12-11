// integration-confluence (plugin/integration.md 8): the page.create and
// page.update outbox actions for Confluence Cloud. Pages are read and written
// with the v2 API, the body as ADF converted from Markdown; labels are added
// with the v1 API, which is the only one that writes them.
import {
  adfToMarkdown,
  markdownToAdf,
} from "../../integration-jira/src/adf.js";

const V2 = "/wiki/api/v2";
const V1 = "/wiki/rest/api";
const SPACE = "^~?[A-Za-z0-9]{1,255}$";
const PAGE_ID = "^[1-9][0-9]{0,19}$";
const MAX_BODY = 200000;
/** The longest preview `text`; longer text is cut with a note. */
const MAX_PREVIEW_TEXT = 65536;
const MAX_LINE = 400;
const MAX_REASON = 300;
const DEFAULT_RETRY_S = 60;
const EMAIL = /^[^\s@:]+@[^\s@:]+\.[^\s@:]+$/;

/** @param {string[]} required @param {Record<string, any>} properties */
const objectSchema = (required, properties) => ({
  type: "object",
  required,
  additionalProperties: false,
  properties,
});

const CONTENT = objectSchema(["title", "body"], {
  title: {
    type: "string",
    minLength: 1,
    maxLength: 255,
    pattern: "^[^\\r\\n]+$",
  },
  body: { type: "string", minLength: 1, maxLength: MAX_BODY },
  labels: {
    type: "array",
    maxItems: 20,
    uniqueItems: true,
    items: { type: "string", minLength: 1, maxLength: 255, pattern: "^\\S+$" },
  },
});

/** integration.md 8, actions table. */
const ACTIONS = Object.freeze([
  {
    name: "page.create",
    summary:
      "Create a page in a space, under a parent page if given; the content is its title, Markdown body and labels",
    target_schema: objectSchema(["space"], {
      space: { type: "string", pattern: SPACE },
      parent: { type: "string", pattern: PAGE_ID },
    }),
    content_schema: CONTENT,
  },
  {
    name: "page.update",
    summary:
      "Replace a page's title and body with new ones; labels are added. version is set by validate",
    target_schema: objectSchema(["id"], {
      id: { type: "string", pattern: PAGE_ID },
      version: { type: "integer", minimum: 1 },
    }),
    content_schema: CONTENT,
  },
]);

/**
 * @typedef {{status: number, ok: boolean, headers: Headers, json(): Promise<any>}} HttpResponse
 * @typedef {{http: (url: string, options?: any) => Promise<HttpResponse>}} Ctx
 * @typedef {{name: string, target: Record<string, any>, content: {title: string, body: string, labels?: string[]}}} Checked
 */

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
  if (schema.type === "object") {
    if (!isObject(value)) return bad("must be an object");
    for (const k of schema.required) {
      if (!(k in value))
        return { reason: `${at}/${k} is required`, field: `${at}/${k}` };
    }
    for (const [k, v] of Object.entries(value)) {
      const sub = schema.properties[k];
      if (!sub)
        return { reason: `${at}/${k} is not allowed`, field: `${at}/${k}` };
      const e = schemaError(sub, v, `${at}/${k}`);
      if (e) return e;
    }
    return null;
  }
  if (schema.type === "array") {
    if (!Array.isArray(value)) return bad("must be a list");
    if (value.length > schema.maxItems)
      return bad(`must have at most ${schema.maxItems} items`);
    if (new Set(value).size !== value.length)
      return bad("must not repeat an item");
    for (const [i, v] of value.entries()) {
      const e = schemaError(schema.items, v, `${at}/${i}`);
      if (e) return e;
    }
    return null;
  }
  if (schema.type === "integer") {
    if (!Number.isInteger(value) || Number(value) < schema.minimum)
      return bad(`must be a whole number of at least ${schema.minimum}`);
    return null;
  }
  if (typeof value !== "string") return bad("must be a string");
  if (value.length < schema.minLength)
    return bad(schema.minLength === 1 ? "must not be empty" : "is too short");
  if (value.length > schema.maxLength) return bad("is too long");
  if (schema.pattern && !new RegExp(schema.pattern).test(value))
    return bad(
      schema.pattern === SPACE
        ? "must be a space key like ENG"
        : schema.pattern === PAGE_ID
          ? "must be a page id like 123456"
          : "has the wrong form",
    );
  return null;
}

/** The draft checked against its action's schemas. @param {any} params @returns {Checked | {failed: Record<string, any>}} */
function checked(params) {
  const def = ACTIONS.find((a) => a.name === params?.action);
  if (!def) {
    return {
      failed: invalid("action is not one this integration declares", "/action"),
    };
  }
  const e =
    schemaError(def.target_schema, params.target, "/target") ??
    schemaError(def.content_schema, params.content, "/content");
  if (e) return { failed: invalid(e.reason, e.field) };
  return { name: def.name, target: params.target, content: params.content };
}

/** The page body as the API takes it: ADF, as a JSON string. @param {string} md */
const pageBody = (md) => ({
  representation: "atlas_doc_format",
  value: JSON.stringify(markdownToAdf(md, { tables: true })),
});

/**
 * The body as it will read once sent, as Markdown: converted to ADF as for
 * sending and back.
 * @param {string} md
 */
function bodyText(md) {
  const text = adfToMarkdown(markdownToAdf(md, { tables: true }));
  return text.length > MAX_PREVIEW_TEXT
    ? `${text.slice(0, MAX_PREVIEW_TEXT - 40)}\n\n(cut: the text is longer)`
    : text;
}

/** The first line of a value, cut for a preview line. @param {unknown} v */
const shown = (v) =>
  String(v ?? "")
    .split(/\r?\n/)[0]
    .slice(0, 200);

/**
 * Confluence's error text from a failed response body: v2 lists `errors`,
 * v1 has a `message`.
 * @param {any} body
 */
function confluenceErrors(body) {
  const messages = [
    ...(Array.isArray(body?.errors) ? body.errors : []).map(
      (/** @type {any} */ e) => e?.detail || e?.title || e?.message,
    ),
    body?.message,
  ].filter((m) => typeof m === "string" && m);
  return messages.join("; ");
}

/** @param {HttpResponse} res */
function retryAfter(res) {
  const after = Number(res.headers.get("retry-after"));
  return Number.isFinite(after) && after > 0
    ? Math.ceil(after)
    : DEFAULT_RETRY_S;
}

/**
 * Builds the plugin implementation for `serve`.
 */
export function createPlugin() {
  let base = "";
  let me = "";
  let token = "";

  /** `<me>:<token>`, or the token unchanged when it already holds `<email>:<token>`. */
  const authorization = () =>
    `Basic ${Buffer.from(token.includes(":") ? token : `${me}:${token}`).toString("base64")}`;

  /**
   * One request; a JSON body when `payload` is given.
   * @param {Ctx} ctx @param {string} method @param {string} path @param {unknown} [payload]
   */
  function request(ctx, method, path, payload = undefined) {
    return ctx.http(`${base}${path}`, {
      method,
      headers: {
        authorization: authorization(),
        accept: "application/json",
        ...(payload === undefined
          ? {}
          : { "content-type": "application/json" }),
      },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    });
  }

  /**
   * GET a path: the body, or the failure; `gone` is used for 404.
   * @param {Ctx} ctx @param {string} path @param {() => Record<string, any>} [gone]
   * @returns {Promise<{body: any} | {failed: Record<string, any>}>}
   */
  async function get(ctx, path, gone) {
    let res;
    try {
      res = await request(ctx, "GET", path);
    } catch {
      return {
        failed: fail("unavailable", "Confluence could not be reached"),
      };
    }
    if (res.ok) {
      try {
        return { body: await res.json() };
      } catch {
        return { failed: fail("internal", "Confluence sent unreadable JSON") };
      }
    }
    if (res.status === 404 && gone) return { failed: gone() };
    return { failed: failure(res, await res.json().catch(() => null)) };
  }

  /**
   * A failed response as a result.
   * @param {HttpResponse} res @param {any} parsed
   */
  function failure(res, parsed) {
    if (res.status === 429) {
      return {
        ok: false,
        code: "rate_limited",
        reason: "Confluence's rate limit was reached",
        retry_after_s: retryAfter(res),
      };
    }
    const detail = confluenceErrors(parsed);
    const reason =
      `Confluence answered ${res.status}${detail ? `: ${detail}` : ""}`.slice(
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
    return fail(code, reason);
  }

  /**
   * Sends a write: the parsed response, or the failure.
   * @param {Ctx} ctx @param {string} method @param {string} path @param {unknown} payload
   * @returns {Promise<{body: any} | {failed: Record<string, any>}>}
   */
  async function write(ctx, method, path, payload) {
    let res;
    try {
      res = await request(ctx, method, path, payload);
    } catch {
      return {
        failed: fail(
          "unavailable",
          "Confluence could not be reached; the outcome is unknown",
        ),
      };
    }
    const parsed = await res.json().catch(() => null);
    if (res.ok) return { body: parsed };
    return { failed: failure(res, parsed) };
  }

  /** @param {any} page */
  const pageUrl = (page) => {
    const webui = page?._links?.webui;
    return typeof webui === "string" && webui.startsWith("/")
      ? `${base}/wiki${webui}`
      : `${base}/wiki/pages/viewpage.action?pageId=${page?.id}`;
  };

  /** @param {any} space */
  const spaceUrl = (space) => {
    const webui = space?._links?.webui;
    return typeof webui === "string" && webui.startsWith("/")
      ? `${base}/wiki${webui}`
      : `${base}/wiki/spaces/${encodeURIComponent(String(space?.key ?? ""))}`;
  };

  /** `<name> (<KEY>)`, or the key alone. @param {any} space @param {string} key */
  const spaceLabel = (space, key) =>
    typeof space?.name === "string" && space.name
      ? `${space.name} (${key})`
      : key;

  /** A space by key. @param {Ctx} ctx @param {string} key */
  async function spaceByKey(ctx, key) {
    const r = await get(ctx, `${V2}/spaces?keys=${encodeURIComponent(key)}`);
    if ("failed" in r) return r;
    const space = (Array.isArray(r.body?.results) ? r.body.results : []).find(
      (/** @type {any} */ s) =>
        typeof s?.id === "string" &&
        String(s.key).toLowerCase() === key.toLowerCase(),
    );
    return space
      ? { space }
      : {
          failed: invalid(
            `space ${key} does not exist or is not readable`,
            "/target/space",
          ),
        };
  }

  /** @param {Ctx} ctx @param {string} id @param {string} field */
  const page = (ctx, id, field) =>
    get(ctx, `${V2}/pages/${id}`, () =>
      invalid(`page ${id} does not exist or is not readable`, field),
    );

  /**
   * A current page other than `except` with this title in the space; space
   * titles are unique, so Confluence refuses a second one.
   * @param {Ctx} ctx @param {string} spaceId @param {string} title @param {string} [except]
   */
  async function titleTaken(ctx, spaceId, title, except = "") {
    const r = await get(
      ctx,
      `${V2}/pages?space-id=${spaceId}&title=${encodeURIComponent(title)}&status=current`,
    );
    if ("failed" in r) return r;
    const found = (Array.isArray(r.body?.results) ? r.body.results : []).find(
      (/** @type {any} */ p) => p?.title === title && String(p?.id) !== except,
    );
    return { found: found ?? null };
  }

  /** @param {any} p */
  const versionOf = (p) => Number(p?.version?.number);

  /**
   * Adds labels to a page that has been written; a failure names the page,
   * which exists.
   * @param {Ctx} ctx @param {string} id @param {string} url @param {string[] | undefined} labels
   */
  async function addLabels(ctx, id, url, labels) {
    if (!labels?.length) return null;
    const r = await write(
      ctx,
      "POST",
      `${V1}/content/${id}/label`,
      labels.map((name) => ({ prefix: "global", name })),
    );
    if (!("failed" in r)) return null;
    return {
      ...r.failed,
      reason:
        `The page was written (${url}), but adding the labels failed: ${r.failed.reason}`.slice(
          0,
          MAX_REASON,
        ),
    };
  }

  /** @param {Checked["content"]} c */
  const contentLines = (c) => [
    ...(c.labels?.length ? [`Labels: ${c.labels.join(", ")}`] : []),
    `Body: ${bodyText(c.body).split("\n").length} lines, shown as the text`,
  ];

  /** @type {Record<string, (ctx: Ctx, t: Record<string, any>, c: Checked["content"]) => Promise<Record<string, any>>>} */
  const validators = {
    async "page.create"(ctx, t, c) {
      const s = await spaceByKey(ctx, t.space);
      if ("failed" in s) return s.failed;
      if (t.parent !== undefined) {
        const p = await page(ctx, t.parent, "/target/parent");
        if ("failed" in p) return p.failed;
        if (String(p.body?.spaceId) !== s.space.id) {
          return invalid(
            `page ${t.parent} is not in space ${t.space}`,
            "/target/parent",
          );
        }
      }
      const taken = await titleTaken(ctx, s.space.id, c.title);
      if ("failed" in taken) return taken.failed;
      if (taken.found) {
        return invalid(
          `a page titled "${shown(c.title)}" already exists in ${t.space}`,
          "/content/title",
        );
      }
      return { ok: true };
    },

    async "page.update"(ctx, t, c) {
      const p = await page(ctx, t.id, "/target/id");
      if ("failed" in p) return p.failed;
      const now = versionOf(p.body);
      if (!Number.isInteger(now)) {
        return fail("internal", `Confluence gave no version for page ${t.id}`);
      }
      if (t.version !== undefined && t.version !== now) {
        return fail(
          "conflict",
          `page ${t.id} has changed since the draft (version ${t.version}, now ${now})`,
        );
      }
      if (c.title !== p.body?.title) {
        const taken = await titleTaken(
          ctx,
          String(p.body?.spaceId),
          c.title,
          t.id,
        );
        if ("failed" in taken) return taken.failed;
        if (taken.found) {
          return invalid(
            `another page titled "${shown(c.title)}" already exists in the space`,
            "/content/title",
          );
        }
      }
      return { ok: true, target: { id: t.id, version: now } };
    },
  };

  /** @type {Record<string, (ctx: Ctx, t: Record<string, any>, c: Checked["content"]) => Promise<Record<string, any>>>} */
  const previews = {
    async "page.create"(ctx, t, c) {
      const s = await spaceByKey(ctx, t.space);
      const space = "space" in s ? s.space : null;
      const parent =
        t.parent === undefined ? null : await page(ctx, t.parent, "");
      const parentPage = parent && "body" in parent ? parent.body : null;
      const parentTitle = parentPage
        ? shown(parentPage.title) || `page ${t.parent}`
        : `page ${t.parent}`;
      return {
        title: `Create a page in ${t.space}: ${shown(c.title)}`.slice(0, 200),
        target_label: (t.parent === undefined
          ? spaceLabel(space, t.space)
          : parentTitle
        ).slice(0, 300),
        url:
          t.parent === undefined
            ? spaceUrl(space ?? { key: t.space })
            : pageUrl(parentPage ?? { id: t.parent }),
        lines: [
          "Action: create a new page",
          `Space: ${spaceLabel(space, t.space)}`,
          t.parent === undefined
            ? "Parent page: none, at the top of the space"
            : `Parent page: ${parentTitle}`,
          `Title: ${shown(c.title)}`,
          ...contentLines(c),
        ].map((l) => l.slice(0, MAX_LINE)),
        text: bodyText(c.body),
      };
    },

    async "page.update"(ctx, t, c) {
      const p = await page(ctx, t.id, "/target/id");
      if ("failed" in p) return p;
      const current = p.body ?? {};
      const now = versionOf(current);
      const s = await get(ctx, `${V2}/spaces/${current.spaceId}`);
      const space = "body" in s ? s.body : null;
      const key = String(space?.key ?? current.spaceId ?? "");
      const parentId =
        current.parentType === "page" && current.parentId
          ? String(current.parentId)
          : "";
      const parent = parentId ? await page(ctx, parentId, "") : null;
      const parentTitle =
        parent && "body" in parent ? shown(parent.body?.title) : "";
      return {
        title: `Update a page: ${shown(current.title)}`.slice(0, 200),
        target_label: (shown(current.title) || `page ${t.id}`).slice(0, 300),
        url: pageUrl(current),
        lines: [
          "Action: replace the page's title and body",
          `Space: ${spaceLabel(space, key)}`,
          ...(parentId
            ? [`Parent page: ${parentTitle || `page ${parentId}`}`]
            : []),
          `Current title: ${shown(current.title)}`,
          c.title === current.title
            ? "New title: unchanged"
            : `New title: ${shown(c.title)}`,
          `Current version: ${now}; this writes version ${now + 1}`,
          ...contentLines(c),
        ].map((l) => l.slice(0, MAX_LINE)),
        text: bodyText(c.body),
      };
    },
  };

  /** @type {Record<string, (ctx: Ctx, t: Record<string, any>, c: Checked["content"]) => Promise<Record<string, any>>>} */
  const senders = {
    async "page.create"(ctx, t, c) {
      const s = await spaceByKey(ctx, t.space);
      if ("failed" in s) return s.failed;
      const r = await write(ctx, "POST", `${V2}/pages`, {
        spaceId: s.space.id,
        status: "current",
        title: c.title,
        ...(t.parent === undefined ? {} : { parentId: t.parent }),
        body: pageBody(c.body),
      });
      if ("failed" in r) return r.failed;
      const id = String(r.body?.id ?? "");
      if (!id) return fail("internal", "Confluence returned no page id");
      const url = pageUrl(r.body);
      return (
        (await addLabels(ctx, id, url, c.labels)) ?? {
          ok: true,
          url,
          external_id: id,
        }
      );
    },

    async "page.update"(ctx, t, c) {
      const p = await page(ctx, t.id, "/target/id");
      if ("failed" in p) return p.failed;
      const now = versionOf(p.body);
      if (!Number.isInteger(now)) {
        return fail("internal", `Confluence gave no version for page ${t.id}`);
      }
      if (t.version !== undefined && t.version !== now) {
        return fail(
          "conflict",
          `page ${t.id} has changed since the draft (version ${t.version}, now ${now})`,
        );
      }
      const r = await write(ctx, "PUT", `${V2}/pages/${t.id}`, {
        id: t.id,
        status: "current",
        title: c.title,
        body: pageBody(c.body),
        version: { number: now + 1 },
      });
      if ("failed" in r) return r.failed;
      const url = pageUrl(r.body ?? p.body);
      return (
        (await addLabels(ctx, t.id, url, c.labels)) ?? {
          ok: true,
          url,
          external_id: t.id,
        }
      );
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
    describe: {
      id: "integration-confluence",
      interface: "integration",
      protocol: 1,
      version: "0.1.0",
      capabilities: { refs: false, poll: false, actions: true },
      max_concurrency: 2,
    },

    /**
     * Checks the token with one cheap call (integration.md 1).
     * @param {any} params @param {Ctx} ctx
     */
    async init(params, ctx) {
      const config = isObject(params?.config) ? params.config : {};
      if (typeof config.base_url !== "string" || !config.base_url) {
        return invalid("base_url must be set", "/config/base_url");
      }
      base = config.base_url.replace(/\/+$/, "").replace(/\/wiki$/, "");
      me = typeof config.me === "string" ? config.me : "";
      const secret = params?.secrets?.tracker_token;
      token = typeof secret === "string" ? secret : "";
      if (!token) {
        return fail("unauthorized", "the secret tracker_token is not set");
      }
      if (!token.includes(":") && !EMAIL.test(me)) {
        return invalid("me must be an email address", "/config/me");
      }
      try {
        const res = await request(ctx, "GET", `${V1}/user/current`);
        if (res.status === 401) {
          return fail("unauthorized", "Confluence rejected the token");
        }
      } catch {
        // Unreachable at start-up: stay ready (integration.md 1).
      }
      return { ok: true };
    },

    actions: {
      /** Offline. @param {any} [_params] @param {Ctx} [_ctx] */
      async list(_params, _ctx) {
        return { ok: true, actions: structuredClone(ACTIONS) };
      },
      validate: method(validators),
      preview: method(previews, (preview) => ({ ok: true, preview })),
      send: method(senders),
    },
  };
}

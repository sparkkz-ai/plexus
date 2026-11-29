// integration-jira skeleton (plugin/integration.md 6, plan PD8): refs and the
// read-only part of actions (list, validate). Poll is declared absent, and
// actions.preview and actions.send are not provided, so the SDK answers them
// `unsupported` until the full integration is built.

const SYSTEM = "jira";
const API_PATH = "/rest/api/2";
const MAX_REFS = 100;
const MAX_GET = 50;
const MAX_TEXT = 100000;
const DEFAULT_RETRY_S = 60;
const LOOKUP_CONCURRENCY = 6;
const KEY = /^[A-Z][A-Z0-9]{1,9}-[1-9][0-9]*$/;
const PROJECT = /^[A-Z][A-Z0-9]{1,9}$/;
const ISSUE_FIELDS = "summary,status,parent";
// Jira status category keys: To Do is `new`, In Progress `indeterminate`.
const STATES = Object.freeze({ indeterminate: "active", done: "closed" });

/**
 * @typedef {{system: string, kind: string, id: string, role?: string}} Ref
 * @typedef {{status: number, ok: boolean, headers: Headers, json(): Promise<any>}} HttpResponse
 * @typedef {{http: (url: string, options?: any) => Promise<HttpResponse>}} Ctx
 * @typedef {{code: string} | {retryAfter: number}} Miss
 * @typedef {{body: any} | {miss: Miss}} Read
 * @typedef {{name: string, target_schema: any}} ActionDef
 */

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObject = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** @param {string} reason @param {string} field */
const invalid = (reason, field) => ({
  ok: false,
  code: "invalid",
  reason,
  field,
});

/** @param {Miss} miss */
function failed(miss) {
  if ("retryAfter" in miss) {
    return {
      ok: false,
      code: "rate_limited",
      reason: "the tracker's rate limit was reached",
      retry_after_s: miss.retryAfter,
    };
  }
  return {
    ok: false,
    code: miss.code,
    reason: `a tracker request failed (${miss.code})`,
  };
}

/**
 * A target schema whose `required` properties are strings.
 * @param {string[]} required @param {string[]} [optional]
 */
const target = (required, optional = []) => ({
  type: "object",
  required,
  additionalProperties: false,
  properties: Object.fromEntries(
    [...required, ...optional].map((k) => [k, { type: "string" }]),
  ),
});

/** integration.md 6, actions table. @type {readonly ActionDef[]} */
const ACTIONS = Object.freeze([
  { name: "comment.add", target_schema: target(["key"]) },
  { name: "issue.transition", target_schema: target(["key", "to"]) },
  { name: "issue.edit", target_schema: target(["key", "field"]) },
  {
    name: "issue.create",
    target_schema: target(["project", "type"], ["parent"]),
  },
]);

/**
 * Maps `list` through `fn`, at most `limit` at a time, keeping input order.
 * @template T, R
 * @param {T[]} list @param {number} limit @param {(v: T) => Promise<R>} fn
 * @returns {Promise<R[]>}
 */
async function mapBounded(list, limit, fn) {
  /** @type {R[]} */
  const out = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await fn(list[i]);
    }
  };
  const workers = Math.min(limit, list.length);
  await Promise.all(Array.from({ length: workers }, worker));
  return out;
}

/** @param {unknown} ref @returns {ref is Ref} */
const validRef = (ref) =>
  isObject(ref) &&
  ref.system === SYSTEM &&
  ref.kind === "issue" &&
  typeof ref.id === "string" &&
  KEY.test(ref.id);

/** Builds the plugin implementation for `serve`. */
export function createPlugin() {
  let base = "";
  let token = "";
  /** @type {RegExp | null} */
  let keyText = null;

  /** @param {Ctx} ctx @param {string} path a path under the REST API */
  function request(ctx, path) {
    return ctx.http(`${base}${API_PATH}${path}`, {
      method: "GET",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json",
      },
    });
  }

  /** @param {HttpResponse} res @returns {Miss} */
  function failure(res) {
    if (res.status === 429) {
      const after = Number(res.headers.get("retry-after"));
      return {
        retryAfter:
          Number.isFinite(after) && after > 0
            ? Math.ceil(after)
            : DEFAULT_RETRY_S,
      };
    }
    if (res.status === 404) return { code: "not_found" };
    if (res.status === 401 || res.status === 403)
      return { code: "unauthorized" };
    if (res.status >= 500) return { code: "unavailable" };
    return { code: "internal" };
  }

  /** GET a path; a failed or unreadable response becomes a miss. @param {Ctx} ctx @param {string} path @returns {Promise<Read>} */
  async function read(ctx, path) {
    let res;
    try {
      res = await request(ctx, path);
    } catch {
      return { miss: { code: "unavailable" } };
    }
    if (!res.ok) return { miss: failure(res) };
    try {
      return { body: await res.json() };
    } catch {
      return { miss: { code: "internal" } };
    }
  }

  /** @param {Read} r */
  const missing = (r) =>
    "miss" in r && "code" in r.miss && r.miss.code === "not_found";

  /**
   * One issue as a refInfo without its `ref` (integration.md 2 and 6).
   * @param {Ctx} ctx @param {string} key
   */
  async function lookup(ctx, key) {
    const r = await read(ctx, `/issue/${key}?fields=${ISSUE_FIELDS}`);
    if ("miss" in r) return r;
    const fields = isObject(r.body?.fields) ? r.body.fields : {};
    const status = isObject(fields.status) ? fields.status : {};
    const category = String(status.statusCategory?.key ?? "");
    /** @type {Record<string, any>} */
    const info = {
      ok: true,
      title: String(fields.summary ?? "").slice(0, 300) || key,
      state: Object.hasOwn(STATES, category)
        ? STATES[/** @type {keyof typeof STATES} */ (category)]
        : "open",
    };
    const label = String(status.name ?? "").slice(0, 60);
    if (label) info.state_label = label;
    info.url = `${base}/browse/${key}`;
    const parent = fields.parent?.key;
    if (typeof parent === "string" && KEY.test(parent)) {
      info.parent = { system: SYSTEM, kind: "issue", id: parent };
    }
    return { info };
  }

  /**
   * The external checks of integration.md 6 for a well-formed draft.
   * @param {Ctx} ctx @param {string} action @param {Record<string, string>} t
   */
  async function check(ctx, action, t) {
    if (action === "comment.add") {
      const r = await read(ctx, `/issue/${t.key}?fields=${ISSUE_FIELDS}`);
      if (missing(r))
        return invalid(`issue ${t.key} does not exist`, "/target/key");
      return "miss" in r ? failed(r.miss) : { ok: true };
    }
    if (action === "issue.transition") {
      const r = await read(ctx, `/issue/${t.key}/transitions`);
      if (missing(r))
        return invalid(`issue ${t.key} does not exist`, "/target/key");
      if ("miss" in r) return failed(r.miss);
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
    }
    if (action === "issue.edit") {
      const r = await read(ctx, `/issue/${t.key}/editmeta`);
      if (missing(r))
        return invalid(`issue ${t.key} does not exist`, "/target/key");
      if ("miss" in r) return failed(r.miss);
      const fields = isObject(r.body?.fields) ? r.body.fields : {};
      const editable = Object.entries(fields).some(
        ([id, meta]) => id === t.field || meta?.name === t.field,
      );
      if (!editable) {
        return invalid(
          `field "${t.field}" is not editable on ${t.key}`,
          "/target/field",
        );
      }
      return { ok: true };
    }
    const r = await read(ctx, `/project/${t.project}`);
    if (missing(r)) {
      return invalid(`project ${t.project} does not exist`, "/target/project");
    }
    if ("miss" in r) return failed(r.miss);
    const types = (
      Array.isArray(r.body?.issueTypes) ? r.body.issueTypes : []
    ).map((/** @type {any} */ x) => x?.name);
    if (!types.includes(t.type)) {
      return invalid(
        `project ${t.project} has no issue type "${t.type}"`,
        "/target/type",
      );
    }
    return { ok: true };
  }

  return {
    describe: {
      id: "integration-jira",
      interface: "integration",
      protocol: 1,
      version: "0.1.0",
      capabilities: {
        refs: true,
        poll: false,
        actions: true,
        ref_kinds: ["issue"],
      },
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
      base = config.base_url.replace(/\/+$/, "");
      const projects = (
        Array.isArray(config.projects) ? config.projects : []
      ).filter((p) => typeof p === "string" && PROJECT.test(p));
      keyText = projects.length
        ? new RegExp(
            `(?<![A-Za-z0-9_])(${projects.join("|")})-([1-9][0-9]*)(?![A-Za-z0-9_])`,
            "g",
          )
        : null;
      const secret = params?.secrets?.tracker_token;
      token = typeof secret === "string" ? secret : "";
      if (!token) {
        return {
          ok: false,
          code: "unauthorized",
          reason: "the secret tracker_token is not set",
        };
      }
      try {
        const res = await request(ctx, "/myself");
        if (res.status === 401) {
          return {
            ok: false,
            code: "unauthorized",
            reason: "the tracker rejected the token",
          };
        }
      } catch {
        // Unreachable at start-up: stay ready (integration.md 1).
      }
      return { ok: true };
    },

    refs: {
      /**
       * Bare `<KEY>-<n>` for configured projects, which also covers
       * `<base_url>/browse/<KEY>-<n>`. Makes no request.
       * @param {any} params @param {Ctx} [_ctx]
       */
      async parse(params, _ctx) {
        const text = params?.text;
        if (typeof text !== "string") {
          return invalid("text must be a string", "/text");
        }
        if (text.length > MAX_TEXT) {
          return invalid(`text is longer than ${MAX_TEXT} characters`, "/text");
        }
        const ids = keyText
          ? new Set([...text.matchAll(keyText)].map((m) => `${m[1]}-${m[2]}`))
          : new Set();
        const refs = [...ids]
          .slice(0, MAX_REFS)
          .map((id) => ({ system: SYSTEM, kind: "issue", id }));
        return { ok: true, refs };
      },

      /** @param {any} params @param {Ctx} ctx */
      async get(params, ctx) {
        const refs = params?.refs;
        if (!Array.isArray(refs) || refs.length < 1 || refs.length > MAX_GET) {
          return invalid(
            `refs must be a list of 1 to ${MAX_GET} refs`,
            "/refs",
          );
        }
        const bad = refs.findIndex((r) => !validRef(r));
        if (bad >= 0) {
          return invalid(
            "each ref must be a jira issue with id <KEY>-<number>",
            `/refs/${bad}`,
          );
        }
        const keys = [...new Set(refs.map((r) => r.id))];
        const found = await mapBounded(keys, LOOKUP_CONCURRENCY, (k) =>
          lookup(ctx, k),
        );
        const byKey = new Map(keys.map((k, i) => [k, found[i]]));
        for (const o of found) {
          if ("miss" in o && "retryAfter" in o.miss) return failed(o.miss);
        }
        const items = refs.map((ref) => {
          const o = /** @type {any} */ (byKey.get(ref.id));
          return "info" in o
            ? { ref, ...o.info }
            : { ref, ok: false, code: o.miss.code };
        });
        return { ok: true, items };
      },
    },

    actions: {
      /** @param {any} [_params] @param {Ctx} [_ctx] */
      async list(_params, _ctx) {
        return { ok: true, actions: structuredClone(ACTIONS) };
      },

      /**
       * integration.md 4.2 step 2 and the validate column of section 6.
       * Reads only; never changes the draft.
       * @param {any} params @param {Ctx} ctx
       */
      async validate(params, ctx) {
        const def = ACTIONS.find((a) => a.name === params?.action);
        if (!def)
          return invalid(
            "action is not one this integration declares",
            "/action",
          );
        const t = params.target;
        if (!isObject(t)) return invalid("target must be an object", "/target");
        if (typeof params.content !== "string") {
          return invalid("content must be a string", "/content");
        }
        const schema = def.target_schema;
        for (const k of Object.keys(t)) {
          if (!Object.hasOwn(schema.properties, k)) {
            return invalid(`target has no property ${k}`, `/target/${k}`);
          }
          if (typeof t[k] !== "string") {
            return invalid(`${k} must be a string`, `/target/${k}`);
          }
        }
        for (const k of schema.required) {
          if (typeof t[k] !== "string")
            return invalid(`${k} is required`, `/target/${k}`);
        }
        for (const k of ["key", "parent"]) {
          if (k in t && !KEY.test(t[k])) {
            return invalid(
              `${k} must be an issue key like ABC-12`,
              `/target/${k}`,
            );
          }
        }
        if ("project" in t && !PROJECT.test(t.project)) {
          return invalid(
            "project must be a project key like ABC",
            "/target/project",
          );
        }
        return check(ctx, def.name, t);
      },
    },
  };
}

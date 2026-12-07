// integration-jira (plugin/integration.md 6): refs, poll and the read-only
// part of actions (list, validate). actions.preview and actions.send are not
// provided, so the SDK answers them `unsupported` until they are built.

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
const OVERLAP_MS = 2 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const POLL_TIMEOUT_MS = 120000;
const SEARCH_PAGE = 100;
const SEARCH_PAGES = 10;
const MAX_ITEMS = 500;
const MAX_SET = 2000;
const TRACKED_BATCH = 50;
const MAX_EVENT_TEXT = 2000;
const MAX_BY = 120;
const DEFAULT_ASSIGNED = "assignee = currentUser() AND statusCategory != Done";
const POLL_FIELDS = "summary,status,updated,assignee,comment";
// Among changes at the same time, the first listed describes the issue.
const EVENT_RANK = Object.freeze(["assigned", "status_changed", "commented"]);
// Jira status category keys: To Do is `new`, In Progress `indeterminate`.
const STATES = Object.freeze({ indeterminate: "active", done: "closed" });

/**
 * @typedef {{system: string, kind: string, id: string, role?: string}} Ref
 * @typedef {{status: number, ok: boolean, headers: Headers, json(): Promise<any>}} HttpResponse
 * @typedef {{http: (url: string, options?: any) => Promise<HttpResponse>}} Ctx
 * @typedef {{code: string} | {retryAfter: number}} Miss
 * @typedef {{body: any, date: string | null} | {miss: Miss, status?: number}} Read
 * @typedef {{name: string, target_schema: any}} ActionDef
 */

/**
 * Epoch milliseconds of an ISO time, NaN when unreadable. Jira writes the
 * offset without a colon (`+1300`), which is accepted here.
 * @param {unknown} v
 */
const timeOf = (v) =>
  typeof v === "string"
    ? Date.parse(v.replace(/([+-]\d\d)(\d\d)$/, "$1:$2"))
    : Number.NaN;

/** @param {number} ms */
const isoSecond = (ms) =>
  new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObject = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const EMAIL = /^[^\s@:]+@[^\s@:]+\.[^\s@:]+$/;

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

/**
 * Reads the cursor. `updated` is null when there is no usable one, which
 * makes the poll a first poll (PL2). `after` and `start` are set while a
 * result is continued with `more` (PL6): the next page holds keys after
 * `after`, and the final cursor's `updated` is `start`.
 * @param {unknown} cursor
 * @returns {{updated: number | null, after: string | null, start: number | null}}
 */
function readCursor(cursor) {
  const none = { updated: null, after: null, start: null };
  if (typeof cursor !== "string") return none;
  let c;
  try {
    c = JSON.parse(cursor);
  } catch {
    return none;
  }
  if (!isObject(c)) return none;
  const updated = timeOf(c.updated);
  const start = timeOf(c.start);
  const paged = typeof c.after === "string" && !Number.isNaN(start);
  return {
    updated: Number.isNaN(updated) ? null : updated,
    after: paged ? c.after : null,
    start: paged ? start : null,
  };
}

/** @param {unknown} ref @returns {ref is Ref} */
const validRef = (ref) =>
  isObject(ref) &&
  ref.system === SYSTEM &&
  ref.kind === "issue" &&
  typeof ref.id === "string" &&
  KEY.test(ref.id);

/**
 * Builds the plugin implementation for `serve`.
 * @param {{now?: () => number}} [deps] `now` returns epoch milliseconds
 */
export function createPlugin(deps = {}) {
  let base = "";
  let token = "";
  /** @type {RegExp | null} */
  let keyText = null;
  let me = "";

  /** `basic` is Jira Cloud (email and API token); `bearer` is a Data Center personal access token. */
  let auth = "basic";
  /** Jira Cloud has `/search/jql` with page tokens; Data Center has `/search` with offsets. */
  const cloud = () => auth === "basic";
  const now = deps.now ?? Date.now;
  /** The user's own identifiers, lower case, from `config.me` and `/myself`. @type {Set<string>} */
  const identities = new Set();

  /** `<me>:<token>`, or the token unchanged when it already holds `<email>:<token>`. */
  const authorization = () =>
    auth === "bearer"
      ? `Bearer ${token}`
      : `Basic ${Buffer.from(token.includes(":") ? token : `${me}:${token}`).toString("base64")}`;

  /** @param {Ctx} ctx @param {string} path a path under the REST API */
  function request(ctx, path) {
    return ctx.http(`${base}${API_PATH}${path}`, {
      method: "GET",
      headers: {
        authorization: authorization(),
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
    if (!res.ok) return { miss: failure(res), status: res.status };
    try {
      return { body: await res.json(), date: res.headers.get("date") };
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

  /** @param {any} who */
  const isMe = (who) =>
    isObject(who) &&
    [who.accountId, who.emailAddress, who.name, who.key, who.displayName].some(
      (v) => typeof v === "string" && identities.has(v.toLowerCase()),
    );

  /**
   * Runs one JQL search and reads every page, up to SEARCH_PAGES. `complete`
   * is false when the pages ran out first. Data Center answers
   * `/search`; Jira Cloud removed it for `/search/jql`.
   * @param {Ctx} ctx @param {string} jql @param {boolean} withChanges
   * @returns {Promise<{miss: Miss, status?: number} | {issues: any[], date: number, complete: boolean}>}
   */
  async function search(ctx, jql, withChanges) {
    /** @type {any[]} */
    const issues = [];
    let date = Number.NaN;
    let complete = false;
    let pageToken = "";
    for (let page = 0; page < SEARCH_PAGES; page++) {
      const q =
        `jql=${encodeURIComponent(jql)}&fields=${withChanges ? POLL_FIELDS : "summary,status,updated"}` +
        `${withChanges ? "&expand=changelog" : ""}&maxResults=${SEARCH_PAGE}`;
      const r = await read(
        ctx,
        cloud()
          ? `/search/jql?${q}${pageToken ? `&nextPageToken=${encodeURIComponent(pageToken)}` : ""}`
          : `/search?${q}&startAt=${issues.length}`,
      );
      if ("miss" in r) return { miss: r.miss, status: r.status };
      if (Number.isNaN(date)) date = timeOf(r.date);
      const got = Array.isArray(r.body?.issues) ? r.body.issues : [];
      issues.push(...got);
      pageToken =
        typeof r.body?.nextPageToken === "string" ? r.body.nextPageToken : "";
      const last = cloud()
        ? !pageToken
        : got.length === 0 || issues.length >= Number(r.body?.total ?? 0);
      if (last) {
        complete = true;
        break;
      }
    }
    return { issues, date, complete };
  }

  /**
   * The newest change since `cutoff` that somebody else made: an assignment
   * to the user, a status change or a comment (integration.md 6, PL4).
   * @param {any} issue @param {number} cutoff
   */
  function eventFor(issue, cutoff) {
    /** @type {{at: number, type: string, text: string, by: any}[]} */
    const found = [];
    const histories = Array.isArray(issue?.changelog?.histories)
      ? issue.changelog.histories
      : [];
    for (const h of histories) {
      const at = timeOf(h?.created);
      if (Number.isNaN(at) || at < cutoff || isMe(h?.author)) continue;
      for (const item of Array.isArray(h?.items) ? h.items : []) {
        const field = String(item?.fieldId ?? item?.field ?? "").toLowerCase();
        if (field === "assignee") {
          const to = [item.to, item.toString];
          if (
            to.some(
              (v) => typeof v === "string" && identities.has(v.toLowerCase()),
            )
          ) {
            found.push({
              at,
              type: "assigned",
              text: "Assigned to you",
              by: h.author,
            });
          }
        } else if (field === "status") {
          found.push({
            at,
            type: "status_changed",
            text: `Status: ${item.fromString ?? "?"} → ${item.toString ?? "?"}`,
            by: h.author,
          });
        }
      }
    }
    const comments = Array.isArray(issue?.fields?.comment?.comments)
      ? issue.fields.comment.comments
      : [];
    for (const c of comments) {
      const at = timeOf(c?.created);
      if (Number.isNaN(at) || at < cutoff || isMe(c?.author)) continue;
      const body = typeof c.body === "string" ? c.body.trim() : "";
      found.push({
        at,
        type: "commented",
        text: body || "Comment added",
        by: c.author,
      });
    }
    found.sort(
      (a, b) =>
        b.at - a.at || EVENT_RANK.indexOf(a.type) - EVENT_RANK.indexOf(b.type),
    );
    const top = found[0];
    if (!top) return null;
    const by = String(
      top.by?.displayName ?? top.by?.name ?? top.by?.accountId ?? "",
    ).slice(0, MAX_BY);
    return {
      type: top.type,
      text: top.text.slice(0, MAX_EVENT_TEXT),
      ...(by ? { by } : {}),
    };
  }

  /**
   * An issue as a poll item with its update time in ms, or null.
   * @param {any} raw
   */
  function toSeen(raw) {
    const key = raw?.key;
    const updatedMs = timeOf(raw?.fields?.updated);
    if (typeof key !== "string" || !KEY.test(key) || Number.isNaN(updatedMs)) {
      return null;
    }
    return {
      raw,
      updatedMs,
      item: {
        key,
        kind: "issue",
        title: String(raw.fields?.summary ?? "").slice(0, 300) || key,
        url: `${base}/browse/${key}`,
        updated: new Date(updatedMs).toISOString(),
      },
    };
  }

  /** @param {{miss: Miss, status?: number}} r @param {string} what */
  function searchFailure(r, what) {
    if (r.status === 400) {
      return invalid(
        `the tracker rejected the search for ${what}; check assigned_query and projects`,
        "/config",
      );
    }
    return failed(r.miss);
  }

  return {
    describe: {
      id: "integration-jira",
      interface: "integration",
      protocol: 1,
      version: "0.1.0",
      capabilities: {
        refs: true,
        poll: true,
        actions: true,
        ref_kinds: ["issue"],
      },
      timeouts: { poll: POLL_TIMEOUT_MS },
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
      me = typeof config.me === "string" ? config.me : "";
      if (
        config.auth !== undefined &&
        config.auth !== "basic" &&
        config.auth !== "bearer"
      ) {
        return invalid("auth must be basic or bearer", "/config/auth");
      }
      auth = config.auth === "bearer" ? "bearer" : "basic";
      identities.clear();
      if (me) identities.add(me.toLowerCase());
      const secret = params?.secrets?.tracker_token;
      token = typeof secret === "string" ? secret : "";
      if (!token) {
        return {
          ok: false,
          code: "unauthorized",
          reason: "the secret tracker_token is not set",
        };
      }
      if (auth === "basic" && !token.includes(":") && !EMAIL.test(me)) {
        return invalid(
          "me must be an email address when auth is basic (or set auth to bearer)",
          "/config/me",
        );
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
        if (res.ok) {
          const who = await res.json().catch(() => null);
          for (const v of isObject(who)
            ? [who.accountId, who.emailAddress, who.name, who.key]
            : []) {
            if (typeof v === "string" && v) identities.add(v.toLowerCase());
          }
        }
      } catch {
        // Unreachable at start-up: stay ready (integration.md 1).
      }
      return { ok: true };
    },

    /**
     * integration.md 3 and 6. The assigned query is read in full on every
     * poll, so `sets.assigned` is complete (PL5); events come only after the
     * first poll (PL2) and only for issues updated since the cursor minus
     * 2 minutes (PL3). Tracked refs outside the query are read by key.
     * @param {any} params @param {Ctx} ctx
     */
    async poll(params, ctx) {
      if (!isObject(params?.config)) {
        return invalid("config must be an object", "/config");
      }
      const cursor = params.cursor;
      if (cursor !== null && typeof cursor !== "string") {
        return invalid("cursor must be a string or null", "/cursor");
      }
      if (!Array.isArray(params.jobs)) {
        return invalid("jobs must be a list", "/jobs");
      }
      /** @type {any[]} */
      const jobs = params.jobs;
      const badJob = jobs.findIndex(
        (j) => !isObject(j) || !Array.isArray(j.refs),
      );
      if (badJob >= 0) {
        return invalid("each job must have a list of refs", `/jobs/${badJob}`);
      }
      const config = params.config;
      if (typeof config.me === "string" && config.me) {
        identities.add(config.me.toLowerCase());
      }
      const query =
        typeof config.assigned_query === "string" &&
        config.assigned_query.trim()
          ? config.assigned_query
          : DEFAULT_ASSIGNED;
      const { updated, after, start } = readCursor(cursor);
      const cutoff = updated === null ? null : updated - OVERLAP_MS;
      const withChanges = cutoff !== null;

      /** @type {Map<string, Ref[]>} */
      const tracked = new Map();
      for (const job of jobs) {
        for (const ref of job.refs) {
          if (ref?.role !== "tracked" || !validRef(ref)) continue;
          tracked.set(ref.id, [{ system: SYSTEM, kind: "issue", id: ref.id }]);
        }
      }

      const assigned = await search(
        ctx,
        `(${query.replace(/\s+order\s+by\s[^)]*$/i, "")}) ORDER BY updated DESC`,
        withChanges,
      );
      if ("miss" in assigned) return searchFailure(assigned, "assigned issues");
      // The tracker's clock positions the cursor, so local clock skew cannot
      // open a gap between polls.
      const at = start ?? (Number.isNaN(assigned.date) ? now() : assigned.date);

      /** @type {Map<string, NonNullable<ReturnType<typeof toSeen>>>} */
      const all = new Map();
      for (const raw of assigned.issues) {
        const s = toSeen(raw);
        if (s) all.set(s.item.key, s);
      }
      // An incomplete set is left out, so it keeps its last membership
      // (PL5) and nothing leaves the inbox wrongly.
      /** @type {Record<string, string[]>} */
      const sets = {};
      if (assigned.complete && all.size <= MAX_SET) {
        sets.assigned = [...all.keys()];
      }

      if (cutoff !== null) {
        const missing = [...tracked.keys()].filter((k) => !all.has(k));
        // JQL times are in the user's time zone and have minute precision, so
        // ask a day early and filter on the exact time here.
        const from = new Date(cutoff - DAY_MS).toISOString().slice(0, 10);
        /** @param {string[]} keys */
        const byKey = (keys) =>
          search(
            ctx,
            `key in (${keys.join(",")}) AND updated >= "${from}" ORDER BY updated DESC`,
            true,
          );
        for (let i = 0; i < missing.length; i += TRACKED_BATCH) {
          const keys = missing.slice(i, i + TRACKED_BATCH);
          let r = await byKey(keys);
          if ("miss" in r && r.status === 400) {
            // A key the tracker does not know fails the whole query: ask one at a time.
            /** @type {any[]} */
            const issues = [];
            for (const key of keys) {
              const one = await byKey([key]);
              if ("miss" in one) {
                if (one.status === 400) continue;
                return searchFailure(one, "tracked issues");
              }
              issues.push(...one.issues);
            }
            r = { issues, date: Number.NaN, complete: true };
          }
          if ("miss" in r) return searchFailure(r, "tracked issues");
          for (const raw of r.issues) {
            const s = toSeen(raw);
            if (s && !all.has(s.item.key)) all.set(s.item.key, s);
          }
        }
      }

      // Items hold the set members on a first poll (PL2) and changed issues
      // later (PL3), in pages of MAX_ITEMS ordered by key (PL6).
      const changed = [...all.values()].filter(
        (s) => cutoff === null || s.updatedMs >= cutoff,
      );
      const order = changed
        .map((s) => s.item.key)
        .filter((k) => after === null || k > after)
        .sort();
      const page = new Set(order.slice(0, MAX_ITEMS));
      const more = order.length > MAX_ITEMS;

      const items = changed
        .filter((s) => page.has(s.item.key))
        .sort((a, b) => (a.item.key < b.item.key ? -1 : 1))
        .map((s) => {
          /** @type {Record<string, any>} */
          const item = { ...s.item };
          const refs = tracked.get(item.key);
          if (refs) item.refs = refs;
          const event = cutoff === null ? null : eventFor(s.raw, cutoff);
          if (event) item.event = event;
          return item;
        });
      if (!more) {
        return {
          ok: true,
          items,
          cursor: JSON.stringify({ updated: isoSecond(at) }),
          sets,
        };
      }
      // A first poll's continuation has no `updated`, so it stays a first poll.
      /** @type {Record<string, string>} */
      const next = {};
      if (updated !== null) next.updated = isoSecond(updated);
      next.after = order[MAX_ITEMS - 1];
      next.start = isoSecond(at);
      return { ok: true, items, cursor: JSON.stringify(next), sets, more };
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

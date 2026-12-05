// integration-slack: the skeleton of plugin/integration.md 7 (plan PD8).
// refs.parse, poll, actions.list and actions.validate are built; refs.get,
// actions.preview and actions.send answer `unsupported` until the full plugin.

const API = "https://slack.com/api/";
const MAX_TEXT = 100000;
const MAX_REFS = 100;
const MAX_CONTENT = 65536;
const MAX_ITEMS = 500;
const MAX_TITLE = 120;
const MAX_BODY = 20000;
const HISTORY_PAGE = 200;
const HISTORY_PAGES = 10;
const SEARCH_PAGE = 100;
const SEARCH_PAGES = 5;
// The user's direct and group conversations the mentions scan reads, at most.
const SCAN_PAGE = 200;
const SCAN_MAX = 100;
const DEFAULT_RETRY_S = 60;
// The poll's call timeout, declared in `describe`; a poll stops starting new
// reads at BUDGET of it, so the answer reaches the server in time.
const POLL_TIMEOUT_MS = 120000;
const SEND_TIMEOUT_MS = 300000;
const POLL_BUDGET = 0.8;
// Concurrent per-conversation reads, and attempts when Slack answers 429.
const CONCURRENCY = 4;
const RETRIES = 2;
// The cursor key of the mentions search (integration.md 7). The mentions scan
// that replaces it for a token without `search:read` keeps one cursor key per
// conversation, named by its id like a watched channel's.
const MENTIONS = "mentions";
// Cursor keys of the direct-conversation scan: the position of conversations
// with no key of their own, and when the full list was last read. Slack gives
// no last-message time for an IM in users.conversations, so conversations are
// "active" when their own cursor moved in ACTIVE_MS, and every conversation is
// read at most once per FULL_PASS_MS.
const DM_FLOOR = "_dm_floor";
const DM_LISTED = "_dm_listed";
const ACTIVE_MS = 3 * 86400000;
const FULL_PASS_MS = 3600000;
const MEMBER_ID = /^[UW][A-Z0-9]+$/;
const CHANNEL_ID = /^[CG][A-Z0-9]+$/;
const ANY_CHANNEL_ID = /^[CDG][A-Z0-9]+$/;
const TS = /^[0-9]{1,12}\.[0-9]{1,6}$/;
const PERMALINK =
  /https:\/\/(?:[a-z0-9-]+\.)+slack\.com\/archives\/([CDG][A-Z0-9]+)\/p([0-9]{7,18})(?![0-9])/gi;
const AUTH_ERRORS = Object.freeze([
  "invalid_auth",
  "not_authed",
  "token_revoked",
  "token_expired",
  "account_inactive",
  "missing_scope",
]);
// Message subtypes that are someone's message; others (joins, topic changes)
// are channel housekeeping.
const MESSAGE_SUBTYPES = Object.freeze([
  "thread_broadcast",
  "file_share",
  "me_message",
  "bot_message",
]);

const STRING = Object.freeze({ type: "string" });
const ACTIONS = Object.freeze([
  {
    name: "message.post",
    target_schema: {
      type: "object",
      required: ["channel"],
      properties: { channel: STRING },
      additionalProperties: false,
    },
  },
  {
    name: "message.reply",
    target_schema: {
      type: "object",
      required: ["channel", "thread_ts"],
      properties: { channel: STRING, thread_ts: STRING },
      additionalProperties: false,
    },
  },
]);

/**
 * @typedef {{status: number, ok: boolean, headers: Headers, json(): Promise<any>}} HttpResponse
 * @typedef {{http: (url: string, options?: any) => Promise<HttpResponse>}} Ctx
 * @typedef {{ok: false, code: string, reason: string, field?: string, retry_after_s?: number}} Fail
 * @typedef {{key: string, kind: string, title: string, body: string, url?: string, updated: string, event?: {type: string, text: string}}} PollItem
 * @typedef {{item: PollItem, at: bigint, sources: Set<string>, mentioned: boolean}} Found
 */

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObject = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** @param {unknown} v @returns {v is string} */
const isTs = (v) => typeof v === "string" && TS.test(v);

/** @param {string} ts @returns {bigint} microseconds */
function tsValue(ts) {
  const [s, f] = ts.split(".");
  return BigInt(s) * 1000000n + BigInt(f.padEnd(6, "0"));
}

/** @param {string} ts */
const canonicalTs = (ts) => {
  const [s, f] = ts.split(".");
  return `${s}.${f.padEnd(6, "0")}`;
};

/** @param {number} ms */
const tsOfMs = (ms) => `${Math.floor(ms / 1000)}.000000`;

/** @param {string} ts */
const isoOf = (ts) => new Date(Number(tsValue(ts) / 1000n)).toISOString();

/**
 * @param {string} reason @param {string} [field]
 * @returns {Fail}
 */
const invalid = (reason, field) =>
  field === undefined
    ? { ok: false, code: "invalid", reason }
    : { ok: false, code: "invalid", reason, field };

/**
 * @param {any} [_params] @param {any} [_ctx]
 * @returns {Promise<any>}
 */
const unsupported = async (_params, _ctx) => ({
  ok: false,
  code: "unsupported",
  reason: "not built in the integration-slack skeleton",
});

/**
 * The first line of a message, trimmed, as an inbox title.
 * @param {unknown} text
 */
function titleOf(text) {
  if (typeof text !== "string") return "";
  return text
    .split(/\r\n|\r|\n/, 1)[0]
    .trim()
    .slice(0, MAX_TITLE);
}

/**
 * The workspace URL from auth.test, ending in "/".
 * @param {unknown} url @returns {string | null}
 */
function teamUrlOf(url) {
  if (typeof url !== "string") return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return null;
    return `${u.origin}/`;
  } catch {
    return null;
  }
}

/**
 * Parses a poll cursor: a JSON object of channel ids and `mentions`, each
 * mapped to a ts.
 * @param {string} cursor @returns {Record<string, string> | null}
 */
function readCursor(cursor) {
  let parsed;
  try {
    parsed = JSON.parse(cursor);
  } catch {
    return null;
  }
  if (!isObject(parsed)) return null;
  for (const v of Object.values(parsed)) if (!isTs(v)) return null;
  return /** @type {Record<string, string>} */ (parsed);
}

/** @param {number} ms @returns {Promise<void>} */
const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs `fn` over `items`, at most `limit` at a time, results in input order.
 * @template T, R
 * @param {T[]} items @param {number} limit @param {(item: T) => Promise<R>} fn
 * @returns {Promise<R[]>}
 */
async function pool(items, limit, fn) {
  /** @type {R[]} */
  const out = new Array(items.length);
  let index = 0;
  const worker = async () => {
    while (index < items.length) {
      const i = index++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return out;
}

/**
 * @param {{now: () => number, sleep?: (ms: number) => Promise<void>}} deps
 */
export function createPlugin({ now, sleep = realSleep }) {
  let token = "";
  // The token's own member id (auth.test), the default for `member_id`.
  /** @type {string | null} */
  let self = null;
  // Set once Slack says the token lacks `search:read`: mentions are then found
  // by scanning conversations instead.
  let searchBlocked = false;
  /** @type {string | null} */
  let team = null;

  /**
   * GET a Web API method. A refusal becomes a Fail.
   * @param {Ctx} ctx @param {string} method @param {[string, string][]} query
   * @returns {Promise<{body: Record<string, any>, headers: Headers} | {miss: Fail, error?: string}>}
   */
  async function call(ctx, method, query) {
    let r = await callOnce(ctx, method, query);
    // A 429 inside a poll is waited out when the poll's budget allows.
    for (let n = 0; n < RETRIES; n++) {
      const until = /** @type {any} */ (ctx).retryUntil;
      if (!("miss" in r) || r.miss.code !== "rate_limited") break;
      const wait = (r.miss.retry_after_s ?? DEFAULT_RETRY_S) * 1000;
      if (typeof until !== "number" || now() + wait > until) break;
      await sleep(wait);
      r = await callOnce(ctx, method, query);
    }
    return r;
  }

  /**
   * @param {Ctx} ctx @param {string} method @param {[string, string][]} query
   * @returns {Promise<{body: Record<string, any>, headers: Headers} | {miss: Fail, error?: string}>}
   */
  async function callOnce(ctx, method, query) {
    const u = new URL(API + method);
    for (const [k, v] of query) u.searchParams.append(k, v);
    /** @type {HttpResponse} */
    let res;
    try {
      res = await ctx.http(u.toString(), {
        method: "GET",
        headers: {
          authorization: `Bearer ${token}`,
          "user-agent": "plexus-integration-slack",
        },
      });
    } catch {
      return {
        miss: {
          ok: false,
          code: "unavailable",
          reason: `Slack ${method} could not be reached`,
        },
      };
    }
    if (res.status === 429) return { miss: limited(res) };
    if (res.status === 401 || res.status === 403) {
      return { miss: refused(method) };
    }
    if (!res.ok) {
      return {
        miss: {
          ok: false,
          code: res.status >= 500 ? "unavailable" : "internal",
          reason: `Slack ${method} answered HTTP ${res.status}`,
        },
      };
    }
    let body;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (!isObject(body)) {
      return {
        miss: {
          ok: false,
          code: "internal",
          reason: `Slack ${method} answered without a JSON object`,
        },
      };
    }
    if (body.ok !== true) {
      const error =
        typeof body.error === "string" && /^[a-z_]{1,60}$/.test(body.error)
          ? body.error
          : "unknown_error";
      if (AUTH_ERRORS.includes(error)) return { miss: refused(method), error };
      if (error === "ratelimited") return { miss: limited(res) };
      return {
        miss: {
          ok: false,
          code: error === "channel_not_found" ? "not_found" : "internal",
          reason: `Slack ${method} failed: ${error}`,
        },
      };
    }
    return { body, headers: res.headers };
  }

  /** @param {string} method @returns {Fail} */
  const refused = (method) => ({
    ok: false,
    code: "unauthorized",
    reason: `Slack refused the token for ${method}`,
  });

  /** @param {HttpResponse} res @returns {Fail} */
  function limited(res) {
    const after = Number(res.headers.get("retry-after"));
    return {
      ok: false,
      code: "rate_limited",
      reason: "Slack rate limit reached",
      retry_after_s:
        Number.isFinite(after) && after >= 1
          ? Math.ceil(after)
          : DEFAULT_RETRY_S,
    };
  }

  /**
   * "Now" as a ts: the server's Date header, else the clock.
   * @param {Headers} headers
   */
  function nowTs(headers) {
    const date = Date.parse(headers.get("date") ?? "");
    return tsOfMs(Number.isNaN(date) ? now() : date);
  }

  /**
   * Where a channel's history starts: its latest message (PL2).
   * @param {Ctx} ctx @param {string} channel
   * @returns {Promise<{ts: string} | {miss: Fail}>}
   */
  async function latestInChannel(ctx, channel) {
    const r = await call(ctx, "conversations.history", [
      ["channel", channel],
      ["limit", "1"],
    ]);
    if ("miss" in r) return r;
    const ts = Array.isArray(r.body.messages) ? r.body.messages[0]?.ts : null;
    return { ts: isTs(ts) ? canonicalTs(ts) : nowTs(r.headers) };
  }

  /**
   * Where the mentions search starts: the latest mention (PL2).
   * @param {Ctx} ctx @param {string} member
   * @returns {Promise<{ts: string} | {miss: Fail, error?: string}>}
   */
  async function latestMention(ctx, member) {
    const r = await call(ctx, "search.messages", [
      ["query", `<@${member}>`],
      ["sort", "timestamp"],
      ["sort_dir", "desc"],
      ["count", "1"],
    ]);
    if ("miss" in r) return r;
    const ts = r.body.messages?.matches?.[0]?.ts;
    return { ts: isTs(ts) ? canonicalTs(ts) : nowTs(r.headers) };
  }

  /**
   * A channel's messages after `since`, every page.
   * @param {Ctx} ctx @param {string} channel @param {string} since
   * @returns {Promise<{messages: any[]} | {miss: Fail}>}
   */
  async function historySince(ctx, channel, since) {
    /** @type {any[]} */
    const messages = [];
    /** @type {string | null} */
    let page = null;
    for (let n = 0; n < HISTORY_PAGES; n++) {
      /** @type {[string, string][]} */
      const query = [
        ["channel", channel],
        ["oldest", since],
        ["limit", String(HISTORY_PAGE)],
      ];
      if (page) query.push(["cursor", page]);
      const r = await call(ctx, "conversations.history", query);
      if ("miss" in r) return r;
      if (Array.isArray(r.body.messages)) messages.push(...r.body.messages);
      const next = r.body.response_metadata?.next_cursor;
      if (r.body.has_more !== true || typeof next !== "string" || !next) break;
      page = next;
    }
    return { messages };
  }

  /**
   * Mentions of the member after `since`, newest first, stopping at `since`.
   * @param {Ctx} ctx @param {string} member @param {string} since
   * @returns {Promise<{matches: any[]} | {miss: Fail, error?: string}>}
   */
  async function mentionsSince(ctx, member, since) {
    /** @type {any[]} */
    const matches = [];
    const floor = tsValue(since);
    for (let page = 1; page <= SEARCH_PAGES; page++) {
      const r = await call(ctx, "search.messages", [
        ["query", `<@${member}>`],
        ["sort", "timestamp"],
        ["sort_dir", "desc"],
        ["count", String(SEARCH_PAGE)],
        ["page", String(page)],
      ]);
      if ("miss" in r) return r;
      const found = r.body.messages?.matches;
      const list = Array.isArray(found) ? found : [];
      const newer = list.filter((m) => isTs(m?.ts) && tsValue(m.ts) > floor);
      matches.push(...newer);
      const pages = Number(r.body.messages?.paging?.pages);
      if (newer.length < list.length || !(pages > page)) break;
    }
    return { matches };
  }

  /**
   * The ids of the user's direct and group conversations, at most SCAN_MAX.
   * @param {Ctx} ctx
   * @returns {Promise<{ids: string[], baseline: string} | {miss: Fail}>}
   */
  async function directConversations(ctx) {
    /** @type {string | null} */
    let baseline = null;
    /** @type {string[]} */
    const ids = [];
    /** @type {string | null} */
    let page = null;
    for (let n = 0; n < 2 && ids.length < SCAN_MAX; n++) {
      /** @type {[string, string][]} */
      const query = [
        ["types", "im,mpim"],
        ["exclude_archived", "true"],
        ["limit", String(SCAN_PAGE)],
      ];
      if (page) query.push(["cursor", page]);
      const r = await call(ctx, "users.conversations", query);
      if ("miss" in r) return r;
      baseline ??= nowTs(r.headers);
      for (const c of r.body.channels ?? []) {
        if (typeof c?.id === "string" && ANY_CHANNEL_ID.test(c.id)) {
          ids.push(c.id);
        }
      }
      const next = r.body.response_metadata?.next_cursor;
      if (typeof next !== "string" || !next) break;
      page = next;
    }
    return { ids: ids.slice(0, SCAN_MAX), baseline: baseline ?? tsOfMs(now()) };
  }

  /**
   * An inbox item for a message, or null when it is not one (PL4: the
   * user's own; housekeeping subtypes; no text).
   * @param {any} m @param {string} channel @param {string} member
   * @returns {PollItem | null}
   */
  function itemOf(m, channel, member) {
    if (!isObject(m) || !isTs(m.ts)) return null;
    if (m.user === member) return null;
    if (m.subtype !== undefined && !MESSAGE_SUBTYPES.includes(m.subtype)) {
      return null;
    }
    const title = titleOf(m.text);
    if (!title) return null;
    const ts = canonicalTs(m.ts);
    /** @type {PollItem} */
    const item = {
      key: `${channel}:${ts}`,
      kind: "message",
      title,
      body: /** @type {string} */ (m.text).slice(0, MAX_BODY),
      updated: isoOf(ts),
    };
    if (team) item.url = `${team}archives/${channel}/p${ts.replace(".", "")}`;
    else if (typeof m.permalink === "string" && teamUrlOf(m.permalink)) {
      item.url = m.permalink;
    }
    return item;
  }

  return {
    describe: {
      id: "integration-slack",
      interface: "integration",
      protocol: 1,
      version: "0.1.0",
      capabilities: {
        refs: true,
        poll: true,
        actions: true,
        ref_kinds: ["message"],
      },
      max_concurrency: 2,
      timeouts: { poll: POLL_TIMEOUT_MS, "actions.send": SEND_TIMEOUT_MS },
    },

    /**
     * Checks the token with one cheap call (integration.md 1).
     * @param {any} params @param {Ctx} ctx
     */
    async init(params, ctx) {
      team = null;
      self = null;
      searchBlocked = false;
      const secret = params?.secrets?.slack_token;
      token = typeof secret === "string" ? secret : "";
      if (!token) {
        return {
          ok: false,
          code: "unauthorized",
          reason: "the secret slack_token is not set",
        };
      }
      const r = await call(ctx, "auth.test", []);
      if ("miss" in r) {
        // Unreachable or failing at start-up: stay ready (integration.md 1).
        if (r.miss.code === "unauthorized") {
          return {
            ok: false,
            code: "unauthorized",
            reason: "Slack rejected the token",
          };
        }
        return { ok: true };
      }
      team = teamUrlOf(r.body.url);
      if (
        typeof r.body.user_id === "string" &&
        MEMBER_ID.test(r.body.user_id)
      ) {
        self = r.body.user_id;
      }
      return { ok: true };
    },

    /**
     * integration.md 3 and 7. Cursor `{"<channel>": ts, "mentions": ts}`;
     * a first poll, and a channel new to the cursor, start at the latest
     * message and return no history (PL2). No sets.
     * @param {any} params @param {Ctx} ctx @returns {Promise<any>}
     */
    async poll(params, ctx) {
      const config = params?.config;
      if (!isObject(config))
        return invalid("config must be an object", "/config");
      const cursor = params.cursor;
      if (cursor !== null && typeof cursor !== "string") {
        return invalid("cursor must be a string or null", "/cursor");
      }
      const state = cursor === null ? {} : readCursor(cursor);
      if (state === null) {
        return invalid("cursor is not one this plugin returned", "/cursor");
      }
      if (!Array.isArray(params.jobs)) {
        return invalid("jobs must be a list", "/jobs");
      }
      const member = config.member_id ?? self;
      if (typeof member !== "string" || !MEMBER_ID.test(member)) {
        return invalid(
          "member_id must be a Slack member id",
          "/config/member_id",
        );
      }
      const listed = config.channels ?? [];
      if (!Array.isArray(listed)) {
        return invalid("channels must be a list", "/config/channels");
      }
      const bad = listed.findIndex(
        (c) => typeof c !== "string" || !CHANNEL_ID.test(c),
      );
      if (bad >= 0) {
        return invalid(
          "each channel must be a channel id",
          `/config/channels/${bad}`,
        );
      }
      /** @type {string[]} */
      const channels = [...new Set(/** @type {string[]} */ (listed))];
      const hours = config.backfill_hours ?? 0;
      if (typeof hours !== "number" || !(hours >= 0 && hours <= 168)) {
        return invalid(
          "backfill_hours must be a number from 0 to 168",
          "/config/backfill_hours",
        );
      }
      // Only a first poll backfills; every later poll continues its cursor.
      const floor =
        cursor === null && hours > 0 ? tsOfMs(now() - hours * 3600000) : null;

      /** @type {Record<string, string>} */
      const next = {};
      /** @type {Map<string, Found>} */
      const found = new Map();
      /**
       * @param {PollItem | null} item @param {string} source
       * @param {boolean} [mentioned] Found by a mention, not as a watched channel's message.
       */
      const add = (item, source, mentioned = false) => {
        if (!item) return;
        const seen = found.get(item.key);
        if (seen) {
          seen.sources.add(source);
          seen.mentioned ||= mentioned;
        } else {
          const at = tsValue(item.key.slice(item.key.indexOf(":") + 1));
          found.set(item.key, {
            item,
            at,
            sources: new Set([source]),
            mentioned,
          });
        }
      };
      /** @param {Fail} miss @param {string} channel */
      const channelFailure = (miss, channel) =>
        miss.code === "not_found"
          ? invalid(
              `channel ${channel} was not found`,
              `/config/channels/${listed.indexOf(channel)}`,
            )
          : miss;

      const deadline = now() + POLL_BUDGET * POLL_TIMEOUT_MS;
      const budgeted = { ...ctx, retryUntil: deadline };
      // Set when the budget ran out or Slack's limit would outlast it: the
      // conversations not reached keep their old cursor and are read next poll.
      let cut = false;
      let limited = false;
      let done = 0;
      /** @type {Fail | null} */
      let rateFail = null;

      /**
       * Reads one conversation after its cursor. `null` when it was not
       * reached (budget or rate limit): its cursor must stay as it was.
       * @param {string} id @param {string | undefined} since
       * @param {(m: any) => boolean} [keep]
       */
      const readConversation = async (id, since, keep) => {
        if (limited) return null;
        if (now() >= deadline) {
          cut = true;
          return null;
        }
        const r = await historySince(budgeted, id, since);
        if ("miss" in r) {
          if (r.miss.code === "rate_limited") {
            limited = true;
            rateFail = r.miss;
            return null;
          }
          return r;
        }
        /** @type {PollItem[]} */
        const items = [];
        let last = canonicalTs(since);
        for (const m of r.messages) {
          if (!isTs(m?.ts) || tsValue(m.ts) <= tsValue(since)) continue;
          if (tsValue(m.ts) > tsValue(last)) last = canonicalTs(m.ts);
          if (!keep || keep(m)) {
            const item = itemOf(m, id, member);
            if (item) items.push(item);
          }
        }
        done++;
        return { last, items };
      };

      // Watched channels: new to the cursor, start at the latest message.
      const watched = await pool(channels, CONCURRENCY, async (channel) => {
        const since = state[channel] ?? floor ?? undefined;
        if (since !== undefined) {
          const read = await readConversation(channel, since);
          return { channel, read, rl: read === null && limited };
        }
        if (limited || now() >= deadline) {
          cut ||= !limited;
          return { channel, read: null, baseline: tsOfMs(now()) };
        }
        const r = await latestInChannel(budgeted, channel);
        if ("miss" in r) {
          if (r.miss.code === "rate_limited") {
            limited = true;
            rateFail = r.miss;
            return { channel, read: null, rl: true };
          }
          return { channel, read: r };
        }
        done++;
        return { channel, read: null, baseline: r.ts };
      });
      for (const w of watched) {
        // In channel order, like a sequential read: a rate limit before any
        // success is the answer; a later failure does not hide it.
        if (w.rl && done === 0 && rateFail) return rateFail;
        if (w.read && "miss" in w.read)
          return channelFailure(w.read.miss, w.channel);
        if (w.baseline !== undefined) next[w.channel] = w.baseline;
        else if (w.read) {
          next[w.channel] = w.read.last;
          for (const item of w.read.items) add(item, w.channel, false);
        } else if (state[w.channel] !== undefined) {
          next[w.channel] = state[w.channel];
        }
      }

      let scan = searchBlocked;
      if (!scan) {
        const since = state[MENTIONS] ?? floor ?? undefined;
        if (since === undefined) {
          const r = await latestMention(budgeted, member);
          if ("miss" in r) {
            if (r.error !== "missing_scope") return r.miss;
            searchBlocked = true;
            scan = true;
          } else next[MENTIONS] = r.ts;
        } else {
          const r = await mentionsSince(budgeted, member, since);
          if ("miss" in r) {
            if (r.error !== "missing_scope") return r.miss;
            searchBlocked = true;
            scan = true;
          } else {
            let last = canonicalTs(since);
            for (const m of r.matches) {
              if (tsValue(m.ts) > tsValue(last)) last = canonicalTs(m.ts);
              const channel = m.channel?.id;
              if (
                typeof channel !== "string" ||
                !ANY_CHANNEL_ID.test(channel)
              ) {
                continue;
              }
              add(itemOf(m, channel, member), MENTIONS, true);
            }
            next[MENTIONS] = last;
          }
        }
      }
      if (scan) {
        // No search: read the user's direct and group conversations (the
        // watched channels were read above, and every message there is an
        // item, mentioning or not).
        const mention = new RegExp(`<@${member}[|>]`);
        const nowMs = now();
        const listed = state[DM_LISTED];
        // The full conversation list is read when none was kept, or hourly;
        // other polls read only the conversations that were active lately.
        const full =
          state[DM_FLOOR] === undefined ||
          listed === undefined ||
          nowMs - Number(tsValue(listed) / 1000n) >= FULL_PASS_MS;
        /** @type {string[]} */
        let ids;
        let dmFloor = state[DM_FLOOR] ?? floor ?? undefined;
        let baselined = false;
        let listedNow = listed;
        if (full) {
          const direct = await directConversations(budgeted);
          if ("miss" in direct) return direct.miss;
          ids = direct.ids;
          // A first scan with no backfill starts at "now" and reads no
          // conversation: a baseline poll costs the list however long it is.
          if (dmFloor === undefined) {
            dmFloor = direct.baseline;
            baselined = true;
          }
          listedNow = direct.baseline;
        } else {
          const recent = nowMs - ACTIVE_MS;
          ids = Object.keys(state).filter(
            (k) =>
              ANY_CHANNEL_ID.test(k) &&
              Number(tsValue(state[k]) / 1000n) > recent,
          );
        }
        ids = ids.filter((id) => !channels.includes(id));
        const floorTs = /** @type {string} */ (dmFloor);
        const scanned = await pool(ids, CONCURRENCY, async (id) => {
          const position = state[id] ?? floorTs;
          if (baselined && state[id] === undefined) return { id, read: null };
          const read = await readConversation(
            id,
            position,
            (m) => typeof m.text === "string" && mention.test(m.text),
          );
          return { id, read, position };
        });
        for (const c of scanned) {
          const read = /** @type {any} */ (c.read);
          if (read && "miss" in read) {
            if (read.miss.code !== "not_found") return read.miss;
          } else if (read) {
            if (
              state[c.id] !== undefined ||
              tsValue(read.last) > tsValue(/** @type {string} */ (c.position))
            ) {
              next[c.id] = read.last;
            }
            for (const item of read.items) add(item, c.id, true);
            continue;
          }
          if (state[c.id] !== undefined) next[c.id] = state[c.id];
        }
        // Keys of conversations this poll did not look at stay as they were.
        for (const k of Object.keys(state)) {
          if (ANY_CHANNEL_ID.test(k) && !(k in next) && !channels.includes(k)) {
            next[k] = state[k];
          }
        }
        next[DM_FLOOR] = floorTs;
        // A pass that did not reach everything is repeated at the next poll.
        if (full && !cut && !limited)
          next[DM_LISTED] = /** @type {string} */ (listedNow);
        else if (listed !== undefined) next[DM_LISTED] = listed;
      }
      if (limited && done === 0 && rateFail) return rateFail;

      const all = [...found.values()].sort((a, b) =>
        a.at === b.at
          ? a.item.key.localeCompare(b.item.key)
          : a.at < b.at
            ? -1
            : 1,
      );
      const kept = all.slice(0, MAX_ITEMS);
      const more = all.length > MAX_ITEMS;
      if (more) {
        // Each source cut short resumes after its last returned item (PL6).
        const cut = new Set(
          all.slice(MAX_ITEMS).flatMap((f) => [...f.sources]),
        );
        for (const source of cut) {
          let last = state[source];
          for (const f of kept) {
            if (f.sources.has(source))
              last = f.item.key.slice(f.item.key.indexOf(":") + 1);
          }
          next[source] = last;
        }
      }
      return {
        ok: true,
        // Events only on a backfill, so a normal poll's items are unchanged.
        items: kept.map((f) =>
          floor === null
            ? f.item
            : {
                ...f.item,
                event: {
                  type: f.mentioned ? "mentioned" : "posted",
                  text: f.mentioned
                    ? "You were mentioned in Slack."
                    : "Posted in a watched channel.",
                },
              },
        ),
        cursor: JSON.stringify(next),
        ...(more || cut ? { more: true } : {}),
      };
    },

    refs: {
      /**
       * Offline: parsing makes no request.
       * @param {any} params @param {any} [_ctx] @returns {Promise<any>}
       */
      async parse(params, _ctx) {
        const text = params?.text;
        if (typeof text !== "string")
          return invalid("text must be a string", "/text");
        if (text.length > MAX_TEXT) {
          return invalid(`text is longer than ${MAX_TEXT} characters`, "/text");
        }
        /** @type {Set<string>} */
        const ids = new Set();
        for (const m of text.matchAll(PERMALINK)) {
          const digits = m[2];
          ids.add(
            `${m[1].toUpperCase()}:${digits.slice(0, -6)}.${digits.slice(-6)}`,
          );
        }
        const refs = [...ids]
          .slice(0, MAX_REFS)
          .map((id) => ({ system: "slack", kind: "message", id }));
        return { ok: true, refs };
      },
      get: unsupported,
    },

    actions: {
      /** @param {any} [_params] @param {any} [_ctx] @returns {Promise<any>} */
      async list(_params, _ctx) {
        return { ok: true, actions: structuredClone(ACTIONS) };
      },

      /**
       * integration.md 4.2 step 2 and 7: the user must be a member of the
       * channel. The target is not normalised.
       * @param {any} params @param {Ctx} ctx @returns {Promise<any>}
       */
      async validate(params, ctx) {
        const def = ACTIONS.find((a) => a.name === params?.action);
        if (!def)
          return invalid(
            "action must be message.post or message.reply",
            "/action",
          );
        const target = params.target;
        if (!isObject(target))
          return invalid("target must be an object", "/target");
        const props = def.target_schema.properties;
        const extra = Object.keys(target).find((k) => !Object.hasOwn(props, k));
        if (extra !== undefined) {
          return invalid(
            `${def.name} has no target field ${extra}`,
            `/target/${extra}`,
          );
        }
        const channel = target.channel;
        if (typeof channel !== "string" || !channel) {
          return invalid("channel must be a channel id", "/target/channel");
        }
        if (def.name === "message.reply" && !isTs(target.thread_ts)) {
          return invalid(
            "thread_ts must be the ts of the thread's first message",
            "/target/thread_ts",
          );
        }
        const content = params.content;
        if (typeof content !== "string" || content.length > MAX_CONTENT) {
          return invalid(
            `content must be text of at most ${MAX_CONTENT} characters`,
            "/content",
          );
        }
        const r = await call(ctx, "conversations.info", [["channel", channel]]);
        if ("miss" in r) {
          return r.miss.code === "not_found"
            ? invalid(`channel ${channel} was not found`, "/target/channel")
            : r.miss;
        }
        const info = r.body.channel;
        if (!(info?.is_member === true || info?.is_im === true)) {
          return invalid(
            `you are not a member of channel ${channel}`,
            "/target/channel",
          );
        }
        return { ok: true };
      },

      preview: unsupported,
      send: unsupported,
    },
  };
}

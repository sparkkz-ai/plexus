// integration-github: refs and poll (plugin/integration.md 2, 3 and 5). The
// actions group is declared absent until it is built.

const DEFAULT_API = "https://api.github.com";
const TTL_MS = 10 * 60 * 1000;
const MAX_REFS = 100;
const MAX_GET = 50;
const MAX_TEXT = 100000;
const DEFAULT_RETRY_S = 60;
const LOOKUP_CONCURRENCY = 6;
const OVERLAP_MS = 2 * 60 * 1000;
const POLL_TIMEOUT_MS = 120000;
const SEARCH_PAGE = 100;
const MAX_EVENT_TEXT = 2000;
const MAX_BY = 120;
// Among events at the same time, the first listed describes the change.
const EVENT_RANK = Object.freeze([
  "merged",
  "closed",
  "reviewed",
  "checks_failed",
  "review_requested",
  "commented",
  "opened",
]);
const KINDS = Object.freeze(["pr", "issue"]);
const NAME = "[A-Za-z0-9_.-]+";
const REF_TEXT = new RegExp(
  `https?://(?:www\\.)?github\\.com/(${NAME})/(${NAME})/(pull|issues)/(\\d+)(?![A-Za-z0-9_])` +
    `|(?<![A-Za-z0-9_./-])(${NAME})/(${NAME})#(\\d+)(?![A-Za-z0-9_])`,
  "gi",
);
const REF_ID = new RegExp(`^(${NAME})/(${NAME})#([1-9][0-9]*)$`);
const REPO = new RegExp(`^${NAME}/${NAME}$`);
const MAX_ITEMS = 500;
const FAILED_CHECKS = Object.freeze(["failure", "timed_out"]);
const DECISIVE_REVIEWS = Object.freeze([
  "APPROVED",
  "CHANGES_REQUESTED",
  "DISMISSED",
]);

/**
 * @typedef {{system: string, kind: string, id: string, role?: string}} Ref
 * @typedef {{status: number, ok: boolean, headers: Headers, json(): Promise<any>}} HttpResponse
 * @typedef {{http: (url: string, options?: any) => Promise<HttpResponse>}} Ctx
 * @typedef {{title: string, state: string, state_label: string, url: string, attention?: {reason: string}}} Found
 * @typedef {{found: Found} | {code: string} | {retryAfter: number}} Outcome
 * @typedef {{at: number, outcome: Promise<Outcome>}} CacheEntry
 * @typedef {{type: string, text: string, by?: string}} PollEvent
 * @typedef {{key: string, kind: string, title: string, url?: string, updated: string, refs?: Ref[], event?: PollEvent}} PollItem
 * @typedef {{item: PollItem, repo: string, n: number, updatedMs: number, createdMs: number, author: string, open: boolean}} Seen
 */

/** @param {string} name */
const usableName = (name) => name !== "." && name !== "..";

/**
 * The canonical id of a pull request or issue: GitHub names are
 * case-insensitive, so two spellings of one object give one id.
 * @param {string} owner @param {string} repo @param {string} number
 * @returns {string | null}
 */
function canonicalId(owner, repo, number) {
  const n = Number(number);
  if (!Number.isSafeInteger(n) || n < 1) return null;
  if (!usableName(owner) || !usableName(repo)) return null;
  return `${owner.toLowerCase()}/${repo.toLowerCase()}#${n}`;
}

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObject = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** @param {unknown} v @returns {number} epoch ms, NaN when not a time */
const timeOf = (v) => (typeof v === "string" ? Date.parse(v) : Number.NaN);

/** @param {number} ms ISO time to the second */
const isoSecond = (ms) =>
  new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");

/**
 * Maps `list` through `fn`, at most `limit` at a time, keeping input order.
 * Once `halt` holds for a result, no further item is started.
 * @template T, R
 * @param {T[]} list @param {number} limit
 * @param {(v: T) => Promise<R>} fn @param {(r: R) => boolean} [halt]
 * @returns {Promise<(R | undefined)[]>}
 */
async function mapBounded(list, limit, fn, halt = () => false) {
  /** @type {(R | undefined)[]} */
  const out = new Array(list.length).fill(undefined);
  let next = 0;
  let halted = false;
  const worker = async () => {
    while (!halted && next < list.length) {
      const i = next++;
      out[i] = await fn(list[i]);
      if (halt(out[i])) halted = true;
    }
  };
  const workers = Math.min(limit, list.length);
  await Promise.all(Array.from({ length: workers }, worker));
  return out;
}

/**
 * The URL of the `rel="last"` page in a Link header.
 * @param {string | null} link @returns {string | null}
 */
function lastLink(link) {
  for (const part of (link ?? "").split(",")) {
    const m = /^\s*<([^>]+)>\s*;\s*rel="last"\s*$/.exec(part);
    if (m) return m[1];
  }
  return null;
}

/**
 * @param {string} reason @param {string} field
 */
const invalid = (reason, field) => ({
  ok: false,
  code: "invalid",
  reason,
  field,
});

/** @param {{retryAfter: number}} o */
const rateLimited = (o) => ({
  ok: false,
  code: "rate_limited",
  reason: "GitHub rate limit reached",
  retry_after_s: o.retryAfter,
});

/** @param {Outcome} o */
function pollFailure(o) {
  if ("retryAfter" in o) return rateLimited(o);
  const code = "code" in o ? o.code : "internal";
  return { ok: false, code, reason: `a GitHub request failed (${code})` };
}

/** @param {{miss: Outcome}} r */
const notFound = (r) => "code" in r.miss && r.miss.code === "not_found";

/**
 * The cursor's `since` (integration.md 5) in epoch ms; null when there is no
 * usable cursor, which makes the poll a first poll (PL2).
 * @param {unknown} cursor @returns {number | null}
 */
function readCursor(cursor) {
  if (typeof cursor !== "string") return null;
  try {
    const c = JSON.parse(cursor);
    const since = isObject(c) ? timeOf(c.since) : Number.NaN;
    return Number.isNaN(since) ? null : since;
  } catch {
    return null;
  }
}

/** @param {string} q */
const searchPath = (q) =>
  `/search/issues?q=${encodeURIComponent(q)}&sort=updated&order=desc&per_page=${SEARCH_PAGE}`;

/** @param {any} who */
const loginOf = (who) => String(who?.login ?? "");

/**
 * A search result or issue as a poll item, with what the events need.
 * @param {any} raw @returns {Seen | null}
 */
function toSeen(raw) {
  const m = /\/repos\/([^/]+)\/([^/]+)$/.exec(
    String(raw?.repository_url ?? ""),
  );
  if (!m) return null;
  const key = canonicalId(m[1], m[2], String(raw?.number ?? ""));
  const updatedMs = timeOf(raw?.updated_at);
  if (key === null || Number.isNaN(updatedMs)) return null;
  /** @type {PollItem} */
  const item = {
    key,
    kind: isObject(raw?.pull_request) ? "pr" : "issue",
    title: String(raw?.title ?? "").slice(0, 300) || key,
    updated: new Date(updatedMs).toISOString(),
  };
  if (typeof raw?.html_url === "string" && /^https?:\/\//.test(raw.html_url)) {
    item.url = raw.html_url;
  }
  const [repo, n] = key.split("#");
  return {
    item,
    repo,
    n: Number(n),
    updatedMs,
    createdMs: timeOf(raw?.created_at),
    author: loginOf(raw?.user),
    open: raw?.state === "open",
  };
}

/**
 * Builds the plugin implementation for `serve`.
 * @param {{now: () => number}} deps `now` returns epoch milliseconds
 */
export function createPlugin({ now }) {
  let api = DEFAULT_API;
  let token = "";
  let me = "";
  /** @type {Map<string, CacheEntry>} */
  const cache = new Map();

  /** @param {Ctx} ctx @param {string} path a path under api_url, or a URL */
  function request(ctx, path) {
    const url = /^https?:\/\//.test(path) ? path : api + path;
    return ctx.http(url, {
      method: "GET",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "plexus-integration-github",
      },
    });
  }

  /** @param {HttpResponse} res @returns {number} */
  function retryAfter(res) {
    const after = Number(res.headers.get("retry-after"));
    if (Number.isFinite(after) && after > 0) return Math.ceil(after);
    const reset = Number(res.headers.get("x-ratelimit-reset"));
    if (Number.isFinite(reset) && reset > 0) {
      return Math.max(1, Math.ceil(reset - now() / 1000));
    }
    return DEFAULT_RETRY_S;
  }

  /** @param {HttpResponse} res @returns {Outcome} */
  function failure(res) {
    const limited =
      res.status === 429 ||
      (res.status === 403 &&
        (res.headers.get("x-ratelimit-remaining") === "0" ||
          res.headers.has("retry-after")));
    if (limited) return { retryAfter: retryAfter(res) };
    if (res.status === 404) return { code: "not_found" };
    if (res.status === 401 || res.status === 403)
      return { code: "unauthorized" };
    if (res.status >= 500) return { code: "unavailable" };
    return { code: "internal" };
  }

  /**
   * GET a path; a response that is not 2xx becomes an Outcome.
   * @param {Ctx} ctx @param {string} path
   * @returns {Promise<{body: any, headers: Headers} | {miss: Outcome}>}
   */
  async function read(ctx, path) {
    let res;
    try {
      res = await request(ctx, path);
    } catch {
      return { miss: { code: "unavailable" } };
    }
    if (!res.ok) return { miss: failure(res) };
    return { body: await res.json(), headers: res.headers };
  }

  /**
   * @param {any} body @param {string} fallback
   * @returns {{title: string, url: string}}
   */
  function common(body, fallback) {
    const url =
      typeof body?.html_url === "string" && /^https?:\/\//.test(body.html_url)
        ? body.html_url
        : fallback;
    return { title: String(body?.title ?? "").slice(0, 300), url };
  }

  /** @param {any} who */
  const isMe = (who) =>
    typeof who?.login === "string" &&
    who.login.toLowerCase() === me.toLowerCase();

  /**
   * @param {Ctx} ctx @param {string} repo @param {number} n
   * @returns {Promise<Outcome>}
   */
  async function issue(ctx, repo, n) {
    const r = await read(ctx, `/repos/${repo}/issues/${n}`);
    if ("miss" in r) return r.miss;
    const body = r.body;
    const base = common(body, `https://github.com/${repo}/issues/${n}`);
    if (body?.state === "closed") {
      const merged = Boolean(body?.pull_request?.merged_at);
      return {
        found: {
          ...base,
          state: "closed",
          state_label: merged ? "merged" : "closed",
        },
      };
    }
    return { found: { ...base, state: "open", state_label: "open" } };
  }

  /**
   * integration.md 5: draft or open without review is open; open with
   * reviews or checks running is active; merged or closed is closed.
   * @param {Ctx} ctx @param {string} repo @param {number} n
   * @returns {Promise<Outcome>}
   */
  async function pull(ctx, repo, n) {
    const r = await read(ctx, `/repos/${repo}/pulls/${n}`);
    if ("miss" in r) {
      const missing = "code" in r.miss && r.miss.code === "not_found";
      return missing ? issue(ctx, repo, n) : r.miss;
    }
    const pr = r.body;
    const base = common(pr, `https://github.com/${repo}/pull/${n}`);
    if (pr?.merged === true || pr?.merged_at) {
      return { found: { ...base, state: "closed", state_label: "merged" } };
    }
    if (pr?.state === "closed") {
      return { found: { ...base, state: "closed", state_label: "closed" } };
    }

    const reviewsRead = await read(
      ctx,
      `/repos/${repo}/pulls/${n}/reviews?per_page=100`,
    );
    if ("miss" in reviewsRead) return reviewsRead.miss;
    const sha = encodeURIComponent(String(pr?.head?.sha ?? ""));
    const checksRead = await read(
      ctx,
      `/repos/${repo}/commits/${sha}/check-runs?per_page=100`,
    );
    if ("miss" in checksRead) return checksRead.miss;

    /** @type {any[]} */
    const reviews = Array.isArray(reviewsRead.body) ? reviewsRead.body : [];
    /** @type {any[]} */
    const runs = Array.isArray(checksRead.body?.check_runs)
      ? checksRead.body.check_runs
      : [];
    const reviewed = reviews.some((v) => v?.state && v.state !== "PENDING");
    const running = runs.some((c) => c?.status !== "completed");
    const draft = pr?.draft === true;

    /** @type {Found} */
    const found = {
      ...base,
      state: !draft && (reviewed || running) ? "active" : "open",
      state_label: draft ? "draft" : "open",
    };
    const requested = Array.isArray(pr?.requested_reviewers)
      ? pr.requested_reviewers.some(isMe)
      : false;
    if (requested) {
      found.attention = { reason: "review requested" };
    } else if (isMe(pr?.user)) {
      /** @type {Map<string, string>} */
      const latest = new Map();
      for (const v of reviews) {
        if (DECISIVE_REVIEWS.includes(v?.state)) {
          latest.set(String(v?.user?.login ?? "").toLowerCase(), v.state);
        }
      }
      if ([...latest.values()].includes("CHANGES_REQUESTED")) {
        found.attention = { reason: "changes requested" };
      } else if (runs.some((c) => FAILED_CHECKS.includes(c?.conclusion))) {
        found.attention = { reason: "CI failed" };
      }
    }
    return { found };
  }

  /**
   * At most one fetch per ref per 10 minutes; concurrent asks share it.
   * @param {Ctx} ctx @param {Ref} ref
   * @returns {Promise<Outcome>}
   */
  async function lookup(ctx, ref) {
    const key = `${ref.kind}:${ref.id.toLowerCase()}`;
    const at = now();
    let entry = cache.get(key);
    if (!entry || at - entry.at >= TTL_MS) {
      for (const [k, e] of cache) if (at - e.at >= TTL_MS) cache.delete(k);
      const [, owner, repo, number] = /** @type {RegExpExecArray} */ (
        REF_ID.exec(ref.id)
      );
      const path = `${owner}/${repo}`;
      const n = Number(number);
      const outcome = (ref.kind === "issue" ? issue : pull)(ctx, path, n).catch(
        () => /** @type {Outcome} */ ({ code: "internal" }),
      );
      entry = { at, outcome };
      cache.set(key, entry);
    }
    const outcome = await entry.outcome;
    if ("retryAfter" in outcome && cache.get(key) === entry) cache.delete(key);
    return outcome;
  }

  /**
   * The event describing the latest change to one item at or after
   * `cutoff`, leaving out the user's own actions (PL4).
   * @param {Ctx} ctx @param {Seen} s @param {number} cutoff @param {string} who
   * @returns {Promise<{event?: PollEvent} | {miss: Outcome}>}
   */
  async function eventFor(ctx, s, cutoff, who) {
    /** @param {string} login */
    const mine = (login) => login.toLowerCase() === who.toLowerCase();
    /** @type {{at: number, event: PollEvent}[]} */
    const seen = [];
    /**
     * @param {string} type @param {number} at @param {string} text
     * @param {string} [by]
     */
    const add = (type, at, text, by) => {
      if (Number.isNaN(at) || at < cutoff) return;
      if (by !== undefined && mine(by)) return;
      /** @type {PollEvent} */
      const event = { type, text: text.slice(0, MAX_EVENT_TEXT) };
      if (by) event.by = by.slice(0, MAX_BY);
      seen.push({ at, event });
    };
    const name = (/** @type {string} */ by) => by || "someone";

    add("opened", s.createdMs, `Opened by ${name(s.author)}`, s.author);

    const first = await read(
      ctx,
      `/repos/${s.repo}/issues/${s.n}/timeline?per_page=100`,
    );
    /** @type {any[]} */
    let entries = [];
    if ("miss" in first) {
      if (!notFound(first)) return first;
    } else {
      entries = Array.isArray(first.body) ? first.body : [];
      // The timeline runs oldest first; recent events are on the last page.
      const last = lastLink(first.headers.get("link"));
      if (last?.startsWith(`${api}/`)) {
        const more = await read(ctx, last);
        if ("miss" in more) {
          if (!notFound(more)) return more;
        } else if (Array.isArray(more.body)) {
          entries = entries.concat(more.body);
        }
      }
    }
    for (const e of entries) {
      const actor = loginOf(e?.actor);
      if (e?.event === "commented") {
        const by = loginOf(e.user) || actor;
        add("commented", timeOf(e.created_at), `${name(by)} commented`, by);
      } else if (e?.event === "reviewed") {
        const by = loginOf(e.user) || actor;
        const state = String(e.state ?? "").toLowerCase();
        const verb =
          state === "approved"
            ? "approved"
            : state === "changes_requested"
              ? "requested changes"
              : "reviewed";
        add("reviewed", timeOf(e.submitted_at), `${name(by)} ${verb}`, by);
      } else if (e?.event === "review_requested") {
        if (mine(loginOf(e.requested_reviewer))) {
          const text = `${name(actor)} requested your review`;
          add("review_requested", timeOf(e.created_at), text, actor);
        }
      } else if (e?.event === "merged" || e?.event === "closed") {
        const verb = e.event === "merged" ? "Merged" : "Closed";
        add(e.event, timeOf(e.created_at), `${verb} by ${name(actor)}`, actor);
      }
    }

    if (s.item.kind === "pr" && s.open && mine(s.author)) {
      const pr = await read(ctx, `/repos/${s.repo}/pulls/${s.n}`);
      if ("miss" in pr) {
        if (!notFound(pr)) return pr;
      } else if (pr.body?.head?.sha) {
        const sha = encodeURIComponent(String(pr.body.head.sha));
        const runs = await read(
          ctx,
          `/repos/${s.repo}/commits/${sha}/check-runs?per_page=100`,
        );
        if ("miss" in runs) {
          if (!notFound(runs)) return runs;
        } else {
          /** @type {any[]} */
          const all = Array.isArray(runs.body?.check_runs)
            ? runs.body.check_runs
            : [];
          const failed = all.filter(
            (c) =>
              FAILED_CHECKS.includes(c?.conclusion) &&
              timeOf(c?.completed_at) >= cutoff,
          );
          if (failed.length > 0) {
            const at = Math.max(...failed.map((c) => timeOf(c.completed_at)));
            const names = failed.map((c) => String(c?.name ?? "check"));
            add("checks_failed", at, `CI failed: ${names.join(", ")}`);
          }
        }
      }
    }

    if (seen.length === 0) return {};
    seen.sort(
      (a, b) =>
        b.at - a.at ||
        EVENT_RANK.indexOf(a.event.type) - EVENT_RANK.indexOf(b.event.type),
    );
    return { event: seen[0].event };
  }

  /** @param {unknown} ref @returns {ref is Ref} */
  function validRef(ref) {
    if (!isObject(ref)) return false;
    if (ref.system !== "github" || !KINDS.includes(ref.kind)) return false;
    if (typeof ref.id !== "string") return false;
    const m = REF_ID.exec(ref.id);
    return m !== null && usableName(m[1]) && usableName(m[2]);
  }

  return {
    describe: {
      id: "integration-github",
      interface: "integration",
      protocol: 1,
      version: "0.1.0",
      capabilities: {
        refs: true,
        poll: true,
        actions: false,
        ref_kinds: [...KINDS],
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
      api = (
        typeof config.api_url === "string" ? config.api_url : DEFAULT_API
      ).replace(/\/+$/, "");
      me = typeof config.me === "string" ? config.me : "";
      token = params?.secrets?.github_token;
      cache.clear();
      if (typeof token !== "string" || token.length === 0) {
        token = "";
        return {
          ok: false,
          code: "unauthorized",
          reason: "the secret github_token is not set",
        };
      }
      try {
        const res = await request(ctx, "/user");
        if (res.status === 401) {
          return {
            ok: false,
            code: "unauthorized",
            reason: "GitHub rejected the token",
          };
        }
      } catch {
        // Unreachable at start-up: stay ready (integration.md 1).
      }
      return { ok: true };
    },

    /**
     * integration.md 3 and 5. The set searches are not limited by time, so
     * `sets` is always complete (PL5); events come only after the first poll
     * (PL2, SD22) and only for items updated since the cursor minus 2 minutes.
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
      const who =
        typeof config.me === "string" && config.me.length > 0 ? config.me : me;
      const scope = (Array.isArray(config.repos) ? config.repos : [])
        .filter((r) => typeof r === "string" && REPO.test(r))
        .map((r) => ` repo:${r}`)
        .join("");
      const since = readCursor(cursor);
      const cutoff = since === null ? null : since - OVERLAP_MS;

      /** @type {Map<string, Ref[]>} */
      const tracked = new Map();
      for (const job of jobs) {
        for (const ref of job.refs) {
          if (ref?.role !== "tracked" || !validRef(ref)) continue;
          const key = ref.id.toLowerCase();
          const list = tracked.get(key) ?? [];
          if (!list.some((r) => r.kind === ref.kind)) {
            list.push({ system: ref.system, kind: ref.kind, id: ref.id });
          }
          tracked.set(key, list);
        }
      }

      /** @type {[string | null, string][]} */
      const queries = [
        ["review_requested", `is:pr is:open review-requested:${who}`],
        ["assigned", `is:open assignee:${who}`],
      ];
      if (cutoff !== null) {
        const from = isoSecond(cutoff);
        queries.push([null, `is:pr author:${who} updated:>=${from}`]);
      }
      let serverNow = Number.NaN;
      /** @type {Map<string, Seen>} */
      const all = new Map();
      /** @type {Record<string, string[]>} */
      const sets = {};
      for (const [set, q] of queries) {
        const r = await read(ctx, searchPath(q + scope));
        if ("miss" in r) return pollFailure(r.miss);
        // GitHub's clock positions the cursor, so local clock skew cannot
        // open a gap between polls.
        if (Number.isNaN(serverNow)) serverNow = timeOf(r.headers.get("date"));
        /** @type {string[]} */
        const keys = [];
        for (const raw of Array.isArray(r.body?.items) ? r.body.items : []) {
          const s = toSeen(raw);
          if (!s) continue;
          if (!keys.includes(s.item.key)) keys.push(s.item.key);
          if (!all.has(s.item.key)) all.set(s.item.key, s);
        }
        if (set) sets[set] = keys;
      }
      const at = Number.isNaN(serverNow) ? now() : serverNow;

      /** @type {Map<string, PollEvent>} */
      const events = new Map();
      if (cutoff !== null) {
        const missing = [...tracked.keys()].filter((k) => !all.has(k));
        const reads = await mapBounded(
          missing,
          LOOKUP_CONCURRENCY,
          (key) => {
            const [, owner, repo, n] = /** @type {RegExpExecArray} */ (
              REF_ID.exec(key)
            );
            return read(ctx, `/repos/${owner}/${repo}/issues/${n}`);
          },
          (r) => "miss" in r && !notFound(r),
        );
        for (const r of reads) {
          if (!r) continue;
          if ("miss" in r) {
            if (notFound(r)) continue;
            return pollFailure(r.miss);
          }
          const s = toSeen(r.body);
          if (s && s.updatedMs >= cutoff && !all.has(s.item.key)) {
            all.set(s.item.key, s);
          }
        }
        const changed = [...all.values()].filter((s) => s.updatedMs >= cutoff);
        const found = await mapBounded(
          changed,
          LOOKUP_CONCURRENCY,
          (s) => eventFor(ctx, s, cutoff, who),
          (r) => "miss" in r,
        );
        for (const [i, r] of found.entries()) {
          if (!r) continue;
          if ("miss" in r) return pollFailure(r.miss);
          if (r.event) events.set(changed[i].item.key, r.event);
        }
      }

      const items = [...all.values()].slice(0, MAX_ITEMS).map((s) => {
        /** @type {PollItem} */
        const item = { ...s.item };
        const refs = tracked.get(item.key);
        if (refs) item.refs = refs;
        const event = events.get(item.key);
        if (event) item.event = event;
        return item;
      });
      return {
        ok: true,
        items,
        cursor: JSON.stringify({ since: isoSecond(at) }),
        sets,
      };
    },

    refs: {
      /** Offline: parsing makes no request. @param {any} params @param {Ctx} [_ctx] */
      async parse(params, _ctx) {
        const text = params?.text;
        if (typeof text !== "string") {
          return invalid("text must be a string", "/text");
        }
        if (text.length > MAX_TEXT) {
          return invalid(`text is longer than ${MAX_TEXT} characters`, "/text");
        }
        /** @type {Map<string, string | null>} */
        const kinds = new Map();
        for (const m of text.matchAll(REF_TEXT)) {
          const url = m[1] !== undefined;
          const id = url
            ? canonicalId(m[1], m[2], m[4])
            : canonicalId(m[5], m[6], m[7]);
          if (id === null) continue;
          const kind = url
            ? m[3].toLowerCase() === "pull"
              ? "pr"
              : "issue"
            : null;
          if (!kinds.has(id)) kinds.set(id, kind);
          else if (kinds.get(id) === null && kind) kinds.set(id, kind);
        }
        const refs = [...kinds]
          .slice(0, MAX_REFS)
          .map(([id, kind]) => ({ system: "github", kind: kind ?? "pr", id }));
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
            "each ref must be a github pr or issue with id <owner>/<repo>#<number>",
            `/refs/${bad}`,
          );
        }
        // Bounded parallel lookups keep a cold batch of 50 within the call
        // timeout (plugin/README.md 3.6).
        const outcomes = await mapBounded(
          /** @type {Ref[]} */ (refs),
          LOOKUP_CONCURRENCY,
          (ref) => lookup(ctx, ref),
          (o) => "retryAfter" in o,
        );
        const limited = outcomes.find((o) => o && "retryAfter" in o);
        if (limited && "retryAfter" in limited) return rateLimited(limited);
        const items = /** @type {Ref[]} */ (refs).map((ref, i) => {
          const outcome = /** @type {Outcome} */ (outcomes[i]);
          return "found" in outcome
            ? { ref, ok: true, ...outcome.found }
            : { ref, ok: false, code: /** @type {any} */ (outcome).code };
        });
        return { ok: true, items };
      },
    },
  };
}

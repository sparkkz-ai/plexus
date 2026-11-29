// integration-github: refs (plugin/integration.md 2 and 5). The poll and
// actions groups are declared absent until they are built.

const DEFAULT_API = "https://api.github.com";
const TTL_MS = 10 * 60 * 1000;
const MAX_REFS = 100;
const MAX_GET = 50;
const MAX_TEXT = 100000;
const DEFAULT_RETRY_S = 60;
const KINDS = Object.freeze(["pr", "issue"]);
const NAME = "[A-Za-z0-9_.-]+";
const REF_TEXT = new RegExp(
  `https?://(?:www\\.)?github\\.com/(${NAME})/(${NAME})/(pull|issues)/(\\d+)(?![A-Za-z0-9_])` +
    `|(?<![A-Za-z0-9_./-])(${NAME})/(${NAME})#(\\d+)(?![A-Za-z0-9_])`,
  "gi",
);
const REF_ID = new RegExp(`^(${NAME})/(${NAME})#([1-9][0-9]*)$`);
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

/**
 * @param {string} reason @param {string} field
 */
const invalid = (reason, field) => ({
  ok: false,
  code: "invalid",
  reason,
  field,
});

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

  /** @param {Ctx} ctx @param {string} path */
  function request(ctx, path) {
    return ctx.http(api + path, {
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
   * @returns {Promise<{body: any} | {miss: Outcome}>}
   */
  async function read(ctx, path) {
    let res;
    try {
      res = await request(ctx, path);
    } catch {
      return { miss: { code: "unavailable" } };
    }
    if (!res.ok) return { miss: failure(res) };
    return { body: await res.json() };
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
        poll: false,
        actions: false,
        ref_kinds: [...KINDS],
      },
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
        const items = [];
        for (const ref of /** @type {Ref[]} */ (refs)) {
          const outcome = await lookup(ctx, ref);
          if ("retryAfter" in outcome) {
            return {
              ok: false,
              code: "rate_limited",
              reason: "GitHub rate limit reached",
              retry_after_s: outcome.retryAfter,
            };
          }
          items.push(
            "found" in outcome
              ? { ref, ok: true, ...outcome.found }
              : { ref, ok: false, code: outcome.code },
          );
        }
        return { ok: true, items };
      },
    },
  };
}

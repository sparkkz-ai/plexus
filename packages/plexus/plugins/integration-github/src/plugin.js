// integration-github: refs, poll and actions (plugin/integration.md 2 to 5).
import {
  invalid,
  isObject,
  isoSecond,
  mapBounded,
  retryAfterSeconds,
} from "plexus-plugin-sdk";
import { createActions } from "./actions.js";
import { createGhSignIn, ghHost } from "./gh-sign-in.ts";
import { issueExtra, issueQuery } from "./issues.js";

const DEFAULT_API = "https://api.github.com";
const TTL_MS = 10 * 60 * 1000;
const MAX_REFS = 100;
const MAX_GET = 50;
const MAX_TEXT = 100000;
const DEFAULT_RETRY_S = 60;
const LOOKUP_CONCURRENCY = 6;
const OVERLAP_MS = 2 * 60 * 1000;
const POLL_TIMEOUT_MS = 120000;
const SEND_TIMEOUT_MS = 300000;
const SEARCH_PAGE = 100;
// GitHub search returns at most 1000 results: 10 pages of 100.
const SEARCH_PAGES = 10;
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
const KINDS = Object.freeze(["pr", "issue", "repo"]);
const WATCH = Object.freeze(["own_prs", "review_requested", "assigned"]);
// Events about the user's own pull requests: what `own_pr_events` filters.
const OWN_PR_EVENTS = Object.freeze([
  "commented",
  "reviewed",
  "checks_failed",
  "merged",
  "closed",
  "opened",
  "review_requested",
]);
// Event types whose `by` is somebody commenting or reviewing, so `ignore_authors` applies.
const VOICE_EVENTS = Object.freeze(["commented", "reviewed"]);
const NAME = "[A-Za-z0-9_.-]+";
const REF_TEXT = new RegExp(
  `https?://(?:www\\.)?github\\.com/(${NAME})/(${NAME})/(pull|issues)/(\\d+)(?![A-Za-z0-9_])` +
    `|(?<![A-Za-z0-9_./-])(${NAME})/(${NAME})#(\\d+)(?![A-Za-z0-9_])`,
  "gi",
);
const REF_ID = new RegExp(`^(${NAME})/(${NAME})#([1-9][0-9]*)$`);
const REPO = new RegExp(`^${NAME}/${NAME}$`);
const MAX_ITEMS = 500;
const DEFAULT_WATCH_MAX = 200;
const MAX_WATCH_MAX = 500;
const MAX_QUERY = 2000;
/** Levels of sub-issues a watch follows. */
const WATCH_LEVELS = 5;
const SUB_ISSUE_PAGES = 5;
/** The secrets `token_secret` may name; `token` names one without the prefix. */
const TOKEN_SECRETS = Object.freeze([
  "github_token",
  "github_token_2",
  "github_token_3",
]);
const FAILED_CHECKS = Object.freeze(["failure", "timed_out"]);
const SUMMARY_FAILED = Object.freeze([
  ...FAILED_CHECKS,
  "cancelled",
  "action_required",
]);
const SUMMARY_PASSED = Object.freeze(["success", "neutral", "skipped"]);
const DECISIVE_REVIEWS = Object.freeze([
  "APPROVED",
  "CHANGES_REQUESTED",
  "DISMISSED",
]);

/**
 * @typedef {{system: string, kind: string, id: string, role?: string}} Ref
 * @typedef {{status: number, ok: boolean, headers: Headers, json(): Promise<any>, problem?: string}} HttpResponse `problem`: what the user can do about a refusal
 * @typedef {{http: (url: string, options?: any) => Promise<HttpResponse>, exec: (argv: string[], options?: any) => Promise<{exit: number, stdout: string, stderr: string, timedOut?: boolean}>, log?: {warn?: (msg: string, fields?: any) => void}}} Ctx
 * @typedef {{title: string, state: string, state_label: string, url: string, attention?: {reason: string}, assignee?: string, blocked?: true, detail?: {branch: string, merged?: true, checks?: string, head_sha?: string, mergeable?: string} | {default_branch: string, protected: boolean}}} Found
 * @typedef {{found: Found} | {code: string, detail?: string, problem?: string} | {retryAfter: number}} Outcome `problem`: what the user can do about it
 * @typedef {{at: number, outcome: Promise<Outcome>}} CacheEntry
 * @typedef {{type: string, text: string, by?: string}} PollEvent
 * @typedef {{key: string, kind: string, title: string, url?: string, updated: string, refs?: Ref[], event?: PollEvent}} PollItem
 * @typedef {{item: PollItem, repo: string, n: number, updatedMs: number, createdMs: number, author: string, open: boolean}} Seen
 * @typedef {{me: string, token: string, secret: string, gh: import("./gh-sign-in.ts").GhSignIn | null, covers: (repo: string) => boolean}} Account `token` is the last one read when `gh` is set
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

/** @param {unknown} v @returns {number} epoch ms, NaN when not a time */
const timeOf = (v) => (typeof v === "string" ? Date.parse(v) : Number.NaN);

/**
 * The URL of the `rel="<rel>"` page in a Link header.
 * @param {string | null} link @param {string} rel @returns {string | null}
 */
function linkOf(link, rel) {
  for (const part of (link ?? "").split(",")) {
    const m = /^\s*<([^>]+)>\s*;\s*rel="([a-z]+)"\s*$/.exec(part);
    if (m && m[2] === rel) return m[1];
  }
  return null;
}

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
  if ("problem" in o && o.problem)
    return { ok: false, code, reason: o.problem };
  const detail = "detail" in o && o.detail ? `: ${o.detail}` : "";
  return {
    ok: false,
    code,
    reason: `a GitHub request failed (${code}${detail})`,
  };
}

/** @param {{miss: Outcome}} r */
const notFound = (r) => "code" in r.miss && r.miss.code === "not_found";

/**
 * Reads the cursor. `since` (integration.md 5) is null when there is no usable
 * one, which makes the poll a first poll (PL2). `after` and `start` are set
 * while a result is continued with `more` (PL6): the next page holds keys
 * after `after`, and the final cursor's `since` is `start`.
 * @param {unknown} cursor
 * @returns {{since: number | null, after: string | null, start: number | null}}
 */
function readCursor(cursor) {
  const none = { since: null, after: null, start: null };
  if (typeof cursor !== "string") return none;
  let c;
  try {
    c = JSON.parse(cursor);
  } catch {
    return none;
  }
  if (!isObject(c)) return none;
  const since = timeOf(c.since);
  const start = timeOf(c.start);
  const paged = typeof c.after === "string" && !Number.isNaN(start);
  return {
    since: Number.isNaN(since) ? null : since,
    after: paged ? c.after : null,
    start: paged ? start : null,
  };
}

/** @param {string} q */
const searchPath = (q) =>
  `/search/issues?q=${encodeURIComponent(q)}&sort=updated&order=desc&per_page=${SEARCH_PAGE}`;

/**
 * The login patterns of `ignore_authors` as one test: exact match, case
 * insensitive, `*` matches any run of characters.
 * @param {unknown} patterns @returns {(login: string) => boolean}
 */
function authorMatcher(patterns) {
  const list = (Array.isArray(patterns) ? patterns : []).filter(
    (p) => typeof p === "string" && p.length > 0,
  );
  const regexes = list.map(
    (p) =>
      new RegExp(
        `^${p
          .split("*")
          .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
          .join(".*")}$`,
        "i",
      ),
  );
  return (login) => login.length > 0 && regexes.some((r) => r.test(login));
}

/**
 * An account's `owners` as one test of `<owner>/<name>`, or of an owner alone:
 * an entry with a slash is for repositories, any other for their owner.
 * @param {unknown[]} owners @returns {(repo: string) => boolean}
 */
function repoMatcher(owners) {
  const isRepo = (/** @type {unknown} */ o) => String(o).includes("/");
  const repos = authorMatcher(owners.filter(isRepo));
  const whole = authorMatcher(owners.filter((o) => !isRepo(o)));
  return (repo) =>
    whole(repo.split("/")[0]) || (repo.includes("/") && repos(repo));
}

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
  /** Ordered; the first is the default (integration.md 5). @type {Account[]} */
  let accounts = [];
  let multi = false;
  let allowDefaultBranchPush = false;
  /** @type {Account} */
  const NONE = {
    me: "",
    token: "",
    secret: "",
    gh: null,
    covers: () => false,
  };

  /**
   * The account for a repository: the first whose `owners` match, else the
   * first account.
   * @param {string} repo `<owner>/<name>`, or an owner alone @returns {Account}
   */
  const accountFor = (repo) =>
    accounts.find((a) => a.covers(repo)) ?? accounts[0] ?? NONE;

  /**
   * The account for a request path: its `/repos/<owner>/<name>`, else the
   * first account.
   * @param {string} path @returns {Account}
   */
  const accountOfPath = (path) =>
    accountFor(/\/repos\/([^/?#]+\/[^/?#]+)/.exec(path)?.[1] ?? "");
  /** @type {Map<string, CacheEntry>} */
  const cache = new Map();

  /** Names an account in a log line. @param {Account} account */
  const labelOf = (account) =>
    account.gh ? { gh: account.me } : { secret: account.secret };

  /**
   * The account's token, or why there is none. `refused` is a token GitHub
   * answered 401 to.
   * @param {Ctx} ctx @param {Account} account @param {string} [refused]
   * @returns {Promise<import("./gh-sign-in.ts").SignIn>}
   */
  async function signIn(ctx, account, refused) {
    if (!account.gh) return { token: account.token };
    const got = await account.gh.get(ctx, refused);
    if ("token" in got) account.token = got.token;
    return got;
  }

  /** @param {Account} account @param {string} owner */
  const ssoProblem = (account, owner) =>
    `${owner || "an organisation"} needs SSO authorisation: ${
      account.gh
        ? `sign in to it in the browser, then run gh auth refresh --hostname ${account.gh.host}`
        : "authorise the token for SSO in GitHub's token settings"
    }`;

  /**
   * Sends a request with the account's token. A 401 to a token from gh is
   * tried once more when gh has a newer one: GitHub refuses it before acting,
   * so this cannot repeat a write. A response the user can put right carries
   * `problem`.
   * @param {Ctx} ctx @param {string} path a path under api_url, or a URL
   * @param {string} [method] @param {unknown} [body] sent as JSON
   * @param {Account} [account] whose token is sent; by default the path's
   */
  async function request(
    ctx,
    path,
    method = "GET",
    body = undefined,
    account = accountOfPath(path),
  ) {
    const first = await signIn(ctx, account);
    if ("problem" in first) return refused(first.problem);
    let res = await send(ctx, path, method, body, first.token);
    if (res.status === 401 && account.gh) {
      const again = await signIn(ctx, account, first.token);
      if ("problem" in again) return refused(again.problem);
      if (again.token !== first.token) {
        res = await send(ctx, path, method, body, again.token);
      }
      if (res.status === 401) {
        return refused(
          `GitHub refused gh's sign-in for ${account.me}; run gh auth login --hostname ${account.gh.host}`,
        );
      }
    }
    if (res.status === 401) {
      return refused(
        `GitHub refused the token in ${account.secret}; it may have expired or been revoked`,
      );
    }
    if (res.status === 403 && res.headers.has("x-github-sso")) {
      const owner = /\/repos\/([^/?#]+)\//.exec(path)?.[1] ?? "";
      return Object.assign(res, { problem: ssoProblem(account, owner) });
    }
    return res;
  }

  /** @param {string} problem @returns {HttpResponse} */
  const refused = (problem) => ({
    status: 401,
    ok: false,
    headers: new Headers(),
    json: async () => null,
    problem,
  });

  /**
   * @param {Ctx} ctx @param {string} path @param {string} method
   * @param {unknown} body @param {string} token
   */
  function send(ctx, path, method, body, token) {
    const url = /^https?:\/\//.test(path) ? path : api + path;
    /** @type {Record<string, string>} */
    const headers = {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "plexus-integration-github",
    };
    if (body === undefined) return ctx.http(url, { method, headers });
    headers["content-type"] = "application/json";
    return ctx.http(url, { method, headers, body: JSON.stringify(body) });
  }

  /** @param {HttpResponse} res @returns {number} */
  function retryAfter(res) {
    const after = retryAfterSeconds(res);
    if (after !== null) return after;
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
    const detail = `HTTP ${res.status}`;
    if (res.status === 404) return { code: "not_found", detail };
    if (res.status === 401 || res.status === 403)
      return { code: "unauthorized", detail, problem: res.problem };
    if (res.status >= 500) return { code: "unavailable", detail };
    return { code: "internal", detail };
  }

  /**
   * A thrown request (no answer): the network error's code, never its text,
   * which can hold the URL.
   * @param {any} e @returns {Outcome}
   */
  function unreachable(e) {
    const c = e?.cause?.code ?? e?.code ?? e?.name;
    const detail =
      typeof c === "string" && /^[A-Za-z0-9_]{1,60}$/.test(c)
        ? `no answer, ${c}`
        : "no answer";
    return { code: "unavailable", detail };
  }

  /**
   * GET a path; a response that is not 2xx becomes an Outcome.
   * @param {Ctx} ctx @param {string} path @param {Account} [account]
   * @returns {Promise<{body: any, headers: Headers} | {miss: Outcome}>}
   */
  async function read(ctx, path, account = accountOfPath(path)) {
    let res;
    try {
      res = await request(ctx, path, "GET", undefined, account);
    } catch (e) {
      return { miss: unreachable(e) };
    }
    if (!res.ok) return { miss: failure(res) };
    return { body: await res.json(), headers: res.headers };
  }

  /**
   * Reads every page of a search, following `rel="next"`. `complete` is
   * false when GitHub says the results are incomplete, when fewer results
   * were read than `total_count`, or when a later page failed; a first-page
   * failure or any rate limit is a miss. `status` is the failing HTTP status.
   * @param {Ctx} ctx @param {string} q @param {Account} account
   * @returns {Promise<{raws: any[], complete: boolean, date: number} | {miss: Outcome, status?: number}>}
   */
  async function search(ctx, q, account) {
    /** @type {any[]} */
    const raws = [];
    let complete = true;
    let date = Number.NaN;
    let path = searchPath(q);
    for (let page = 1; page <= SEARCH_PAGES; page++) {
      let res;
      /** @type {Outcome | null} */
      let thrown = null;
      try {
        res = await request(ctx, path, "GET", undefined, account);
      } catch (e) {
        res = null;
        thrown = unreachable(e);
      }
      if (!res?.ok) {
        /** @type {Outcome} */
        const miss = res ? failure(res) : /** @type {Outcome} */ (thrown);
        if (page === 1 || "retryAfter" in miss) {
          return { miss, status: res?.status };
        }
        complete = false;
        break;
      }
      const body = await res.json();
      if (page === 1) date = timeOf(res.headers.get("date"));
      if (Array.isArray(body?.items)) raws.push(...body.items);
      if (body?.incomplete_results === true) complete = false;
      const total = Number(body?.total_count);
      if (Number.isFinite(total) && total <= raws.length) break;
      const next = linkOf(res.headers.get("link"), "next");
      if (!next?.startsWith(`${api}/`)) {
        if (Number.isFinite(total)) complete = false;
        break;
      }
      if (page === SEARCH_PAGES) complete = false;
      path = next;
    }
    return { raws, complete, date };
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

  /** @param {string} login */
  const isLogin = (login) => (/** @type {any} */ who) =>
    typeof who?.login === "string" &&
    who.login.toLowerCase() === login.toLowerCase();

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
    return {
      found: {
        ...base,
        state: "open",
        state_label: "open",
        ...issueExtra(body),
      },
    };
  }

  /**
   * A read or searched issue as a `refs.watch` item, or null when it is not
   * one.
   * @param {any} raw @returns {({ref: Ref, ok: true} & Found) | null}
   */
  function watched(raw) {
    const seen = toSeen(raw);
    if (!seen || seen.item.kind !== "issue") return null;
    const state = seen.open ? "open" : "closed";
    return {
      ref: { system: "github", kind: "issue", id: seen.item.key },
      ok: true,
      title: seen.item.title,
      state,
      state_label: state,
      url: seen.item.url ?? `https://github.com/${seen.repo}/issues/${seen.n}`,
      ...(seen.open ? issueExtra(raw) : {}),
    };
  }

  /**
   * The direct sub-issues of an issue. A repository without the feature
   * answers 404, which reads as none.
   * @param {Ctx} ctx @param {string} id
   * @returns {Promise<{raws: any[], complete: boolean} | {miss: Outcome}>}
   */
  async function subIssues(ctx, id) {
    const [repo, n] = id.split("#");
    /** @type {any[]} */
    const raws = [];
    for (let page = 1; page <= SUB_ISSUE_PAGES; page++) {
      const r = await read(
        ctx,
        `/repos/${repo}/issues/${n}/sub_issues?per_page=100&page=${page}`,
      );
      if ("miss" in r) {
        return notFound(r) && page === 1 ? { raws, complete: true } : r;
      }
      const list = Array.isArray(r.body) ? r.body : [];
      raws.push(...list);
      if (list.length < 100) return { raws, complete: true };
    }
    return { raws, complete: false };
  }

  /**
   * The check-run summary for one head commit (integration.md 5).
   * @param {any[]} runs
   * @returns {"passing" | "failing" | "running" | "none"}
   */
  function checksOf(runs) {
    if (runs.length === 0) return "none";
    if (runs.some((c) => SUMMARY_FAILED.includes(c?.conclusion))) {
      return "failing";
    }
    if (runs.some((c) => c?.status !== "completed")) return "running";
    return runs.every((c) => SUMMARY_PASSED.includes(c?.conclusion))
      ? "passing"
      : "failing";
  }

  /**
   * GitHub's `mergeable` and `mergeable_state` as one word. `unknown` while
   * GitHub is still computing.
   * @param {any} pr
   * @returns {"clean" | "conflicting" | "behind" | "blocked" | "unknown"}
   */
  function mergeableOf(pr) {
    const state = String(pr?.mergeable_state ?? "unknown");
    if (state === "dirty" || pr?.mergeable === false) return "conflicting";
    if (state === "behind") return "behind";
    if (["blocked", "draft", "unstable"].includes(state)) return "blocked";
    if (pr?.mergeable === true && ["clean", "has_hooks"].includes(state)) {
      return "clean";
    }
    return "unknown";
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
    const isMe = isLogin(accountFor(repo).me);
    const base = common(pr, `https://github.com/${repo}/pull/${n}`);
    // The branch ties the pull request to a job's worktree, also once merged.
    const branch = String(pr?.head?.ref ?? "");
    if (pr?.merged === true || pr?.merged_at) {
      return {
        found: {
          ...base,
          state: "closed",
          state_label: "merged",
          detail: { branch, merged: true },
        },
      };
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
      detail: {
        checks: checksOf(runs),
        branch,
        head_sha: String(pr?.head?.sha ?? ""),
        mergeable: mergeableOf(pr),
      },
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
   * A repository, with its default branch and whether GitHub protects it
   * (branch protection or a ruleset).
   * @param {Ctx} ctx @param {string} repo
   * @returns {Promise<Outcome>}
   */
  async function repository(ctx, repo) {
    const r = await read(ctx, `/repos/${repo}`);
    if ("miss" in r) return r.miss;
    const branch = String(r.body.default_branch);
    const at = encodeURIComponent(branch);
    const b = await read(ctx, `/repos/${repo}/branches/${at}`);
    if ("miss" in b) return b.miss;
    let isProtected = b.body.protected === true;
    if (!isProtected) {
      const rules = await read(ctx, `/repos/${repo}/rules/branches/${at}`);
      if ("miss" in rules) return rules.miss;
      isProtected = Array.isArray(rules.body) && rules.body.length > 0;
    }
    const archived = r.body.archived === true;
    return {
      found: {
        title: String(r.body.full_name ?? repo),
        state: archived ? "closed" : "open",
        state_label: archived ? "archived" : "open",
        url: String(r.body.html_url),
        detail: { default_branch: branch, protected: isProtected },
      },
    };
  }

  /** @param {Ctx} ctx @param {Ref} ref @returns {Promise<Outcome>} */
  function fetchRef(ctx, ref) {
    if (ref.kind === "repo") return repository(ctx, ref.id);
    const [, owner, repo, number] = /** @type {RegExpExecArray} */ (
      REF_ID.exec(ref.id)
    );
    return (ref.kind === "issue" ? issue : pull)(
      ctx,
      `${owner}/${repo}`,
      Number(number),
    );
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
      const outcome = fetchRef(ctx, ref).catch(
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
   * `ignored` drops comments and reviews by ignored authors; `ownEvents`, when
   * set, limits the types reported for the user's own pull requests.
   * @param {Ctx} ctx @param {Seen} s @param {number} cutoff @param {string} who
   * @param {(login: string) => boolean} ignored @param {string[] | null} ownEvents
   * @returns {Promise<{event?: PollEvent} | {miss: Outcome}>}
   */
  async function eventFor(ctx, s, cutoff, who, ignored, ownEvents) {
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
      if (by !== undefined && VOICE_EVENTS.includes(type) && ignored(by))
        return;
      if (ownEvents && mine(s.author) && !ownEvents.includes(type)) return;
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
      const last = linkOf(first.headers.get("link"), "last");
      if (last?.startsWith(`${api}/`)) {
        const more = await read(ctx, last, accountFor(s.repo));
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
    if (ref.kind === "repo") {
      return REPO.test(ref.id) && ref.id.split("/").every(usableName);
    }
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
        watch: true,
        poll: true,
        actions: true,
        ref_kinds: [...KINDS],
      },
      timeouts: { poll: POLL_TIMEOUT_MS, "actions.send": SEND_TIMEOUT_MS },
      max_concurrency: 2,
    },

    /**
     * Checks each account's token with one cheap call. An account gh has no
     * sign-in for does not stop the others; it works once the user signs in.
     * @param {any} params @param {Ctx} ctx
     * @returns {Promise<any>}
     */
    async init(params, ctx) {
      const config = isObject(params?.config) ? params.config : {};
      api = (
        typeof config.api_url === "string" ? config.api_url : DEFAULT_API
      ).replace(/\/+$/, "");
      allowDefaultBranchPush = config.allow_default_branch_push === true;
      cache.clear();
      multi = Array.isArray(config.accounts);
      /** @type {any[]} */
      const listed = multi
        ? config.accounts
        : [
            typeof config.token === "string"
              ? { me: config.me, token: config.token }
              : { me: config.me, token_secret: "github_token" },
          ];
      accounts = listed.map((a) => {
        const gh = a?.token === "gh";
        let secret = "";
        if (typeof a?.token === "string" && !gh) {
          secret = `github_token_${a.token}`;
        } else if (TOKEN_SECRETS.includes(a?.token_secret)) {
          secret = a.token_secret;
        }
        const token = secret ? params?.secrets?.[secret] : "";
        return {
          me: typeof a?.me === "string" ? a.me : "",
          gh: gh ? createGhSignIn({ me: a.me, host: ghHost(api), now }) : null,
          token: typeof token === "string" ? token : "",
          secret,
          covers: Array.isArray(a?.owners)
            ? repoMatcher(a.owners)
            : NONE.covers,
        };
      });
      const unset = accounts.find((a) => !a.gh && a.token.length === 0);
      if (unset || accounts.length === 0) {
        const name = unset?.secret || "github_token";
        accounts = [];
        return {
          ok: false,
          code: "unauthorized",
          reason: `the secret ${name} is not set`,
        };
      }
      // Together, so that slow keyrings do not add up past the init timeout.
      await Promise.all(accounts.map((a) => signIn(ctx, a)));
      /** @type {string[]} */
      const problems = [];
      for (const [i, a] of accounts.entries()) {
        let res;
        try {
          res = await request(ctx, "/user", "GET", undefined, a);
        } catch {
          // Unreachable at start-up: stay ready (integration.md 1).
          continue;
        }
        if (a.gh && res.problem) {
          ctx.log?.warn?.("a GitHub account cannot sign in", {
            ...labelOf(a),
            reason: res.problem,
          });
          problems.push(`${a.me}: ${res.problem}`);
          continue;
        }
        if (res.status === 401) {
          return {
            ok: false,
            code: "unauthorized",
            reason: `GitHub rejected the token in ${a.secret}`,
          };
        }
        if (!multi || !res.ok) continue;
        const login = loginOf(await res.json());
        if (login && login.toLowerCase() !== a.me.toLowerCase()) {
          return invalid(
            `the token ${a.gh ? "from gh" : `in ${a.secret}`} is for ${login}, not ${a.me}`,
            `/config/accounts/${i}/me`,
          );
        }
      }
      return { ok: true, ...(problems.length > 0 ? { problems } : {}) };
    },

    /**
     * integration.md 3 and 5. The set searches are not limited by time, so
     * `sets` is always complete (PL5); events come only after the first poll
     * (PL2, SD22) and only for items updated since the cursor minus 2 minutes.
     * @param {any} params @param {Ctx} ctx @returns {Promise<Record<string, any>>}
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
      /** The login searched and left out of events for `account`. @param {Account} account */
      const whoOf = (account) =>
        !multi && typeof config.me === "string" && config.me.length > 0
          ? config.me
          : account.me;
      const repos = Array.isArray(config.repos)
        ? config.repos.filter((r) => typeof r === "string" && REPO.test(r))
        : null;
      // Each account searches the `repos` entries it covers; with `repos`
      // set, an account covering none is not searched.
      // `issue_repos` are searched whatever `repos` says.
      const followed = Array.isArray(config.issue_repos)
        ? config.issue_repos.filter(
            (r) => typeof r === "string" && REPO.test(r),
          )
        : [];
      const scopeOf = (/** @type {string[]} */ list) =>
        list.map((r) => ` repo:${r}`).join("");
      /** @type {{account: Account, scope: string | null, issues: string}[]} */
      const searched = [];
      for (const account of accounts) {
        const mine = (/** @type {string} */ r) => accountFor(r) === account;
        const own = repos?.filter(mine) ?? [];
        const none = repos && repos.length > 0 && own.length === 0;
        const issues = scopeOf(followed.filter(mine));
        if (none && !issues) continue;
        searched.push({ account, scope: none ? null : scopeOf(own), issues });
      }
      const watch = Array.isArray(config.watch)
        ? WATCH.filter((w) => config.watch.includes(w))
        : WATCH;
      const ignored = authorMatcher(config.ignore_authors);
      const ownEvents = Array.isArray(config.own_pr_events)
        ? OWN_PR_EVENTS.filter((e) => config.own_pr_events.includes(e))
        : null;
      const { since, after, start } = readCursor(cursor);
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

      // A search that is off is not run and its set is not reported, so
      // members it put in the inbox earlier keep their membership (PL5).
      /** @type {[string, string | null, (who: string) => string][]} */
      const queries = [];
      if (watch.includes("review_requested")) {
        queries.push([
          "review_requested",
          "review_requested",
          (who) => `is:pr is:open review-requested:${who}`,
        ]);
      }
      if (watch.includes("assigned")) {
        // One search per kind: GitHub rejects a search with neither
        // `is:issue` nor `is:pr` for some tokens (422).
        queries.push(
          [
            "assigned issues",
            "assigned",
            (who) => `is:issue is:open assignee:${who}`,
          ],
          [
            "assigned pull requests",
            "assigned",
            (who) => `is:pr is:open assignee:${who}`,
          ],
        );
      }
      if (cutoff !== null && watch.includes("own_prs")) {
        const from = isoSecond(cutoff);
        queries.push([
          "your pull requests",
          null,
          (who) => `is:pr author:${who} updated:>=${from}`,
        ]);
      }
      let serverNow = Number.NaN;
      /** @type {Map<string, Seen>} */
      const all = new Map();
      /** @type {Map<string, Set<string>>} */
      const members = new Map();
      /** @type {Set<string>} */
      const incomplete = new Set();
      // Accounts whose searches failed: their sets, tracked refs and events
      // are left out, and the other accounts' results still count.
      /** @type {Set<Account>} */
      const failed = new Set();
      /** @type {Record<string, any> | null} */
      let firstFailure = null;
      /** What the user should put right. @type {string[]} */
      const problems = [];
      const reported = () => (problems.length > 0 ? { problems } : {});
      for (const { account, scope, issues } of searched) {
        const who = whoOf(account);
        /** @type {[string, string | null, string][]} */
        const runs = [];
        if (scope !== null) {
          for (const [label, set, query] of queries) {
            runs.push([label, set, query(who) + scope]);
          }
        }
        if (issues) {
          runs.push([
            "issues of issue_repos",
            "repo_issues",
            `is:issue is:open${issues}`,
          ]);
        }
        /** @type {Map<string, Seen>} */
        const seen = new Map();
        /** @type {[string, Set<string>, boolean][]} */
        const found = [];
        /** @type {Record<string, any> | null} */
        let failure = null;
        /** Searches GitHub rejected (422). @type {Record<string, any>[]} */
        const rejected = [];
        for (const [label, set, query] of runs) {
          const r = await search(ctx, query, account);
          if ("miss" in r) {
            if (r.status !== 422) {
              failure = pollFailure(r.miss);
              break;
            }
            // A rejection is about this search alone: the others still
            // count, and its set keeps its last membership.
            const reason = `GitHub rejected the search for ${label} (422); check me, repos and issue_repos in the config`;
            rejected.push({
              ok: false,
              code: "invalid",
              reason,
              field: "/config",
            });
            if (set) incomplete.add(set);
            problems.push(`${account.me}: ${reason}`);
            ctx.log?.warn?.("a GitHub search was rejected", {
              ...labelOf(account),
              reason,
            });
            continue;
          }
          // GitHub's clock positions the cursor, so local clock skew cannot
          // open a gap between polls.
          if (Number.isNaN(serverNow)) serverNow = r.date;
          /** @type {Set<string>} */
          const keys = new Set();
          for (const raw of r.raws) {
            const s = toSeen(raw);
            if (!s) continue;
            // Tracked refs always report, whoever wrote them.
            if (ignored(s.author) && !tracked.has(s.item.key)) continue;
            keys.add(s.item.key);
            if (!seen.has(s.item.key)) seen.set(s.item.key, s);
          }
          if (set) found.push([set, keys, r.complete]);
        }
        if (rejected.length > 0 && rejected.length === runs.length) {
          failure ??= rejected[0];
        }
        if (failure) {
          failed.add(account);
          firstFailure ??= failure;
          if (failure.code === "unauthorized") {
            problems.push(`${account.me}: ${failure.reason}`);
          }
          ctx.log?.warn?.("a GitHub account's searches failed", {
            ...labelOf(account),
            reason: failure.reason,
          });
          continue;
        }
        // Items found by two accounts merge by key.
        for (const [k, s] of seen) if (!all.has(k)) all.set(k, s);
        for (const [set, keys, complete] of found) {
          const m = members.get(set) ?? new Set();
          for (const k of keys) m.add(k);
          members.set(set, m);
          if (!complete) incomplete.add(set);
        }
      }
      if (firstFailure && failed.size === searched.length) return firstFailure;
      // An incomplete set, or any set while an account failed, is left out,
      // so it keeps its last membership (PL5) and nothing leaves the inbox
      // wrongly.
      /** @type {Record<string, string[]>} */
      const sets = {};
      if (failed.size === 0) {
        for (const [set, keys] of members) {
          if (!incomplete.has(set)) sets[set] = [...keys];
        }
      }
      /** @param {string} repo */
      const usable = (repo) => !failed.has(accountFor(repo));
      const at = start ?? (Number.isNaN(serverNow) ? now() : serverNow);

      if (cutoff !== null) {
        const missing = [...tracked.keys()].filter(
          (k) => !all.has(k) && usable(k.split("#")[0]),
        );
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
      }

      // Items hold the set members on a first poll (PL2) and new or changed
      // things later (PL3), in pages of MAX_ITEMS ordered by key (PL6).
      // Unchanged members fill any room left on a later poll's last page.
      const changed = [...all.values()].filter(
        (s) => cutoff === null || s.updatedMs >= cutoff,
      );
      const order = changed
        .map((s) => s.item.key)
        .filter((k) => after === null || k > after)
        .sort();
      const page = new Set(order.slice(0, MAX_ITEMS));
      const more = order.length > MAX_ITEMS;
      if (cutoff !== null && !more) {
        for (const s of all.values()) {
          if (page.size >= MAX_ITEMS) break;
          if (s.updatedMs < cutoff) page.add(s.item.key);
        }
      }

      /** @type {Map<string, PollEvent>} */
      const events = new Map();
      if (cutoff !== null) {
        const due = changed.filter(
          (s) => page.has(s.item.key) && usable(s.repo),
        );
        const found = await mapBounded(
          due,
          LOOKUP_CONCURRENCY,
          (s) =>
            eventFor(
              ctx,
              s,
              cutoff,
              whoOf(accountFor(s.repo)),
              ignored,
              ownEvents,
            ),
          (r) => "miss" in r,
        );
        for (const [i, r] of found.entries()) {
          if (!r) continue;
          if ("miss" in r) return pollFailure(r.miss);
          if (r.event) events.set(due[i].item.key, r.event);
        }
      }

      const items = [...all.values()]
        .filter((s) => page.has(s.item.key))
        .map((s) => {
          /** @type {PollItem} */
          const item = { ...s.item };
          const refs = tracked.get(item.key);
          if (refs) item.refs = refs;
          const event = events.get(item.key);
          if (event) item.event = event;
          return item;
        });
      if (!more) {
        return {
          ok: true,
          items,
          cursor: JSON.stringify({ since: isoSecond(at) }),
          sets,
          ...reported(),
        };
      }
      // A first poll's continuation has no `since`, so it stays a first poll.
      /** @type {Record<string, string>} */
      const next = {};
      if (since !== null) next.since = isoSecond(since);
      next.after = order[MAX_ITEMS - 1];
      next.start = isoSecond(at);
      return {
        ok: true,
        items,
        cursor: JSON.stringify(next),
        sets,
        more,
        ...reported(),
      };
    },

    actions: createActions({
      request,
      failure,
      fromOutcome: pollFailure,
      settings: (repo) => {
        const { me, token, gh } = accountFor(repo);
        return { me, token, ghHost: gh?.host ?? null, allowDefaultBranchPush };
      },
      signIn: (ctx, repo, refusedToken) =>
        signIn(ctx, accountFor(repo), refusedToken),
      ssoProblem: (repo) => ssoProblem(accountFor(repo), repo.split("/")[0]),
    }),

    refs: {
      /** Offline: parsing makes no request. @param {any} params @param {Ctx} [_ctx] @returns {Promise<any>} */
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

      /** @param {any} params @param {Ctx} ctx @returns {Promise<any>} */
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
            "each ref must be a github pr or issue with id <owner>/<repo>#<number>, or a repo with id <owner>/<repo>",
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

      /**
       * The open and closed issues under an issue (its sub-issues, and theirs)
       * or of a repository, or what a GitHub search finds.
       * @param {any} params @param {Ctx} ctx @returns {Promise<any>}
       */
      async watch(params, ctx) {
        const watch = params?.watch;
        const max = params?.max ?? DEFAULT_WATCH_MAX;
        if (!Number.isInteger(max) || max < 1 || max > MAX_WATCH_MAX) {
          return invalid(
            `max must be an integer from 1 to ${MAX_WATCH_MAX}`,
            "/max",
          );
        }
        const root = isObject(watch) ? watch.children_of : undefined;
        const query = isObject(watch) ? watch.query : undefined;
        if ((root === undefined) === (query === undefined)) {
          return invalid(
            "watch must hold exactly one of children_of and query",
            "/watch",
          );
        }
        if (root !== undefined && (!validRef(root) || root.kind === "pr")) {
          return invalid(
            "children_of must be a github issue with id <owner>/<repo>#<number>, or a repo with id <owner>/<repo>",
            "/watch/children_of",
          );
        }
        if (
          query !== undefined &&
          (typeof query !== "string" ||
            query.trim() === "" ||
            query.length > MAX_QUERY)
        ) {
          return invalid(
            `query must be text of 1 to ${MAX_QUERY} characters`,
            "/watch/query",
          );
        }
        /** @type {any[]} */
        const items = [];
        const seen = new Set(root?.kind === "issue" ? [root.id] : []);
        let truncated = false;
        /** Adds the issues not listed yet; returns their ids. @param {any[]} raws */
        const add = (raws) => {
          /** @type {string[]} */
          const added = [];
          for (const raw of raws) {
            const item = watched(raw);
            if (!item || seen.has(item.ref.id)) continue;
            if (items.length >= max) {
              truncated = true;
              break;
            }
            seen.add(item.ref.id);
            items.push(item);
            added.push(item.ref.id);
          }
          return added;
        };
        const done = (/** @type {boolean} */ complete) => ({
          ok: true,
          items,
          complete: complete && !truncated,
        });

        if (root?.kind !== "issue") {
          const q = root
            ? `is:issue is:open repo:${root.id}`
            : issueQuery(query);
          // The account of the first repository or owner the query names.
          const named = /(?:repo|org|user):(\S+)/i.exec(q)?.[1] ?? "";
          const r = await search(ctx, q, accountFor(named));
          if ("miss" in r) {
            return r.status === 422
              ? invalid(
                  "GitHub rejected the search (422)",
                  root ? "/watch/children_of" : "/watch/query",
                )
              : pollFailure(r.miss);
          }
          add(r.raws);
          return done(r.complete);
        }
        let complete = true;
        let level = [root.id];
        for (let depth = 0; level.length > 0 && !truncated; depth++) {
          if (depth === WATCH_LEVELS) {
            complete = false;
            break;
          }
          const reads = await mapBounded(
            level,
            LOOKUP_CONCURRENCY,
            (id) => subIssues(ctx, id),
            (r) => "miss" in r,
          );
          const failed = reads.find((r) => r && "miss" in r);
          if (failed && "miss" in failed) return pollFailure(failed.miss);
          level = reads.flatMap((r) => {
            if (!r || "miss" in r) return [];
            if (!r.complete) complete = false;
            return add(r.raws);
          });
        }
        return done(complete);
      },
    },
  };
}

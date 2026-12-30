// integration-github actions (plugin/integration.md 4, 5 and 5.1): the
// action list, validate, preview and send for pr.create, comment, review,
// push, pr.merge and ci.rerun. Those on issues are in issues.js.

import path from "node:path";
import { fail, invalid, schemaError } from "plexus-plugin-sdk";
import { createIssueActions, issueActionList } from "./issues.js";

const WEB = "https://github.com";
const NAME = "[A-Za-z0-9_.-]+";
const SHA = "^(?:[0-9a-f]{40}|[0-9a-f]{64})$";
const MAX_LOG = 50;
const REPO = { type: "string", pattern: `^${NAME}/${NAME}$` };
const NUMBER = { type: "integer", minimum: 1 };
const BRANCH = { type: "string", pattern: "^(?![-+])[^\\s:]+$" };
const REVIEW_EVENTS = ["COMMENT", "APPROVE", "REQUEST_CHANGES"];
const MERGE_METHODS = ["squash", "merge", "rebase"];
const MERGE_VERB = /** @type {Record<string, string>} */ ({
  squash: "Squash-merge",
  merge: "Merge",
  rebase: "Rebase-merge",
});
/** Check run conclusions that let a merge through. */
const PASSED = ["success", "neutral", "skipped"];
const MAX_PAGES = 10;
const MAX_NAMED = 10;
/** Why a pull request whose mergeable_state is not clean cannot merge. */
const MERGE_STATE = /** @type {Record<string, string>} */ ({
  dirty: "has conflicts with its base",
  behind: "is behind its base; merge the base into the branch and push",
  blocked: "is blocked by branch protection (a required review or check)",
  unstable: "has checks that have not passed",
  draft: "is a draft",
});
const REVIEW_VERB = /** @type {Record<string, string>} */ ({
  COMMENT: "Review comment on",
  APPROVE: "Approve",
  REQUEST_CHANGES: "Request changes on",
});

/** @param {string[]} required @param {Record<string, any>} properties */
const objectSchema = (required, properties) => ({
  type: "object",
  required,
  additionalProperties: false,
  properties,
});

/** The `actions.list` result (integration.md 5). */
const ACTIONS = Object.freeze([
  {
    name: "pr.create",
    summary: "Open a pull request; the first line of the content is # <title>",
    target_schema: objectSchema(["repo", "head", "base"], {
      repo: REPO,
      head: BRANCH,
      base: BRANCH,
    }),
    content_schema: { type: "string", maxLength: 65536, pattern: "^# \\S" },
  },
  {
    name: "comment",
    summary: "Comment on an issue or pull request",
    target_schema: objectSchema(["repo", "number"], {
      repo: REPO,
      number: NUMBER,
    }),
  },
  {
    name: "review",
    summary: "Review a pull request",
    target_schema: objectSchema(["repo", "number", "event"], {
      repo: REPO,
      number: NUMBER,
      event: { type: "string", enum: REVIEW_EVENTS },
      head_sha: { type: "string", pattern: SHA },
    }),
  },
  {
    name: "push",
    summary: "Push a worktree's branch to GitHub, never forced",
    target_schema: objectSchema(["repo", "branch", "worktree"], {
      repo: REPO,
      branch: BRANCH,
      worktree: { type: "string", minLength: 1 },
      head: { type: "string", pattern: SHA },
    }),
    content_schema: { type: "string", maxLength: 0 },
  },
  {
    name: "pr.merge",
    summary:
      "Merge an open pull request whose head is unchanged and whose checks have passed",
    target_schema: objectSchema(["repo", "number", "base", "head_sha"], {
      repo: REPO,
      number: NUMBER,
      base: BRANCH,
      head_sha: { type: "string", pattern: SHA },
      head: BRANCH,
      method: { type: "string", enum: MERGE_METHODS },
      delete_branch: { type: "boolean" },
    }),
    content_schema: { type: "string", maxLength: 0 },
  },
  {
    name: "ci.rerun",
    summary:
      "Rerun the failed jobs of a finished, unsuccessful workflow run on a branch; the content is a one-line reason",
    target_schema: objectSchema(["repo", "run_id", "branch"], {
      repo: REPO,
      run_id: NUMBER,
      branch: BRANCH,
    }),
    content_schema: {
      type: "string",
      minLength: 1,
      maxLength: 200,
      pattern: "^[^\\r\\n]+$",
    },
  },
  ...issueActionList(REPO, NUMBER),
]);
const DEFAULT_CONTENT = { type: "string", maxLength: 65536 };

/**
 * @typedef {{status: number, ok: boolean, headers: Headers, json(): Promise<any>, problem?: string}} HttpResponse
 * @typedef {import("./plugin.js").Ctx} Ctx
 * @typedef {{found: any} | {code: string} | {retryAfter: number}} Outcome
 * @typedef {{name: string, target: Record<string, any>, content: any}} Checked
 */

/** What git says when GitHub refuses the credentials of a push. */
const PUSH_REFUSED =
  /authentication failed|could not read username|permission|\b40[13]\b/i;

/**
 * Builds the actions group.
 * @param {{
 *   request: (ctx: Ctx, path: string, method?: string, body?: unknown) => Promise<HttpResponse>,
 *   failure: (res: HttpResponse) => Outcome,
 *   fromOutcome: (o: Outcome) => Record<string, any>,
 *   settings: (repo: string) => {me: string, token: string, ghHost: string | null, allowDefaultBranchPush: boolean},
 *   signIn: (ctx: Ctx, repo: string, refused?: string) => Promise<import("./gh-sign-in.ts").SignIn>,
 *   ssoProblem: (repo: string) => string,
 * }} deps
 */
export function createActions({
  request,
  failure,
  fromOutcome,
  settings,
  signIn,
  ssoProblem,
}) {
  /**
   * GitHub answers 404 both for a missing item and for a repository the
   * token cannot see, so the message names both causes.
   * @param {string} repo @param {number} number
   */
  const notFound = (repo, number) =>
    `${repo}#${number} was not found, or the token cannot see ${repo}`;

  /**
   * GET a path: the body, or the failure result; `missing` is used for 404.
   * @param {Ctx} ctx @param {string} p @param {() => any} [missing]
   */
  async function get(ctx, p, missing) {
    let res;
    try {
      res = await request(ctx, p);
    } catch {
      return { failed: fail("unavailable", "GitHub could not be reached") };
    }
    if (res.ok) return { body: await res.json() };
    if (res.status === 404 && missing) return { failed: missing() };
    return { failed: fromOutcome(failure(res)) };
  }

  /**
   * Runs git in the worktree.
   * @param {Ctx} ctx @param {string} worktree @param {string[]} args
   */
  async function git(ctx, worktree, args, env = {}) {
    try {
      return await ctx.exec(["git", "-C", worktree, ...args], { env });
    } catch {
      return { exit: -1, stdout: "", stderr: "" };
    }
  }

  /**
   * The draft checked against its action's schemas.
   * @param {any} params @returns {Checked | {failed: Record<string, any>}}
   */
  function checked(params) {
    const def = ACTIONS.find((a) => a.name === params?.action);
    if (!def) {
      return { failed: invalid("action is not a GitHub action", "/action") };
    }
    const e =
      schemaError(def.target_schema, params.target, "/target") ??
      schemaError(
        def.content_schema ?? DEFAULT_CONTENT,
        params.content,
        "/content",
      );
    if (e) return { failed: invalid(e.reason, e.field) };
    if (def.name === "push" && !path.isAbsolute(params.target.worktree)) {
      return {
        failed: invalid(
          "worktree must be an absolute path",
          "/target/worktree",
        ),
      };
    }
    return { name: def.name, target: params.target, content: params.content };
  }

  /** @param {string} content */
  function titled(content) {
    const nl = content.indexOf("\n");
    const first = nl < 0 ? content : content.slice(0, nl);
    const rest = nl < 0 ? "" : content.slice(nl + 1);
    return {
      title: first.replace(/^# /, "").trim(),
      body: rest.replace(/^(\r?\n)+/, ""),
    };
  }

  /** @param {Record<string, any>} t */
  const openPulls = (t, base = false) =>
    `/repos/${t.repo}/pulls?state=open&head=${encodeURIComponent(
      `${t.repo.split("/")[0]}:${t.head}`,
    )}${base ? `&base=${encodeURIComponent(t.base)}` : ""}`;

  /** @param {string} repo @param {string} branch */
  const branchPath = (repo, branch) =>
    `/repos/${repo}/branches/${encodeURIComponent(branch)}`;

  /** @param {string} repo @param {string} branch */
  const treeUrl = (repo, branch) => `${WEB}/${repo}/tree/${branch}`;

  /** @param {string} repo @param {number} number */
  const refId = (repo, number) => `${repo.toLowerCase()}#${number}`;

  /**
   * The remote sha of `branch`, or null when the remote has no such branch.
   * @param {Ctx} ctx @param {string} repo @param {string} branch
   */
  async function remoteSha(ctx, repo, branch) {
    const r = await get(ctx, branchPath(repo, branch), () => null);
    if ("failed" in r) return r.failed === null ? { sha: null } : r;
    return { sha: String(r.body?.commit?.sha ?? "") };
  }

  /** @param {Record<string, any>} t */
  const pullPath = (t) => `/repos/${t.repo}/pulls/${t.number}`;

  /** @param {Record<string, any>} t */
  const runPath = (t) => `/repos/${t.repo}/actions/runs/${t.run_id}`;

  /** @param {Record<string, any>} t */
  const runUrl = (t) => `${WEB}/${t.repo}/actions/runs/${t.run_id}`;

  /**
   * Every entry of `key` across the pages of a list that reports
   * `total_count`, or the failure.
   * @param {Ctx} ctx @param {string} p ends in `?per_page=100` @param {string} key
   */
  async function allPages(ctx, p, key) {
    /** @type {any[]} */
    const items = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const r = await get(ctx, page === 1 ? p : `${p}&page=${page}`);
      if ("failed" in r) return r;
      const list = Array.isArray(r.body?.[key]) ? r.body[key] : [];
      items.push(...list);
      if (list.length === 0 || items.length >= Number(r.body?.total_count ?? 0))
        return { items };
    }
    return {
      failed: fail(
        "invalid",
        `the commit has more than ${items.length} ${key}`,
      ),
    };
  }

  /**
   * Null when every check run and commit status of `sha` has passed, else the
   * refusal naming those that have not.
   * @param {Ctx} ctx @param {string} repo @param {string} sha @param {string} label
   */
  async function checksPassed(ctx, repo, sha, label) {
    const commit = `/repos/${repo}/commits/${encodeURIComponent(sha)}`;
    const runs = await allPages(
      ctx,
      `${commit}/check-runs?per_page=100`,
      "check_runs",
    );
    if ("failed" in runs) return runs.failed;
    const statuses = await allPages(
      ctx,
      `${commit}/status?per_page=100`,
      "statuses",
    );
    if ("failed" in statuses) return statuses.failed;
    /** @type {string[]} */
    const pending = [];
    /** @type {string[]} */
    const failing = [];
    for (const c of runs.items) {
      const name = String(c?.name ?? "a check");
      if (c?.status !== "completed")
        pending.push(`${name} (${c?.status ?? "queued"})`);
      else if (!PASSED.includes(c?.conclusion))
        failing.push(`${name} (${c?.conclusion ?? "no conclusion"})`);
    }
    for (const s of statuses.items) {
      const name = String(s?.context ?? "a status");
      if (s?.state === "pending") pending.push(`${name} (pending)`);
      else if (s?.state !== "success")
        failing.push(`${name} (${s?.state ?? "no state"})`);
    }
    const named = [...failing, ...pending];
    if (named.length === 0) return null;
    const shown = named.slice(0, MAX_NAMED).join(", ");
    const more =
      named.length > MAX_NAMED ? ` and ${named.length - MAX_NAMED} more` : "";
    const why = failing.length > 0 ? "have not passed" : "are still running";
    return fail("conflict", `${label} checks ${why}: ${shown}${more}`);
  }

  /**
   * The workflow run of `t`, or the failure.
   * @param {Ctx} ctx @param {Record<string, any>} t
   */
  const getRun = (ctx, t) =>
    get(ctx, runPath(t), () =>
      invalid(
        `run ${t.run_id} was not found, or the token cannot see ${t.repo}`,
        "/target/run_id",
      ),
    );

  const issues = createIssueActions({ get, write, notFound });

  /** @type {Record<string, (ctx: Ctx, t: Record<string, any>, content: any) => Promise<Record<string, any>>>} */
  const validators = {
    ...issues.validators,

    async comment(ctx, t) {
      const gone = () => invalid(notFound(t.repo, t.number), "/target/number");
      const r = await get(ctx, `/repos/${t.repo}/issues/${t.number}`, gone);
      if ("failed" in r) return r.failed;
      if (r.body?.locked === true) {
        return invalid(`${t.repo}#${t.number} is locked`, "/target/number");
      }
      return { ok: true, target: t };
    },

    async review(ctx, t) {
      const gone = () => invalid(notFound(t.repo, t.number), "/target/number");
      const r = await get(ctx, `/repos/${t.repo}/pulls/${t.number}`, gone);
      if ("failed" in r) return r.failed;
      if (r.body?.state !== "open") {
        return fail("conflict", `${t.repo}#${t.number} is not open`);
      }
      const sha = String(r.body?.head?.sha ?? "");
      if (t.head_sha !== undefined && t.head_sha !== sha) {
        return fail(
          "conflict",
          `${t.repo}#${t.number} has new commits since the draft`,
        );
      }
      return { ok: true, target: { ...t, head_sha: sha } };
    },

    async "pr.create"(ctx, t) {
      if (t.head === t.base) {
        return invalid("head and base are the same branch", "/target/head");
      }
      const gone = () =>
        invalid(`${t.repo} has no branch ${t.head}`, "/target/head");
      const b = await get(ctx, branchPath(t.repo, t.head), gone);
      if ("failed" in b) return b.failed;
      const open = await get(ctx, openPulls(t));
      if ("failed" in open) return open.failed;
      if (Array.isArray(open.body) && open.body.length > 0) {
        return fail("conflict", `${t.head} already has an open pull request`);
      }
      return { ok: true, target: t };
    },

    async push(ctx, t) {
      const wt = t.worktree;
      const branch = await git(ctx, wt, ["rev-parse", "--abbrev-ref", "HEAD"]);
      if (branch.exit !== 0) {
        return invalid(`${wt} is not a git worktree`, "/target/worktree");
      }
      if (branch.stdout.trim() !== t.branch) {
        return invalid(`the worktree is not on ${t.branch}`, "/target/branch");
      }
      const head = await git(ctx, wt, ["rev-parse", "HEAD"]);
      const sha = head.stdout.trim();
      if (head.exit !== 0 || !new RegExp(SHA).test(sha)) {
        return invalid(`${wt} has no commit`, "/target/worktree");
      }
      if (t.head !== undefined && t.head !== sha) {
        return fail("conflict", "the worktree's HEAD moved since the draft");
      }
      const remotes = await git(ctx, wt, ["remote", "-v"]);
      const repo = t.repo.toLowerCase();
      const named = remotes.stdout.split(/\r?\n/).some((line) => {
        const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?\s/i.exec(
          `${line.split("\t")[1] ?? ""} `,
        );
        return m !== null && `${m[1]}/${m[2]}`.toLowerCase() === repo;
      });
      if (!named) {
        return invalid(
          `the worktree has no remote for ${t.repo}`,
          "/target/repo",
        );
      }
      if (!settings(t.repo).allowDefaultBranchPush) {
        const r = await get(ctx, `/repos/${t.repo}`);
        if ("failed" in r) return r.failed;
        if (r.body?.default_branch === t.branch) {
          return invalid(`${t.branch} is the default branch`, "/target/branch");
        }
      }
      const remote = await remoteSha(ctx, t.repo, t.branch);
      if ("failed" in remote) return remote.failed;
      if (remote.sha !== null) {
        const ff = await git(ctx, wt, [
          "merge-base",
          "--is-ancestor",
          remote.sha,
          sha,
        ]);
        if (ff.exit !== 0) {
          return fail(
            "conflict",
            `the push is not a fast-forward of ${t.branch}`,
          );
        }
      }
      return { ok: true, target: { ...t, head: sha } };
    },

    async "pr.merge"(ctx, t) {
      const label = `${t.repo}#${t.number}`;
      const gone = () => invalid(notFound(t.repo, t.number), "/target/number");
      const r = await get(ctx, pullPath(t), gone);
      if ("failed" in r) return r.failed;
      const pr = r.body;
      if (pr?.merged === true) return fail("conflict", `${label} is merged`);
      if (pr?.state !== "open") return fail("conflict", `${label} is not open`);
      if (pr?.draft === true) return fail("conflict", `${label} is a draft`);
      const base = String(pr?.base?.ref ?? "");
      if (base !== t.base) {
        return invalid(
          `${label} merges into ${base}, not ${t.base}`,
          "/target/base",
        );
      }
      if (String(pr?.head?.sha ?? "") !== t.head_sha) {
        return fail("conflict", `${label} has new commits since the draft`);
      }
      // `head` is the branch of a pull request from this repository, so an
      // `auto_when` rule with `pushed_by_job` can match it; an agent's value
      // must equal the pull request's own.
      const headRef = String(pr?.head?.ref ?? "");
      const own = sameRepo(t, pr);
      if (t.head !== undefined && (!own || t.head !== headRef)) {
        return invalid(
          own
            ? `${label} has head ${headRef}, not ${t.head}`
            : `${label} is from another repository, so it has no head here`,
          "/target/head",
        );
      }
      const state = pr?.mergeable_state;
      if (pr?.mergeable == null || state == null || state === "unknown") {
        return fail(
          "unavailable",
          `GitHub has not yet worked out whether ${label} can be merged; try again in a minute`,
        );
      }
      const checks = await checksPassed(ctx, t.repo, t.head_sha, label);
      if (checks) return checks;
      if (state !== "clean") {
        return fail(
          "conflict",
          `${label} ${MERGE_STATE[state] ?? `has merge state ${state}, not clean`}`,
        );
      }
      if (pr?.mergeable !== true) {
        return fail("conflict", `${label} cannot be merged`);
      }
      return {
        ok: true,
        target: {
          ...t,
          ...(own ? { head: headRef } : {}),
          method: t.method ?? "squash",
          delete_branch: t.delete_branch ?? false,
        },
      };
    },

    async "ci.rerun"(ctx, t) {
      const r = await getRun(ctx, t);
      if ("failed" in r) return r.failed;
      const run = r.body;
      const label = `${t.repo} run ${t.run_id}`;
      const head = String(run?.head_branch ?? "");
      if (head !== t.branch) {
        return invalid(
          `${label} is on ${head}, not ${t.branch}`,
          "/target/branch",
        );
      }
      if (run?.status !== "completed") {
        return fail("conflict", `${label} has not finished (${run?.status})`);
      }
      if (run?.conclusion === "success") {
        return fail(
          "conflict",
          `${label} succeeded; there is nothing to rerun`,
        );
      }
      return { ok: true, target: t };
    },
  };

  /** @type {Record<string, (ctx: Ctx, t: Record<string, any>, content: any) => Promise<Record<string, any>>>} */
  const previews = {
    ...issues.previews,

    async comment(_ctx, t) {
      return {
        title: `Comment on ${t.repo}#${t.number}`,
        target_label: `${t.repo}#${t.number}`,
        url: `${WEB}/${t.repo}/issues/${t.number}`,
      };
    },
    async review(_ctx, t) {
      return {
        title: `${REVIEW_VERB[t.event]} ${t.repo}#${t.number}`,
        target_label: `${t.repo}#${t.number}`,
        url: `${WEB}/${t.repo}/pull/${t.number}`,
      };
    },
    async "pr.create"(_ctx, t, content) {
      return {
        title: `Open pull request: ${titled(content).title}`.slice(0, 200),
        target_label: `${t.repo}: ${t.head} → ${t.base}`,
        url: `${WEB}/${t.repo}/compare/${t.base}...${t.head}`,
      };
    },
    async push(ctx, t) {
      if (t.head === undefined)
        return invalid("head is required", "/target/head");
      let remote = await remoteSha(ctx, t.repo, t.branch);
      if ("failed" in remote) return remote;
      if (remote.sha === null) {
        const r = await get(ctx, `/repos/${t.repo}`);
        if ("failed" in r) return r;
        remote = await remoteSha(
          ctx,
          t.repo,
          String(r.body?.default_branch ?? ""),
        );
        if ("failed" in remote) return remote;
      }
      const range = `${remote.sha}..${t.head}`;
      const wt = t.worktree;
      const count = await git(ctx, wt, ["rev-list", "--count", range]);
      const log = await git(ctx, wt, [
        "log",
        "--oneline",
        "-n",
        String(MAX_LOG),
        range,
      ]);
      const diff = await git(ctx, wt, [
        "diff",
        "--name-only",
        String(remote.sha),
        t.head,
      ]);
      if (count.exit !== 0 || log.exit !== 0 || diff.exit !== 0) {
        return {
          failed: fail("internal", "git could not list the commits to push"),
        };
      }
      const lines = log.stdout
        .split(/\r?\n/)
        .filter(Boolean)
        .map((l) => l.slice(0, 400));
      const files = diff.stdout.split(/\r?\n/).filter(Boolean).length;
      return {
        title:
          `Push ${Number(count.stdout.trim())} commits to ${t.branch}`.slice(
            0,
            200,
          ),
        target_label: `${t.repo}: ${t.branch}`,
        url: treeUrl(t.repo, t.branch),
        lines: [...lines, `${files} files changed`],
      };
    },
    async "pr.merge"(ctx, t) {
      const r = await get(ctx, pullPath(t));
      if ("failed" in r) return r;
      const pr = r.body;
      const head = String(pr?.head?.ref ?? "");
      const method = t.method ?? "squash";
      const lines = [
        String(pr?.title ?? "").slice(0, 400),
        `${Number(pr?.commits ?? 0)} commits, ${Number(pr?.changed_files ?? 0)} files changed`,
        `Head ${t.head_sha}`,
      ];
      /** @type {string[]} */
      const warnings = [];
      if (t.delete_branch === true) {
        if (sameRepo(t, pr)) lines.push(`Deletes ${head} after the merge`);
        else warnings.push(`${head} is in another repository and is kept`);
      }
      return {
        title:
          `${MERGE_VERB[method]} ${t.repo}#${t.number}: ${String(pr?.title ?? "")}`.slice(
            0,
            200,
          ),
        target_label: `${t.repo}#${t.number}: ${head} → ${t.base}`,
        url: `${WEB}/${t.repo}/pull/${t.number}`,
        lines,
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    },
    async "ci.rerun"(ctx, t, content) {
      const r = await getRun(ctx, t);
      if ("failed" in r) return r;
      const run = r.body;
      return {
        title:
          `Rerun failed jobs of ${t.repo} run ${t.run_id} on ${t.branch}`.slice(
            0,
            200,
          ),
        target_label: `${t.repo}: ${t.branch}`,
        url: runUrl(t),
        lines: [
          String(content),
          `${String(run?.name ?? "workflow")}: ${String(run?.conclusion ?? "")}`,
          `Head ${String(run?.head_sha ?? "")}`,
        ],
      };
    },
  };

  /** @param {Record<string, any>} t @param {any} pr */
  function sameRepo(t, pr) {
    const name = String(pr?.head?.repo?.full_name ?? "");
    return name.toLowerCase() === t.repo.toLowerCase();
  }

  /** What to check when the token may not write. @param {string} repo */
  const tokenHint = (repo) => {
    const { me, ghHost } = settings(repo);
    const owner = repo.split("/")[0];
    return ghHost
      ? `check that ${me} may write to repositories of ${owner}`
      : `check the token's permissions, and that its resource owner is ${owner}`;
  };

  /**
   * Why GitHub refused a write: its own message, without credentials and cut
   * short, and what to check when the token is the likely cause.
   * @param {HttpResponse} res @param {string} repo
   */
  async function refusal(res, repo) {
    if (res.problem) return res.problem;
    const body = await res.json().catch(() => null);
    const said = (typeof body?.message === "string" ? body.message : "")
      .replaceAll(settings(repo).token, "[redacted]")
      .replace(/\/\/[^\s/@]+@/g, "//")
      .replace(/[\s\p{Cc}]+/gu, " ")
      .trim()
      .slice(0, 300);
    const reason = `GitHub answered ${res.status}${said && `: ${said}`}`;
    return res.status === 403 && (said === "" || /not accessible/i.test(said))
      ? `${reason} (${tokenHint(repo)})`
      : reason;
  }

  /**
   * POSTs a JSON body; the parsed response or the send failure.
   * @param {Ctx} ctx @param {string} p @param {unknown} body
   */
  const post = (ctx, p, body) => write(ctx, "POST", p, body);

  /**
   * Sends a write request; the parsed response (null for 204) or the send
   * failure.
   * @param {Ctx} ctx @param {string} verb @param {string} p @param {unknown} [body]
   */
  async function write(ctx, verb, p, body = undefined) {
    let res;
    try {
      res = await request(ctx, p, verb, body);
    } catch {
      return {
        failed: fail(
          "unavailable",
          "GitHub could not be reached; the outcome is unknown",
        ),
      };
    }
    if (res.ok) {
      return {
        body: res.status === 204 ? null : await res.json().catch(() => null),
      };
    }
    const o = failure(res);
    if ("retryAfter" in o) return { failed: fromOutcome(o) };
    const reason = await refusal(res, p.split("/").slice(2, 4).join("/"));
    if (res.status === 404 || res.status === 422)
      return { failed: fail("invalid", reason) };
    if (res.status === 405 || res.status === 409)
      return { failed: fail("conflict", reason) };
    if ("code" in o && o.code !== "internal" && o.code !== "not_found") {
      return { failed: fail(o.code, reason) };
    }
    return { failed: fail("internal", reason) };
  }

  /** @param {any} body */
  const created = (body, extra = {}) => ({
    ok: true,
    url: String(body?.html_url ?? ""),
    external_id: String(body?.id ?? ""),
    ...extra,
  });

  /** @type {Record<string, (ctx: Ctx, t: Record<string, any>, content: any) => Promise<Record<string, any>>>} */
  const senders = {
    ...issues.senders,

    async comment(ctx, t, content) {
      const r = await post(
        ctx,
        `/repos/${t.repo}/issues/${t.number}/comments`,
        {
          body: content,
        },
      );
      return "failed" in r ? r.failed : created(r.body);
    },

    async review(ctx, t, content) {
      /** @type {Record<string, unknown>} */
      const body = { body: content, event: t.event };
      if (t.head_sha !== undefined) body.commit_id = t.head_sha;
      const r = await post(
        ctx,
        `/repos/${t.repo}/pulls/${t.number}/reviews`,
        body,
      );
      return "failed" in r ? r.failed : created(r.body);
    },

    async "pr.create"(ctx, t, content) {
      const open = await get(ctx, openPulls(t, true));
      if ("failed" in open) return open.failed;
      const pr = (/** @type {any} */ b) => ({
        ok: true,
        url: String(b?.html_url ?? ""),
        external_id: refId(t.repo, Number(b?.number)),
      });
      if (Array.isArray(open.body) && open.body.length > 0) {
        return { ...pr(open.body[0]), already_existed: true };
      }
      const { title, body } = titled(content);
      const r = await post(ctx, `/repos/${t.repo}/pulls`, {
        title,
        head: t.head,
        base: t.base,
        body,
      });
      return "failed" in r ? r.failed : pr(r.body);
    },

    async push(ctx, t) {
      if (t.head === undefined)
        return invalid("head is required", "/target/head");
      const pushWith = (/** @type {string} */ token) =>
        git(
          ctx,
          t.worktree,
          ["push", `${WEB}/${t.repo}.git`, `${t.head}:refs/heads/${t.branch}`],
          {
            GIT_TERMINAL_PROMPT: "0",
            GIT_CONFIG_COUNT: "1",
            GIT_CONFIG_KEY_0: "http.extraheader",
            GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(
              `x-access-token:${token}`,
            ).toString("base64")}`,
          },
        );
      const first = await signIn(ctx, t.repo);
      if ("problem" in first) return fail("unauthorized", first.problem);
      let r = await pushWith(first.token);
      if (r.exit !== 0 && PUSH_REFUSED.test(r.stderr)) {
        const again = await signIn(ctx, t.repo, first.token);
        if ("problem" in again) return fail("unauthorized", again.problem);
        if (again.token !== first.token) r = await pushWith(again.token);
      }
      if (r.exit === 0) {
        return {
          ok: true,
          url: treeUrl(t.repo, t.branch),
          external_id: t.head,
        };
      }
      const { ghHost } = settings(t.repo);
      if (/without `?workflows?`? (scope|permission)/i.test(r.stderr)) {
        return fail(
          "unauthorized",
          `the push changes a file in .github/workflows/, which the token may not do; ${
            ghHost
              ? `run gh auth refresh --hostname ${ghHost} --scopes workflow`
              : "give it the workflow scope, or Workflows write if it is fine-grained"
          }`,
        );
      }
      if (/SAML SSO/i.test(r.stderr)) {
        return fail("unauthorized", ssoProblem(t.repo));
      }
      if (/\[rejected\]|non-fast-forward|fetch first/i.test(r.stderr)) {
        return fail("conflict", `git push to ${t.branch} was rejected`);
      }
      if (PUSH_REFUSED.test(r.stderr)) {
        return fail(
          "unauthorized",
          `GitHub refused the push credentials (${tokenHint(t.repo)})`,
        );
      }
      return fail("unavailable", "git push failed");
    },

    async "pr.merge"(ctx, t) {
      const label = `${t.repo}#${t.number}`;
      const gone = () => invalid(notFound(t.repo, t.number), "/target/number");
      const r = await get(ctx, pullPath(t), gone);
      if ("failed" in r) return r.failed;
      const pr = r.body;
      let sha = "";
      let already = false;
      if (pr?.merged === true) {
        if (String(pr?.head?.sha ?? "") !== t.head_sha) {
          return fail("conflict", `${label} was merged at another head`);
        }
        sha = String(pr?.merge_commit_sha ?? "");
        already = true;
      } else {
        const m = await write(ctx, "PUT", `${pullPath(t)}/merge`, {
          sha: t.head_sha,
          merge_method: t.method ?? "squash",
        });
        if ("failed" in m) return m.failed;
        sha = String(m.body?.sha ?? "");
      }
      const head = String(pr?.head?.ref ?? "");
      if (t.delete_branch === true && head !== "" && sameRepo(t, pr)) {
        const ref = head.split("/").map(encodeURIComponent).join("/");
        // The merge stands whether or not the branch could be deleted.
        await write(ctx, "DELETE", `/repos/${t.repo}/git/refs/heads/${ref}`);
      }
      return {
        ok: true,
        url: `${WEB}/${t.repo}/commit/${sha}`,
        external_id: sha,
        ...(already ? { already_existed: true } : {}),
      };
    },

    async "ci.rerun"(ctx, t) {
      const r = await post(ctx, `${runPath(t)}/rerun-failed-jobs`, undefined);
      if ("failed" in r) return r.failed;
      return { ok: true, url: runUrl(t), external_id: String(t.run_id) };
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

// integration-github actions (plugin/integration.md 4, 5 and 5.1): the
// action list, validate, preview and send for pr.create, comment, review and
// push.
import path from "node:path";

const WEB = "https://github.com";
const NAME = "[A-Za-z0-9_.-]+";
const SHA = "^(?:[0-9a-f]{40}|[0-9a-f]{64})$";
const MAX_LOG = 50;
const REPO = { type: "string", pattern: `^${NAME}/${NAME}$` };
const NUMBER = { type: "integer", minimum: 1 };
const BRANCH = { type: "string", pattern: "^(?![-+])[^\\s:]+$" };
const REVIEW_EVENTS = ["COMMENT", "APPROVE", "REQUEST_CHANGES"];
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
]);
const DEFAULT_CONTENT = { type: "string", maxLength: 65536 };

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
 * The first schema error of `value`, for the keywords the action schemas use.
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
    for (const k of schema.required ?? []) {
      if (!(k in value))
        return { reason: `${at}/${k} is required`, field: `${at}/${k}` };
    }
    for (const [k, v] of Object.entries(value)) {
      const sub = schema.properties?.[k];
      if (!sub) {
        if (schema.additionalProperties === false) {
          return { reason: `${at}/${k} is not allowed`, field: `${at}/${k}` };
        }
        continue;
      }
      const e = schemaError(sub, v, `${at}/${k}`);
      if (e) return e;
    }
    return null;
  }
  if (schema.type === "string") {
    if (typeof value !== "string") return bad("must be a string");
    if (schema.minLength !== undefined && value.length < schema.minLength)
      return bad("is too short");
    if (schema.maxLength !== undefined && value.length > schema.maxLength)
      return bad(schema.maxLength === 0 ? "must be empty" : "is too long");
    if (schema.pattern && !new RegExp(schema.pattern).test(value))
      return bad("has the wrong form");
  }
  if (schema.type === "integer") {
    if (!Number.isInteger(value)) return bad("must be an integer");
    if (schema.minimum !== undefined && Number(value) < schema.minimum)
      return bad(`must be at least ${schema.minimum}`);
  }
  if (schema.enum && !schema.enum.includes(value))
    return bad(`must be one of ${schema.enum.join(", ")}`);
  return null;
}

/**
 * @typedef {{status: number, ok: boolean, headers: Headers, json(): Promise<any>}} HttpResponse
 * @typedef {import("./plugin.js").Ctx} Ctx
 * @typedef {{found: any} | {code: string} | {retryAfter: number}} Outcome
 * @typedef {{name: string, target: Record<string, any>, content: any}} Checked
 */

/**
 * Builds the actions group.
 * @param {{
 *   request: (ctx: Ctx, path: string, method?: string, body?: unknown) => Promise<HttpResponse>,
 *   failure: (res: HttpResponse) => Outcome,
 *   fromOutcome: (o: Outcome) => Record<string, any>,
 *   settings: () => {token: string, allowDefaultBranchPush: boolean},
 * }} deps
 */
export function createActions({ request, failure, fromOutcome, settings }) {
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

  /** @type {Record<string, (ctx: Ctx, t: Record<string, any>, content: any) => Promise<Record<string, any>>>} */
  const validators = {
    async comment(ctx, t) {
      const gone = () =>
        invalid(`${t.repo}#${t.number} does not exist`, "/target/number");
      const r = await get(ctx, `/repos/${t.repo}/issues/${t.number}`, gone);
      if ("failed" in r) return r.failed;
      if (r.body?.locked === true) {
        return invalid(`${t.repo}#${t.number} is locked`, "/target/number");
      }
      return { ok: true, target: t };
    },

    async review(ctx, t) {
      const gone = () =>
        invalid(
          `${t.repo}#${t.number} is not a pull request`,
          "/target/number",
        );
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
      if (!settings().allowDefaultBranchPush) {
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
  };

  /** @type {Record<string, (ctx: Ctx, t: Record<string, any>, content: any) => Promise<Record<string, any>>>} */
  const previews = {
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
  };

  /**
   * POSTs a JSON body; the parsed response or the send failure.
   * @param {Ctx} ctx @param {string} p @param {unknown} body
   */
  async function post(ctx, p, body) {
    let res;
    try {
      res = await request(ctx, p, "POST", body);
    } catch {
      return {
        failed: fail(
          "unavailable",
          "GitHub could not be reached; the outcome is unknown",
        ),
      };
    }
    if (res.ok) return { body: await res.json() };
    const o = failure(res);
    if ("retryAfter" in o) return { failed: fromOutcome(o) };
    const reason = `GitHub answered ${res.status}`;
    if (res.status === 404 || res.status === 422)
      return { failed: fail("invalid", reason) };
    if (res.status === 409) return { failed: fail("conflict", reason) };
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
      const basic = Buffer.from(`x-access-token:${settings().token}`).toString(
        "base64",
      );
      const r = await git(
        ctx,
        t.worktree,
        ["push", `${WEB}/${t.repo}.git`, `${t.head}:refs/heads/${t.branch}`],
        {
          GIT_TERMINAL_PROMPT: "0",
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: "http.extraheader",
          GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
        },
      );
      if (r.exit === 0) {
        return {
          ok: true,
          url: treeUrl(t.repo, t.branch),
          external_id: t.head,
        };
      }
      if (/\[rejected\]|non-fast-forward|fetch first/i.test(r.stderr)) {
        return fail("conflict", `git push to ${t.branch} was rejected`);
      }
      if (
        /authentication failed|could not read username|permission|\b40[13]\b/i.test(
          r.stderr,
        )
      ) {
        return fail("unauthorized", "GitHub refused the push credentials");
      }
      return fail("unavailable", "git push failed");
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

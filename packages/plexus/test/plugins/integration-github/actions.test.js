// IG-2: integration-github actions (plugin/integration.md 4, 5 and 5.1),
// driven through a fake ctx.http and ctx.exec.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createPlugin } from "../../../plugins/integration-github/src/plugin.js";

const API = "https://api.github.com";
const CONFIG = { me: "octo-me", repos: ["example-org/app"] };
const TOKEN = "github-fake-token-0002";
const BASIC = Buffer.from(`x-access-token:${TOKEN}`).toString("base64");
const WT = "/w/app-node22";
const H = "3f9c2a1e5b7d6c4f8a3b2c1d0e9f8a7b6c5d4e3f";
const R = "8d1f0a3b6c2e4f5a7b9c0d1e2f3a4b5c6d7e8f90";
const S = "5a5b5c5d5e5f50515253545556575859505a5b5c";

/**
 * @typedef {{status: number, body?: any, headers?: Record<string, string>} | Error} Reply
 * @typedef {{exit?: number, stdout?: string, stderr?: string}} Run
 */

/**
 * A fake ctx: HTTP replies are queued per "METHOD url" and commands per
 * argv joined by spaces; the last reply for a key repeats.
 * @param {Record<string, Reply | Reply[]>} routes
 * @param {Record<string, Run | Run[]>} [commands]
 */
function fakeCtx(routes, commands = {}) {
  /** @param {Record<string, any>} r */
  const queued = (r) =>
    new Map(
      Object.entries(r).map(([k, v]) => [k, Array.isArray(v) ? [...v] : [v]]),
    );
  const http = queued(routes);
  const exec = queued(commands);
  /** @type {{method: string, url: string, headers: any, body: any}[]} */
  const requests = [];
  /** @type {{argv: string[], options: any}[]} */
  const runs = [];
  /** @param {Map<string, any[]>} m @param {string} k */
  const next = (m, k) => {
    const q = m.get(k);
    if (!q?.length) return undefined;
    return q.length > 1 ? q.shift() : q[0];
  };
  const ctx = {
    log: { info() {}, warn() {}, error() {} },
    /** @param {string} url @param {any} [options] */
    async http(url, options = {}) {
      const method = (options.method ?? "GET").toUpperCase();
      const body =
        typeof options.body === "string"
          ? JSON.parse(options.body)
          : options.body;
      requests.push({ method, url, headers: options.headers, body });
      const reply = next(http, `${method} ${url}`);
      if (!reply) throw new Error(`unexpected ${method} ${url}`);
      if (reply instanceof Error) throw reply;
      return {
        status: reply.status,
        ok: reply.status >= 200 && reply.status < 300,
        headers: new Headers(reply.headers ?? {}),
        async json() {
          return structuredClone(reply.body);
        },
        async text() {
          return JSON.stringify(reply.body);
        },
      };
    },
    /** @param {string[]} argv @param {any} [options] */
    async exec(argv, options = {}) {
      runs.push({ argv: [...argv], options });
      const run = next(exec, argv.join(" "));
      if (!run) throw new Error(`unexpected command ${argv.join(" ")}`);
      return {
        exit: run.exit ?? 0,
        stdout: run.stdout ?? "",
        stderr: run.stderr ?? "",
      };
    },
  };
  return { ctx: /** @type {any} */ (ctx), requests, runs };
}

/**
 * @param {Record<string, Reply | Reply[]>} routes
 * @param {Record<string, Run | Run[]>} [commands]
 * @param {Record<string, unknown>} [config]
 */
async function started(routes = {}, commands = {}, config = CONFIG) {
  const f = fakeCtx(
    {
      [`GET ${API}/user`]: { status: 200, body: { login: "octo-me" } },
      ...routes,
    },
    commands,
  );
  const plugin = createPlugin({
    now: () => Date.parse("2026-11-29T09:00:00Z"),
  });
  const init = await plugin.init(
    { config, secrets: { github_token: TOKEN } },
    f.ctx,
  );
  assert.deepEqual(init, { ok: true });
  f.requests.length = 0;
  return { plugin, ...f };
}

/** @param {any} r @param {string} code @param {string} [field] */
function failed(r, code, field) {
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.code, code, JSON.stringify(r));
  assert.equal(typeof r.reason, "string");
  if (field !== undefined) assert.equal(r.field, field, JSON.stringify(r));
}

const git = (/** @type {string[]} */ ...args) =>
  ["git", "-C", WT, ...args].join(" ");
const ok = (/** @type {any} */ body, status = 200) => ({ status, body });
const BRANCH = `GET ${API}/repos/example-org/app/branches/feature%2Fnode22`;
const REPO = `GET ${API}/repos/example-org/app`;
const PUSH = {
  action: "push",
  target: { repo: "example-org/app", branch: "feature/node22", worktree: WT },
  content: "",
};
/** The git state of a worktree on feature/node22 at H, remote at R. */
const WORKTREE = {
  [git("rev-parse", "--abbrev-ref", "HEAD")]: { stdout: "feature/node22\n" },
  [git("rev-parse", "HEAD")]: { stdout: `${H}\n` },
  [git("remote", "-v")]: {
    stdout:
      "origin\tgit@github.com:Example-Org/App.git (fetch)\norigin\tgit@github.com:Example-Org/App.git (push)\n",
  },
  [git("merge-base", "--is-ancestor", R, H)]: { exit: 0 },
};
const PUSH_ROUTES = {
  [REPO]: ok({ default_branch: "main" }),
  [BRANCH]: ok({ name: "feature/node22", commit: { sha: R } }),
};

describe("IG-2 describe and actions.list", () => {
  test("plan:IG-2-1 describe declares actions and a 300 s send timeout", () => {
    const { describe: d } = createPlugin({ now: () => 0 });
    assert.equal(d.capabilities.actions, true);
    assert.equal(d.timeouts?.["actions.send"], 300000);
    assert.equal(d.timeouts?.poll, 120000);
  });

  test("plan:IG-2-2 actions.list names every action, with their required target fields", async () => {
    const { plugin, ctx, requests } = await started();
    const r = await plugin.actions.list({}, ctx);
    assert.equal(r.ok, true);
    /** @type {Record<string, any>} */
    const by = Object.fromEntries(
      r.actions.map((/** @type {any} */ a) => [a.name, a]),
    );
    assert.deepEqual(Object.keys(by).sort(), [
      "ci.rerun",
      "comment",
      "issue.close",
      "issue.create",
      "issue.edit",
      "issue.reopen",
      "pr.create",
      "pr.merge",
      "push",
      "review",
    ]);
    assert.deepEqual(by["pr.create"].target_schema.required, [
      "repo",
      "head",
      "base",
    ]);
    assert.deepEqual(by.comment.target_schema.required, ["repo", "number"]);
    assert.deepEqual(by.review.target_schema.required, [
      "repo",
      "number",
      "event",
    ]);
    assert.deepEqual(by.review.target_schema.properties.event.enum, [
      "COMMENT",
      "APPROVE",
      "REQUEST_CHANGES",
    ]);
    // SD21: the draft may omit head; validate sets it.
    assert.deepEqual(by.push.target_schema.required, [
      "repo",
      "branch",
      "worktree",
    ]);
    assert.ok("head" in by.push.target_schema.properties);
    assert.equal(requests.length, 0);
  });

  test("plan:IG-2-3 an unknown action or a target that fails its schema is invalid with the field, before any request", async () => {
    const { plugin, ctx, requests, runs } = await started();
    const cases = [
      [{ action: "merge", target: {}, content: "" }, "/action"],
      [
        { action: "comment", target: { number: 1 }, content: "x" },
        "/target/repo",
      ],
      [
        {
          action: "comment",
          target: { repo: "example-org/app", number: 0 },
          content: "x",
        },
        "/target/number",
      ],
      [
        {
          action: "comment",
          target: { repo: "example-org/app", number: 1 },
          content: 5,
        },
        "/content",
      ],
      [
        {
          action: "review",
          target: { repo: "example-org/app", number: 1, event: "MERGE" },
          content: "",
        },
        "/target/event",
      ],
      [
        {
          action: "pr.create",
          target: { repo: "example-org/app", head: "x", base: "main" },
          content: "no title",
        },
        "/content",
      ],
      [{ ...PUSH, content: "not empty" }, "/content"],
      [
        { ...PUSH, target: { ...PUSH.target, worktree: "w/app" } },
        "/target/worktree",
      ],
      [{ ...PUSH, target: { ...PUSH.target, head: "abc" } }, "/target/head"],
      [
        { ...PUSH, target: { ...PUSH.target, branch: "+main" } },
        "/target/branch",
      ],
    ];
    for (const [draft, field] of cases) {
      for (const method of ["validate", "preview", "send"]) {
        const params =
          method === "send"
            ? { id: "a1", .../** @type {any} */ (draft) }
            : draft;
        failed(
          await plugin.actions[method](params, ctx),
          "invalid",
          /** @type {string} */ (field),
        );
      }
    }
    assert.equal(requests.length, 0);
    assert.equal(runs.length, 0);
  });
});

describe("IG-2 validate", () => {
  const ISSUE = `GET ${API}/repos/example-org/app/issues/412`;
  const COMMENT = {
    action: "comment",
    target: { repo: "example-org/app", number: 412 },
    content: "Rebased.",
  };

  test("plan:IG-2-4 comment: the issue or PR must exist and not be locked; GitHub failures pass through", async () => {
    const open = await started({
      [ISSUE]: ok({ number: 412, state: "open", locked: false }),
    });
    assert.deepEqual(await open.plugin.actions.validate(COMMENT, open.ctx), {
      ok: true,
      target: COMMENT.target,
    });
    assert.deepEqual(
      open.requests.map((r) => r.method),
      ["GET"],
    );

    const closed = await started({
      [ISSUE]: ok({ number: 412, state: "closed", locked: false }),
    });
    assert.equal(
      (await closed.plugin.actions.validate(COMMENT, closed.ctx)).ok,
      true,
    );

    const missing = await started({ [ISSUE]: { status: 404, body: {} } });
    failed(
      await missing.plugin.actions.validate(COMMENT, missing.ctx),
      "invalid",
      "/target/number",
    );
    assert.match(
      String(
        (await missing.plugin.actions.validate(COMMENT, missing.ctx)).reason,
      ),
      /was not found, or the token cannot see /,
    );
    const locked = await started({
      [ISSUE]: ok({ number: 412, state: "open", locked: true }),
    });
    failed(
      await locked.plugin.actions.validate(COMMENT, locked.ctx),
      "invalid",
      "/target/number",
    );
    const denied = await started({ [ISSUE]: { status: 401, body: {} } });
    failed(
      await denied.plugin.actions.validate(COMMENT, denied.ctx),
      "unauthorized",
    );
    const down = await started({ [ISSUE]: new Error("offline") });
    failed(
      await down.plugin.actions.validate(COMMENT, down.ctx),
      "unavailable",
    );
    const limited = await started({
      [ISSUE]: { status: 429, body: {}, headers: { "retry-after": "30" } },
    });
    const r = await limited.plugin.actions.validate(COMMENT, limited.ctx);
    failed(r, "rate_limited");
    assert.equal(r.retry_after_s, 30);
  });

  test("plan:IG-2-5 review: validate sets head_sha from the open PR, keeps it, and refuses a moved head or a closed PR", async () => {
    const PR = `GET ${API}/repos/example-org/tools/pulls/5`;
    const draft = {
      action: "review",
      target: { repo: "example-org/tools", number: 5, event: "APPROVE" },
      content: "Looks good.",
    };
    const { plugin, ctx } = await started({
      [PR]: ok({ number: 5, state: "open", head: { sha: S } }),
    });
    const first = await plugin.actions.validate(draft, ctx);
    assert.deepEqual(first, {
      ok: true,
      target: { ...draft.target, head_sha: S },
    });
    const again = await plugin.actions.validate(
      { ...draft, target: first.target },
      ctx,
    );
    assert.deepEqual(again, first);
    failed(
      await plugin.actions.validate(
        { ...draft, target: { ...draft.target, head_sha: R } },
        ctx,
      ),
      "conflict",
    );
    const closed = await started({
      [PR]: ok({ number: 5, state: "closed", head: { sha: S } }),
    });
    failed(await closed.plugin.actions.validate(draft, closed.ctx), "conflict");
    const missing = await started({ [PR]: { status: 404, body: {} } });
    failed(
      await missing.plugin.actions.validate(draft, missing.ctx),
      "invalid",
      "/target/number",
    );
    assert.match(
      String(
        (await missing.plugin.actions.validate(draft, missing.ctx)).reason,
      ),
      /was not found, or the token cannot see /,
    );
  });

  test("plan:IG-2-6 pr.create: head must exist, differ from base and have no open PR", async () => {
    const OPEN = `GET ${API}/repos/example-org/app/pulls?state=open&head=example-org%3Afeature%2Fnode22`;
    const draft = {
      action: "pr.create",
      target: { repo: "example-org/app", head: "feature/node22", base: "main" },
      content: "# Use Node 22\n\nMoves CI to Node 22.",
    };
    const good = await started({
      [BRANCH]: ok({ commit: { sha: R } }),
      [OPEN]: ok([]),
    });
    assert.deepEqual(await good.plugin.actions.validate(draft, good.ctx), {
      ok: true,
      target: draft.target,
    });
    assert.ok(good.requests.every((r) => r.method === "GET"));

    const same = await started();
    failed(
      await same.plugin.actions.validate(
        { ...draft, target: { ...draft.target, base: "feature/node22" } },
        same.ctx,
      ),
      "invalid",
      "/target/head",
    );
    const gone = await started({ [BRANCH]: { status: 404, body: {} } });
    failed(
      await gone.plugin.actions.validate(draft, gone.ctx),
      "invalid",
      "/target/head",
    );
    const taken = await started({
      [BRANCH]: ok({ commit: { sha: R } }),
      [OPEN]: ok([
        { number: 9, html_url: "https://github.com/example-org/app/pull/9" },
      ]),
    });
    failed(await taken.plugin.actions.validate(draft, taken.ctx), "conflict");
  });

  test("plan:IG-2-7 push: validate sets head to the worktree's HEAD and checks remote, branch, head and fast-forward (SD21)", async () => {
    const { plugin, ctx, requests, runs } = await started(
      PUSH_ROUTES,
      WORKTREE,
    );
    const r = await plugin.actions.validate(PUSH, ctx);
    assert.deepEqual(r, { ok: true, target: { ...PUSH.target, head: H } });
    assert.ok(requests.every((x) => x.method === "GET"));
    assert.ok(
      runs.every(
        (x) => x.argv[0] === "git" && x.argv[1] === "-C" && x.argv[2] === WT,
      ),
    );
    assert.ok(
      runs.every((x) => !x.argv.includes("push") && !x.argv.includes("fetch")),
    );
    assert.deepEqual(
      await plugin.actions.validate({ ...PUSH, target: r.target }, ctx),
      r,
    );
  });

  test("plan:IG-2-8 push: validate refuses a moved head, another branch, another repo, the default branch, a non-fast-forward and a folder that is not a worktree", async () => {
    /** @param {Record<string, any>} commands @param {Record<string, any>} [routes] @param {any} [draft] @param {any} [config] */
    const check = async (
      commands,
      routes = PUSH_ROUTES,
      draft = PUSH,
      config = CONFIG,
    ) => {
      const s = await started(routes, { ...WORKTREE, ...commands }, config);
      return s.plugin.actions.validate(draft, s.ctx);
    };
    failed(
      await check({}, PUSH_ROUTES, {
        ...PUSH,
        target: { ...PUSH.target, head: R },
      }),
      "conflict",
    );
    failed(
      await check({
        [git("rev-parse", "--abbrev-ref", "HEAD")]: { stdout: "other\n" },
      }),
      "invalid",
      "/target/branch",
    );
    failed(
      await check({
        [git("remote", "-v")]: {
          stdout: "origin\thttps://github.com/example-org/tools.git (fetch)\n",
        },
      }),
      "invalid",
      "/target/repo",
    );
    failed(
      await check({
        [git("rev-parse", "--abbrev-ref", "HEAD")]: {
          exit: 128,
          stderr: "fatal: not a git repository",
        },
      }),
      "invalid",
      "/target/worktree",
    );
    failed(
      await check({ [git("merge-base", "--is-ancestor", R, H)]: { exit: 1 } }),
      "conflict",
    );

    const onMain = {
      [git("rev-parse", "--abbrev-ref", "HEAD")]: { stdout: "main\n" },
      [git("merge-base", "--is-ancestor", R, H)]: { exit: 0 },
    };
    const mainRoutes = {
      [REPO]: ok({ default_branch: "main" }),
      [`GET ${API}/repos/example-org/app/branches/main`]: ok({
        commit: { sha: R },
      }),
    };
    const toMain = { ...PUSH, target: { ...PUSH.target, branch: "main" } };
    failed(
      await check(onMain, mainRoutes, toMain),
      "invalid",
      "/target/branch",
    );
    const allowed = await check(onMain, mainRoutes, toMain, {
      ...CONFIG,
      allow_default_branch_push: true,
    });
    assert.equal(allowed.ok, true, JSON.stringify(allowed));

    // A branch the remote does not have yet needs no fast-forward check.
    const fresh = await started(
      {
        [REPO]: ok({ default_branch: "main" }),
        [BRANCH]: { status: 404, body: {} },
      },
      { ...WORKTREE, [git("merge-base", "--is-ancestor", R, H)]: [] },
    );
    assert.equal(
      (await fresh.plugin.actions.validate(PUSH, fresh.ctx)).ok,
      true,
    );
  });
});

describe("IG-2 preview", () => {
  test("plan:IG-2-9 comment, review and pr.create previews make no request and name the target", async () => {
    const { plugin, ctx, requests } = await started();
    const c = await plugin.actions.preview(
      {
        action: "comment",
        target: { repo: "example-org/app", number: 412 },
        content: "Rebased.",
      },
      ctx,
    );
    assert.equal(c.ok, true);
    assert.equal(c.preview.title, "Comment on example-org/app#412");
    assert.equal(c.preview.target_label, "example-org/app#412");
    assert.equal(
      c.preview.url,
      "https://github.com/example-org/app/issues/412",
    );
    const v = await plugin.actions.preview(
      {
        action: "review",
        target: {
          repo: "example-org/tools",
          number: 5,
          event: "REQUEST_CHANGES",
          head_sha: S,
        },
        content: "Please fix.",
      },
      ctx,
    );
    assert.equal(v.preview.title, "Request changes on example-org/tools#5");
    assert.equal(v.preview.url, "https://github.com/example-org/tools/pull/5");
    const p = await plugin.actions.preview(
      {
        action: "pr.create",
        target: {
          repo: "example-org/app",
          head: "feature/node22",
          base: "main",
        },
        content: "# Use Node 22\n\nMoves CI to Node 22.",
      },
      ctx,
    );
    assert.equal(p.preview.title, "Open pull request: Use Node 22");
    assert.equal(
      p.preview.url,
      "https://github.com/example-org/app/compare/main...feature/node22",
    );
    assert.equal(requests.length, 0);
  });

  test("plan:IG-2-10 push preview lists the commits and the changed-files count, against the default branch for a new branch", async () => {
    const preview = {
      [git("rev-list", "--count", `${R}..${H}`)]: { stdout: "2\n" },
      [git("log", "--oneline", "-n", "50", `${R}..${H}`)]: {
        stdout: "3f9c2a1 Use Node 22 in CI\n77ab01c Bump engines to Node 22\n",
      },
      [git("diff", "--name-only", R, H)]: {
        stdout: ".github/workflows/ci.yml\npackage.json\n",
      },
    };
    const draft = { ...PUSH, target: { ...PUSH.target, head: H } };
    const { plugin, ctx, requests, runs } = await started(PUSH_ROUTES, preview);
    const r = await plugin.actions.preview(draft, ctx);
    assert.deepEqual(r, {
      ok: true,
      preview: {
        title: "Push 2 commits to feature/node22",
        target_label: "example-org/app: feature/node22",
        url: "https://github.com/example-org/app/tree/feature/node22",
        lines: [
          "3f9c2a1 Use Node 22 in CI",
          "77ab01c Bump engines to Node 22",
          "2 files changed",
        ],
      },
    });
    assert.ok(requests.every((x) => x.method === "GET"));
    assert.equal(runs.length, 3);

    const fresh = await started(
      {
        [BRANCH]: { status: 404, body: {} },
        [REPO]: ok({ default_branch: "main" }),
        [`GET ${API}/repos/example-org/app/branches/main`]: ok({
          commit: { sha: R },
        }),
      },
      preview,
    );
    const f = await fresh.plugin.actions.preview(draft, fresh.ctx);
    assert.equal(f.preview.title, "Push 2 commits to feature/node22");
  });
});

describe("IG-2 send", () => {
  test("plan:IG-2-11 comment and review send the content exactly and return the URL", async () => {
    const C = `POST ${API}/repos/example-org/app/issues/412/comments`;
    const V = `POST ${API}/repos/example-org/tools/pulls/5/reviews`;
    const content = "Rebased.\n\n— sent as written ";
    const { plugin, ctx, requests } = await started({
      [C]: ok(
        {
          id: 90001,
          html_url:
            "https://github.com/example-org/app/pull/412#issuecomment-90001",
        },
        201,
      ),
      [V]: ok({
        id: 70001,
        html_url:
          "https://github.com/example-org/tools/pull/5#pullrequestreview-70001",
      }),
    });
    const c = await plugin.actions.send(
      {
        id: "a1",
        action: "comment",
        target: { repo: "example-org/app", number: 412 },
        content,
      },
      ctx,
    );
    assert.deepEqual(c, {
      ok: true,
      url: "https://github.com/example-org/app/pull/412#issuecomment-90001",
      external_id: "90001",
    });
    assert.deepEqual(requests[0].body, { body: content });
    assert.equal(requests[0].headers.authorization, `Bearer ${TOKEN}`);
    const v = await plugin.actions.send(
      {
        id: "a2",
        action: "review",
        target: {
          repo: "example-org/tools",
          number: 5,
          event: "APPROVE",
          head_sha: S,
        },
        content: "",
      },
      ctx,
    );
    assert.equal(v.ok, true);
    assert.deepEqual(requests[1].body, {
      body: "",
      event: "APPROVE",
      commit_id: S,
    });
    assert.equal(requests.length, 2);
  });

  test("plan:IG-2-12 pr.create sends the first line as the title and the rest as the body, and returns an existing PR as already_existed", async () => {
    const OPEN = `GET ${API}/repos/example-org/app/pulls?state=open&head=example-org%3Afeature%2Fnode22&base=main`;
    const CREATE = `POST ${API}/repos/example-org/app/pulls`;
    const draft = {
      id: "a3",
      action: "pr.create",
      target: { repo: "example-org/app", head: "feature/node22", base: "main" },
      content: "# Use Node 22\n\nMoves CI to Node 22.\n",
    };
    const made = await started({
      [OPEN]: ok([]),
      [CREATE]: ok(
        {
          number: 431,
          html_url: "https://github.com/example-org/app/pull/431",
        },
        201,
      ),
    });
    assert.deepEqual(await made.plugin.actions.send(draft, made.ctx), {
      ok: true,
      url: "https://github.com/example-org/app/pull/431",
      external_id: "example-org/app#431",
    });
    assert.deepEqual(made.requests[1].body, {
      title: "Use Node 22",
      head: "feature/node22",
      base: "main",
      body: "Moves CI to Node 22.\n",
    });

    const existing = await started({
      [OPEN]: ok([
        {
          number: 430,
          html_url: "https://github.com/example-org/app/pull/430",
        },
      ]),
    });
    assert.deepEqual(await existing.plugin.actions.send(draft, existing.ctx), {
      ok: true,
      url: "https://github.com/example-org/app/pull/430",
      external_id: "example-org/app#430",
      already_existed: true,
    });
    assert.equal(existing.requests.length, 1);
  });

  test("plan:IG-2-13 push runs git push with the token in an extra header, never forced, and returns the branch URL", async () => {
    const argv = [
      "git",
      "-C",
      WT,
      "push",
      "https://github.com/example-org/app.git",
      `${H}:refs/heads/feature/node22`,
    ];
    const draft = { id: "a4", ...PUSH, target: { ...PUSH.target, head: H } };
    const { plugin, ctx, runs, requests } = await started(
      {},
      { [argv.join(" ")]: { exit: 0 } },
    );
    assert.deepEqual(await plugin.actions.send(draft, ctx), {
      ok: true,
      url: "https://github.com/example-org/app/tree/feature/node22",
      external_id: H,
    });
    assert.equal(runs.length, 1);
    assert.deepEqual(runs[0].argv, argv);
    assert.equal(runs[0].options.env?.GIT_TERMINAL_PROMPT, "0");
    assert.equal(runs[0].options.env?.GIT_CONFIG_COUNT, "1");
    assert.equal(runs[0].options.env?.GIT_CONFIG_KEY_0, "http.extraheader");
    assert.equal(
      runs[0].options.env?.GIT_CONFIG_VALUE_0,
      `Authorization: Basic ${BASIC}`,
    );
    assert.ok(
      !runs[0].argv.some(
        (a) => a === "--force" || a === "-f" || a.startsWith("+"),
      ),
    );
    assert.equal(requests.length, 0);

    failed(
      await plugin.actions.send({ ...draft, target: PUSH.target }, ctx),
      "invalid",
      "/target/head",
    );
  });

  test("plan:IG-2-13 push keeps the auth header and token out of argv (SCR-073)", async () => {
    const argv = [
      "git",
      "-C",
      WT,
      "push",
      "https://github.com/example-org/app.git",
      `${H}:refs/heads/feature/node22`,
    ];
    const draft = { id: "a4s", ...PUSH, target: { ...PUSH.target, head: H } };
    const { plugin, ctx, runs } = await started(
      {},
      { [argv.join(" ")]: { exit: 0 } },
    );
    await plugin.actions.send(draft, ctx);
    assert.equal(runs.length, 1);
    for (const a of runs[0].argv) {
      assert.ok(!/extraheader|authorization/i.test(a), a);
      assert.ok(!a.includes(TOKEN) && !a.includes(BASIC), a);
    }
  });

  test("plan:IG-2-14 a failed git push gives conflict, unauthorized or unavailable, with no token in the reason", async () => {
    const key = [
      "git",
      "-C",
      WT,
      "push",
      "https://github.com/example-org/app.git",
      `${H}:refs/heads/feature/node22`,
    ].join(" ");
    const draft = { id: "a5", ...PUSH, target: { ...PUSH.target, head: H } };
    const cases = [
      ["! [rejected] feature/node22 (non-fast-forward)", "conflict"],
      [
        "remote: Invalid username or token.\nfatal: Authentication failed for 'https://github.com/example-org/app.git/'",
        "unauthorized",
      ],
      [
        "fatal: unable to access 'https://github.com/example-org/app.git/': Could not resolve host: github.com",
        "unavailable",
      ],
    ];
    for (const [stderr, code] of cases) {
      const { plugin, ctx } = await started({}, { [key]: { exit: 1, stderr } });
      const r = await plugin.actions.send(draft, ctx);
      failed(r, code);
      assert.ok(!r.reason.includes(TOKEN) && !r.reason.includes(BASIC));
      assert.equal(
        r.reason.includes("resource owner is example-org"),
        code === "unauthorized",
      );
    }
  });

  test("plan:IG-2-15 send maps GitHub failures to the send codes of integration.md 4.3", async () => {
    const C = `POST ${API}/repos/example-org/app/issues/412/comments`;
    const draft = {
      id: "a6",
      action: "comment",
      target: { repo: "example-org/app", number: 412 },
      content: "x",
    };
    const cases = [
      [{ status: 401, body: {} }, "unauthorized"],
      [
        {
          status: 403,
          body: {},
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(
              Date.parse("2026-11-29T09:01:00Z") / 1000,
            ),
          },
        },
        "rate_limited",
      ],
      [{ status: 404, body: {} }, "invalid"],
      [{ status: 422, body: {} }, "invalid"],
      [{ status: 409, body: {} }, "conflict"],
      [{ status: 502, body: {} }, "unavailable"],
      [new Error("socket hang up"), "unavailable"],
    ];
    for (const [reply, code] of cases) {
      const { plugin, ctx } = await started({
        [C]: /** @type {Reply} */ (reply),
      });
      const r = await plugin.actions.send(draft, ctx);
      failed(r, /** @type {string} */ (code));
      if (code === "rate_limited") assert.equal(r.retry_after_s, 60);
    }
  });

  test("behaviour:GH-REFUSED-01 a refused send gives GitHub's message, bounded and without credentials, and what to check for a 403", async () => {
    const hint =
      "(check the token's permissions, and that its resource owner is example-org)";
    const cases = [
      [
        403,
        { message: "Resource not accessible by personal access token" },
        `GitHub answered 403: Resource not accessible by personal access token ${hint}`,
      ],
      [403, {}, `GitHub answered 403 ${hint}`],
      [
        403,
        { message: "Repository was archived so is read-only." },
        "GitHub answered 403: Repository was archived so is read-only.",
      ],
      [
        422,
        { message: "Validation\n Failed" },
        "GitHub answered 422: Validation Failed",
      ],
      [
        422,
        { message: `Bad ${TOKEN} at https://me:pw@example.com/x` },
        "GitHub answered 422: Bad [redacted] at https://example.com/x",
      ],
      [
        422,
        { message: "x".repeat(5000) },
        `GitHub answered 422: ${"x".repeat(300)}`,
      ],
      [502, null, "GitHub answered 502"],
    ];
    for (const [status, body, reason] of /** @type {any[][]} */ (cases)) {
      const { plugin, ctx } = await started({
        [`POST ${API}/repos/example-org/app/issues/412/comments`]: {
          status,
          body,
        },
      });
      const r = await plugin.actions.send(
        {
          id: "a7",
          action: "comment",
          target: { repo: "example-org/app", number: 412 },
          content: "x",
        },
        ctx,
      );
      assert.equal(r.reason, reason);
    }
  });
});

describe("PR-MERGE pr.merge", () => {
  const PULL = `GET ${API}/repos/example-org/app/pulls/412`;
  const RUNS = `GET ${API}/repos/example-org/app/commits/${H}/check-runs?per_page=100`;
  const STATUS = `GET ${API}/repos/example-org/app/commits/${H}/status?per_page=100`;
  const MERGE = `PUT ${API}/repos/example-org/app/pulls/412/merge`;
  const TARGET = {
    repo: "example-org/app",
    number: 412,
    base: "main",
    head_sha: H,
  };
  const DRAFT = { action: "pr.merge", target: TARGET, content: "" };
  /** An open PR from feature/node22 into main at H, mergeable and clean. */
  const pull = (/** @type {Record<string, any>} */ over = {}) =>
    ok({
      number: 412,
      title: "Use Node 22",
      state: "open",
      draft: false,
      merged: false,
      mergeable: true,
      mergeable_state: "clean",
      commits: 3,
      changed_files: 7,
      base: { ref: "main" },
      head: {
        ref: "feature/node22",
        sha: H,
        repo: { full_name: "example-org/app" },
      },
      ...over,
    });
  const runs = (/** @type {any[]} */ list) =>
    ok({ total_count: list.length, check_runs: list });
  const statuses = (/** @type {any[]} */ list) =>
    ok({ total_count: list.length, statuses: list });
  const GREEN = {
    [PULL]: pull(),
    [RUNS]: runs([
      { name: "lint", status: "completed", conclusion: "success" },
      { name: "docs", status: "completed", conclusion: "skipped" },
      { name: "notes", status: "completed", conclusion: "neutral" },
    ]),
    [STATUS]: statuses([{ context: "dco", state: "success" }]),
  };

  test("plan:PR-MERGE-1 actions.list declares pr.merge; a bad method, a non-boolean delete_branch or content is invalid before any request", async () => {
    const { plugin, ctx, requests } = await started();
    const r = await plugin.actions.list({}, ctx);
    const def = r.actions.find((/** @type {any} */ a) => a.name === "pr.merge");
    assert.deepEqual(def.target_schema.required, [
      "repo",
      "number",
      "base",
      "head_sha",
    ]);
    assert.deepEqual(def.target_schema.properties.method.enum, [
      "squash",
      "merge",
      "rebase",
    ]);
    assert.equal(def.target_schema.properties.delete_branch.type, "boolean");
    assert.equal(def.content_schema.maxLength, 0);
    const cases = /** @type {any[][]} */ ([
      [{ ...DRAFT, target: { ...TARGET, method: "ff" } }, "/target/method"],
      [
        { ...DRAFT, target: { ...TARGET, delete_branch: "yes" } },
        "/target/delete_branch",
      ],
      [
        { ...DRAFT, target: { ...TARGET, head_sha: "abc" } },
        "/target/head_sha",
      ],
      [
        {
          ...DRAFT,
          target: { repo: "example-org/app", number: 412, head_sha: H },
        },
        "/target/base",
      ],
      [{ ...DRAFT, content: "Merge it" }, "/content"],
    ]);
    for (const [draft, field] of cases) {
      failed(await plugin.actions.validate(draft, ctx), "invalid", field);
    }
    assert.equal(requests.length, 0);
  });

  test("plan:PR-MERGE-2 validate passes an open, clean PR whose checks and statuses passed, and sets method and delete_branch", async () => {
    const { plugin, ctx } = await started(GREEN);
    assert.deepEqual(await plugin.actions.validate(DRAFT, ctx), {
      ok: true,
      target: {
        ...TARGET,
        head: "feature/node22",
        method: "squash",
        delete_branch: false,
      },
    });
    const kept = {
      ...TARGET,
      head: "feature/node22",
      method: "rebase",
      delete_branch: true,
    };
    assert.deepEqual(
      await plugin.actions.validate({ ...DRAFT, target: kept }, ctx),
      { ok: true, target: kept },
    );
  });

  test("plan:PR-MERGE-HEAD validate sets head to the PR's own branch, refuses a forged head and sets none for a fork", async () => {
    const { plugin, ctx } = await started(GREEN);
    const ok = await plugin.actions.validate(
      { ...DRAFT, target: { ...TARGET, head: "feature/node22" } },
      ctx,
    );
    assert.equal(ok.ok, true);
    assert.equal(ok.target.head, "feature/node22");
    // An agent that names another branch, to borrow that branch's push, is refused.
    const forged = await plugin.actions.validate(
      { ...DRAFT, target: { ...TARGET, head: "iter/other" } },
      ctx,
    );
    failed(forged, "invalid", "/target/head");
    assert.match(forged.reason, /has head feature\/node22, not iter\/other/);
    // A pull request from a fork gets no head, and a head the agent gives is refused.
    const fork = pull({
      head: { ref: "feature/node22", sha: H, repo: { full_name: "fork/app" } },
    });
    const f = await started({ ...GREEN, [PULL]: fork });
    const plain = await f.plugin.actions.validate(DRAFT, f.ctx);
    assert.equal(plain.ok, true);
    assert.equal("head" in plain.target, false);
    failed(
      await f.plugin.actions.validate(
        { ...DRAFT, target: { ...TARGET, head: "feature/node22" } },
        f.ctx,
      ),
      "invalid",
      "/target/head",
    );
  });

  test("plan:PR-MERGE-3 validate refuses a missing, merged, closed or draft PR, another base and a moved head", async () => {
    const cases = /** @type {any[][]} */ ([
      [
        { status: 404, body: {} },
        "invalid",
        "/target/number",
        /was not found, or the token cannot see /,
      ],
      [
        pull({ merged: true, state: "closed" }),
        "conflict",
        undefined,
        /is merged/,
      ],
      [pull({ state: "closed" }), "conflict", undefined, /is not open/],
      [pull({ draft: true }), "conflict", undefined, /is a draft/],
      [
        pull({ base: { ref: "release" } }),
        "invalid",
        "/target/base",
        /into release, not main/,
      ],
      [
        pull({
          head: {
            ref: "feature/node22",
            sha: R,
            repo: { full_name: "example-org/app" },
          },
        }),
        "conflict",
        undefined,
        /new commits/,
      ],
    ]);
    for (const [reply, code, field, reason] of cases) {
      const { plugin, ctx } = await started({ ...GREEN, [PULL]: reply });
      const r = await plugin.actions.validate(DRAFT, ctx);
      failed(r, code, field);
      if (reason) assert.match(r.reason, reason);
    }
  });

  test("plan:PR-MERGE-4 validate: mergeability still computing is unavailable; a state other than clean is a conflict", async () => {
    for (const over of /** @type {any[]} */ ([
      { mergeable: null, mergeable_state: "unknown" },
      { mergeable: true, mergeable_state: "unknown" },
      { mergeable: null },
    ])) {
      const { plugin, ctx, requests } = await started({
        ...GREEN,
        [PULL]: pull(over),
      });
      const r = await plugin.actions.validate(DRAFT, ctx);
      failed(r, "unavailable");
      assert.match(r.reason, /try again/);
      assert.equal(requests.length, 1);
    }
    const cases = /** @type {any[][]} */ ([
      [
        { mergeable: false, mergeable_state: "dirty" },
        /conflicts with its base/,
      ],
      [{ mergeable_state: "behind" }, /behind its base/],
      [{ mergeable_state: "blocked" }, /branch protection/],
      [{ mergeable_state: "has_hooks" }, /merge state has_hooks, not clean/],
      [{ mergeable: false }, /cannot be merged/],
    ]);
    for (const [over, reason] of cases) {
      const { plugin, ctx } = await started({ ...GREEN, [PULL]: pull(over) });
      const r = await plugin.actions.validate(DRAFT, ctx);
      failed(r, "conflict");
      assert.match(r.reason, reason);
    }
  });

  test("plan:PR-MERGE-5 validate refuses unless every check run and commit status passed, naming those that did not, across pages", async () => {
    const cases = /** @type {any[][]} */ ([
      [
        runs([{ name: "unit", status: "in_progress", conclusion: null }]),
        statuses([]),
        /checks are still running: unit \(in_progress\)/,
      ],
      [
        runs([
          { name: "lint", status: "completed", conclusion: "success" },
          { name: "unit", status: "completed", conclusion: "failure" },
          { name: "e2e", status: "queued" },
        ]),
        statuses([]),
        /checks have not passed: unit \(failure\), e2e \(queued\)/,
      ],
      [
        runs([]),
        statuses([{ context: "dco", state: "pending" }]),
        /still running: dco \(pending\)/,
      ],
      [
        runs([{ name: "lint", status: "completed", conclusion: "cancelled" }]),
        statuses([{ context: "dco", state: "error" }]),
        /not passed: lint \(cancelled\), dco \(error\)/,
      ],
    ]);
    for (const [checkRuns, status, reason] of cases) {
      const { plugin, ctx } = await started({
        ...GREEN,
        [RUNS]: checkRuns,
        [STATUS]: status,
      });
      const r = await plugin.actions.validate(DRAFT, ctx);
      failed(r, "conflict");
      assert.match(r.reason, reason);
    }
    const passed = { name: "a", status: "completed", conclusion: "success" };
    const paged = await started({
      ...GREEN,
      [RUNS]: ok({ total_count: 101, check_runs: Array(100).fill(passed) }),
      [`${RUNS}&page=2`]: ok({
        total_count: 101,
        check_runs: [
          { name: "late", status: "completed", conclusion: "failure" },
        ],
      }),
    });
    const p = await paged.plugin.actions.validate(DRAFT, paged.ctx);
    failed(p, "conflict");
    assert.match(p.reason, /late \(failure\)/);
  });

  test("plan:PR-MERGE-6 preview names the method, the PR and the branches, and says whether the branch is deleted", async () => {
    const target = { ...TARGET, method: "squash", delete_branch: true };
    const { plugin, ctx } = await started({ [PULL]: pull() });
    assert.deepEqual(await plugin.actions.preview({ ...DRAFT, target }, ctx), {
      ok: true,
      preview: {
        title: "Squash-merge example-org/app#412: Use Node 22",
        target_label: "example-org/app#412: feature/node22 → main",
        url: "https://github.com/example-org/app/pull/412",
        lines: [
          "Use Node 22",
          "3 commits, 7 files changed",
          `Head ${H}`,
          "Deletes feature/node22 after the merge",
        ],
      },
    });
    const fork = await started({
      [PULL]: pull({
        head: {
          ref: "feature/node22",
          sha: H,
          repo: { full_name: "someone/app" },
        },
      }),
    });
    const f = await fork.plugin.actions.preview(
      { ...DRAFT, target: { ...target, method: "rebase" } },
      fork.ctx,
    );
    assert.equal(
      f.preview.title,
      "Rebase-merge example-org/app#412: Use Node 22",
    );
    assert.deepEqual(f.preview.warnings, [
      "feature/node22 is in another repository and is kept",
    ]);
  });

  test("plan:PR-MERGE-7 send merges at head_sha with the method, deletes a same-repository branch when asked, and returns the merge commit", async () => {
    const M = "c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00";
    const DEL = `DELETE ${API}/repos/example-org/app/git/refs/heads/feature/node22`;
    const draft = {
      id: "m1",
      ...DRAFT,
      target: { ...TARGET, method: "merge", delete_branch: true },
    };
    const { plugin, ctx, requests } = await started({
      [PULL]: pull(),
      [MERGE]: ok({
        sha: M,
        merged: true,
        message: "Pull Request successfully merged",
      }),
      [DEL]: { status: 204 },
    });
    assert.deepEqual(await plugin.actions.send(draft, ctx), {
      ok: true,
      url: `https://github.com/example-org/app/commit/${M}`,
      external_id: M,
    });
    assert.deepEqual(
      requests.map((q) => `${q.method} ${q.url}`),
      [PULL, MERGE, DEL],
    );
    assert.deepEqual(requests[1].body, { sha: H, merge_method: "merge" });

    // A fork's branch is never deleted; without delete_branch nothing is.
    for (const [over, target] of /** @type {any[]} */ ([
      [
        {
          head: {
            ref: "feature/node22",
            sha: H,
            repo: { full_name: "someone/app" },
          },
        },
        draft.target,
      ],
      [{}, TARGET],
    ])) {
      const s = await started({ [PULL]: pull(over), [MERGE]: ok({ sha: M }) });
      const r = await s.plugin.actions.send({ ...draft, target }, s.ctx);
      assert.equal(r.ok, true);
      assert.deepEqual(
        s.requests.map((q) => q.method),
        ["GET", "PUT"],
      );
      if (target === TARGET)
        assert.equal(s.requests[1].body.merge_method, "squash");
    }

    // A failed delete does not undo or fail the merge.
    const kept = await started({
      [PULL]: pull(),
      [MERGE]: ok({ sha: M }),
      [DEL]: { status: 422, body: {} },
    });
    assert.equal((await kept.plugin.actions.send(draft, kept.ctx)).ok, true);
  });

  test("plan:PR-MERGE-8 send returns an earlier merge at the same head as already_existed and maps refusals to conflict", async () => {
    const M = "c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00";
    const draft = { id: "m2", ...DRAFT };
    const done = await started({
      [PULL]: pull({ merged: true, state: "closed", merge_commit_sha: M }),
    });
    assert.deepEqual(await done.plugin.actions.send(draft, done.ctx), {
      ok: true,
      url: `https://github.com/example-org/app/commit/${M}`,
      external_id: M,
      already_existed: true,
    });
    assert.equal(done.requests.length, 1);

    const other = await started({
      [PULL]: pull({
        merged: true,
        state: "closed",
        head: {
          ref: "feature/node22",
          sha: R,
          repo: { full_name: "example-org/app" },
        },
      }),
    });
    failed(await other.plugin.actions.send(draft, other.ctx), "conflict");
    assert.equal(other.requests.length, 1);

    for (const [status, code] of /** @type {any[]} */ ([
      [405, "conflict"],
      [409, "conflict"],
      [422, "invalid"],
      [403, "unauthorized"],
    ])) {
      const s = await started({
        [PULL]: pull(),
        [MERGE]: { status: Number(status), body: {} },
      });
      failed(await s.plugin.actions.send(draft, s.ctx), String(code));
    }
  });
});

describe("CI-RERUN ci.rerun", () => {
  const RUN = `GET ${API}/repos/example-org/app/actions/runs/9001`;
  const RERUN = `POST ${API}/repos/example-org/app/actions/runs/9001/rerun-failed-jobs`;
  const TARGET = {
    repo: "example-org/app",
    run_id: 9001,
    branch: "feature/node22",
  };
  const DRAFT = {
    action: "ci.rerun",
    target: TARGET,
    content: "macOS unit job hung to its time limit",
  };
  /** A finished, failed run of the workflow "ci" on feature/node22. */
  const run = (/** @type {Record<string, any>} */ over = {}) =>
    ok({
      id: 9001,
      name: "ci",
      status: "completed",
      conclusion: "failure",
      head_branch: "feature/node22",
      head_sha: H,
      html_url: "https://github.com/example-org/app/actions/runs/9001",
      ...over,
    });

  test("plan:CI-RERUN-1 actions.list declares ci.rerun; a bad run_id, branch or content is invalid before any request", async () => {
    const { plugin, ctx, requests } = await started();
    const r = await plugin.actions.list({}, ctx);
    const def = r.actions.find((/** @type {any} */ a) => a.name === "ci.rerun");
    assert.deepEqual(def.target_schema.required, ["repo", "run_id", "branch"]);
    assert.equal(def.target_schema.properties.run_id.type, "integer");
    const cases = /** @type {any[][]} */ ([
      [{ ...DRAFT, target: { ...TARGET, run_id: "9001" } }, "/target/run_id"],
      [{ ...DRAFT, target: { ...TARGET, run_id: 0 } }, "/target/run_id"],
      [
        { ...DRAFT, target: { repo: TARGET.repo, run_id: 9001 } },
        "/target/branch",
      ],
      [{ ...DRAFT, target: { ...TARGET, branch: "a b" } }, "/target/branch"],
      [{ ...DRAFT, target: { ...TARGET, extra: 1 } }, "/target/extra"],
      [{ ...DRAFT, content: "" }, "/content"],
      [{ ...DRAFT, content: "two\nlines" }, "/content"],
      [{ ...DRAFT, content: "x".repeat(201) }, "/content"],
    ]);
    for (const [draft, field] of cases) {
      failed(await plugin.actions.validate(draft, ctx), "invalid", field);
    }
    assert.equal(requests.length, 0);
  });

  test("plan:CI-RERUN-2 validate passes a finished run that did not succeed, on the named branch", async () => {
    for (const conclusion of ["failure", "cancelled", "timed_out"]) {
      const { plugin, ctx, requests } = await started({
        [RUN]: run({ conclusion }),
      });
      assert.deepEqual(await plugin.actions.validate(DRAFT, ctx), {
        ok: true,
        target: TARGET,
      });
      assert.deepEqual(
        requests.map((q) => `${q.method} ${q.url}`),
        [RUN],
      );
    }
  });

  test("plan:CI-RERUN-3 validate refuses a missing run, another branch, an unfinished run and a successful run", async () => {
    const cases = /** @type {any[][]} */ ([
      [
        { status: 404, body: {} },
        "invalid",
        "/target/run_id",
        /was not found, or the token cannot see example-org\/app/,
      ],
      [
        run({ head_branch: "main" }),
        "invalid",
        "/target/branch",
        /is on main, not feature\/node22/,
      ],
      [
        run({ status: "in_progress", conclusion: null }),
        "conflict",
        undefined,
        /has not finished \(in_progress\)/,
      ],
      [
        run({ status: "queued", conclusion: null }),
        "conflict",
        undefined,
        /has not finished \(queued\)/,
      ],
      [
        run({ conclusion: "success" }),
        "conflict",
        undefined,
        /succeeded; there is nothing to rerun/,
      ],
    ]);
    for (const [reply, code, field, reason] of cases) {
      const { plugin, ctx } = await started({ [RUN]: reply });
      const r = await plugin.actions.validate(DRAFT, ctx);
      failed(r, code, field);
      assert.match(r.reason, reason);
    }
  });

  test("plan:CI-RERUN-4 preview names the run, the branch and the reason", async () => {
    const { plugin, ctx } = await started({ [RUN]: run() });
    assert.deepEqual(await plugin.actions.preview(DRAFT, ctx), {
      ok: true,
      preview: {
        title:
          "Rerun failed jobs of example-org/app run 9001 on feature/node22",
        target_label: "example-org/app: feature/node22",
        url: "https://github.com/example-org/app/actions/runs/9001",
        lines: [
          "macOS unit job hung to its time limit",
          "ci: failure",
          `Head ${H}`,
        ],
      },
    });
  });

  test("plan:CI-RERUN-5 send posts rerun-failed-jobs with no body and returns the run URL, whether GitHub answers with an empty or a JSON body", async () => {
    for (const reply of /** @type {any[]} */ ([
      { status: 201, body: {} },
      { status: 201 },
    ])) {
      const { plugin, ctx, requests } = await started({ [RERUN]: reply });
      assert.deepEqual(await plugin.actions.send({ id: "r1", ...DRAFT }, ctx), {
        ok: true,
        url: "https://github.com/example-org/app/actions/runs/9001",
        external_id: "9001",
      });
      assert.equal(requests.length, 1);
      assert.equal(requests[0].body, undefined);
      assert.equal(requests[0].headers.authorization, `Bearer ${TOKEN}`);
    }
  });

  test("plan:CI-RERUN-6 send maps GitHub's refusals: 403 unauthorized, 404 and 422 invalid, 409 conflict", async () => {
    for (const [status, code] of /** @type {any[][]} */ ([
      [403, "unauthorized"],
      [404, "invalid"],
      [422, "invalid"],
      [409, "conflict"],
    ])) {
      const { plugin, ctx } = await started({ [RERUN]: { status, body: {} } });
      failed(await plugin.actions.send({ id: "r2", ...DRAFT }, ctx), code);
    }
  });
});

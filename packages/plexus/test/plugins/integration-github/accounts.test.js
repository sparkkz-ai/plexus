// GH-ACCOUNTS: integration-github `accounts` (plugin/integration.md 5 and
// 5.1): a token and login per repository owner, for init, refs.get, actions,
// push and poll, driven through a fake ctx.
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, test } from "node:test";
import { createPlugin } from "../../../plugins/integration-github/src/plugin.js";
import { compileCustomSchema } from "../../../src/core/schemas/index.js";

const API = "https://api.github.com";
const T1 = "github-fake-token-a001";
const T2 = "github-fake-token-a002";
const SECRETS = { github_token: T1, github_token_2: T2 };
const ACCOUNTS = [
  { me: "octo-me", owners: ["example-org"], token_secret: "github_token" },
  { me: "octo-work", owners: ["work-*"], token_secret: "github_token_2" },
];
const CONFIG = { accounts: ACCOUNTS };
const SINCE = "2026-11-29T09:00:00Z";
const CUTOFF = "2026-11-29T08:58:00Z";
const CURSOR = JSON.stringify({ since: SINCE });
const DATE = "Sun, 29 Nov 2026 09:15:00 GMT";
const WT = "/w/work-app";
const H = "3f9c2a1e5b7d6c4f8a3b2c1d0e9f8a7b6c5d4e3f";

/**
 * @typedef {{status: number, body?: any, headers?: Record<string, string>} | Error} Reply
 */

/**
 * A fake ctx: HTTP replies are keyed "METHOD url" or "METHOD url @token" (a
 * reply only for that bearer token); commands are keyed by argv joined by
 * spaces. Every request is recorded with its token.
 * @param {Record<string, Reply>} routes
 * @param {Record<string, {exit?: number, stdout?: string, stderr?: string}>} [commands]
 */
function fakeCtx(routes, commands = {}) {
  /** @type {{key: string, token: string}[]} */
  const requests = [];
  /** @type {{argv: string[], options: any}[]} */
  const runs = [];
  /** @type {{msg: string, fields: any}[]} */
  const warnings = [];
  const ctx = {
    log: {
      info() {},
      /** @param {string} msg @param {any} fields */
      warn(msg, fields) {
        warnings.push({ msg, fields });
      },
      error() {},
    },
    /** @param {string} url @param {any} [options] */
    async http(url, options = {}) {
      const method = (options.method ?? "GET").toUpperCase();
      const token = String(options.headers?.authorization ?? "").replace(
        /^Bearer /,
        "",
      );
      const key = `${method} ${url}`;
      requests.push({ key, token });
      const reply = routes[`${key} @${token}`] ?? routes[key];
      if (!reply) throw new Error(`unexpected ${key} with ${token}`);
      if (reply instanceof Error) throw reply;
      return {
        status: reply.status,
        ok: reply.status >= 200 && reply.status < 300,
        headers: new Headers(reply.headers ?? {}),
        async json() {
          return structuredClone(reply.body);
        },
      };
    },
    /** @param {string[]} argv @param {any} [options] */
    async exec(argv, options = {}) {
      runs.push({ argv: [...argv], options });
      const run = commands[argv.join(" ")];
      if (!run) throw new Error(`unexpected command ${argv.join(" ")}`);
      return {
        exit: run.exit ?? 0,
        stdout: run.stdout ?? "",
        stderr: run.stderr ?? "",
      };
    },
  };
  return { ctx: /** @type {any} */ (ctx), requests, runs, warnings };
}

const USERS = {
  [`GET ${API}/user @${T1}`]: { status: 200, body: { login: "octo-me" } },
  [`GET ${API}/user @${T2}`]: { status: 200, body: { login: "Octo-Work" } },
};

/**
 * @param {Record<string, Reply>} routes
 * @param {Record<string, any>} [config]
 * @param {Record<string, any>} [commands]
 */
async function started(routes = {}, config = CONFIG, commands = {}) {
  const f = fakeCtx({ ...USERS, ...routes }, commands);
  const plugin = createPlugin({
    now: () => Date.parse("2026-11-29T09:30:00Z"),
  });
  const init = await plugin.init({ config, secrets: SECRETS }, f.ctx);
  assert.deepEqual(init, { ok: true });
  f.requests.length = 0;
  return { plugin, ...f };
}

const ok = (/** @type {any} */ body) => ({ status: 200, body });

/** @param {string} repo @param {number} n @param {any} [over] */
const pull = (repo, n, over = {}) => ({
  number: n,
  title: `PR ${n}`,
  state: "open",
  draft: false,
  merged: false,
  html_url: `https://github.com/${repo}/pull/${n}`,
  user: { login: "someone" },
  requested_reviewers: [],
  head: { sha: "abc1" },
  ...over,
});

/** @param {string} repo @param {number} n */
function pullRoutes(repo, n, /** @type {any} */ over = {}) {
  return {
    [`GET ${API}/repos/${repo}/pulls/${n}`]: ok(pull(repo, n, over)),
    [`GET ${API}/repos/${repo}/pulls/${n}/reviews?per_page=100`]: ok([]),
    [`GET ${API}/repos/${repo}/commits/abc1/check-runs?per_page=100`]: ok({
      total_count: 0,
      check_runs: [],
    }),
  };
}

/** @param {string} q */
const search = (q) =>
  `GET ${API}/search/issues?q=${encodeURIComponent(q)}&sort=updated&order=desc&per_page=100`;

/** @param {string} repo @param {number} n @param {any} [over] */
const item = (repo, n, over = {}) => ({
  number: n,
  title: `Item ${n}`,
  html_url: `https://github.com/${repo}/pull/${n}`,
  repository_url: `${API}/repos/${repo}`,
  state: "open",
  user: { login: over.user ?? "someone" },
  created_at: "2026-11-01T08:00:00Z",
  updated_at: over.updated ?? "2026-11-29T08:00:00Z",
  pull_request: { merged_at: null },
});

/** @param {any[]} items */
const found = (items) => ({
  status: 200,
  body: { total_count: items.length, incomplete_results: false, items },
  headers: { date: DATE },
});

/** @param {string} who @param {string} scope */
const setSearches = (who, scope) => ({
  review: search(`is:pr is:open review-requested:${who}${scope}`),
  assigned: search(`is:issue is:open assignee:${who}${scope}`),
  author: search(`is:pr author:${who} updated:>=${CUTOFF}${scope}`),
});

describe("GH-ACCOUNTS config schema", () => {
  const schema = JSON.parse(
    fs.readFileSync(
      new URL(
        "../../../plugins/integration-github/config.schema.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const check = compileCustomSchema(schema);

  test("GH-ACCOUNTS-01 the schema takes me or accounts, not both and not neither", () => {
    assert.equal(check({ me: "octo-me" }).ok, true);
    assert.equal(check(CONFIG).ok, true);
    assert.equal(check({ me: "octo-me", accounts: ACCOUNTS }).ok, false);
    assert.equal(check({ repos: ["example-org/app"] }).ok, false);
  });

  test("GH-ACCOUNTS-02 token_secret names one of the declared token slots", () => {
    const bad = [{ me: "octo-me", token_secret: "other_token" }];
    assert.equal(check({ accounts: bad }).ok, false);
    const slot = schema.properties.accounts.items.properties.token_secret;
    assert.equal(slot["x-secret-name"], true);
    assert.deepEqual(slot.enum, [
      "github_token",
      "github_token_2",
      "github_token_3",
    ]);
  });
});

describe("GH-ACCOUNTS named tokens", () => {
  test("GH-ACCOUNTS-20 token names a stored token, in both forms, with no limit on accounts", async () => {
    const names = ["one", "two", "three", "four"];
    const config = {
      accounts: names.map((n) => ({ me: `octo-${n}`, owners: [n], token: n })),
    };
    const schema = JSON.parse(
      fs.readFileSync(
        new URL(
          "../../../plugins/integration-github/config.schema.json",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    assert.equal(compileCustomSchema(schema)(config).ok, true);
    const secrets = Object.fromEntries(
      names.map((n) => [`github_token_${n}`, `github-fake-token-${n}`]),
    );
    const f = fakeCtx(
      Object.fromEntries(
        names.map((n) => [
          `GET ${API}/user @github-fake-token-${n}`,
          { status: 200, body: { login: `octo-${n}` } },
        ]),
      ),
    );
    const plugin = createPlugin({ now: () => 0 });
    assert.deepEqual(await plugin.init({ config, secrets }, f.ctx), {
      ok: true,
    });
    const single = await createPlugin({ now: () => 0 }).init(
      { config: { me: "octo-one", token: "one" }, secrets },
      f.ctx,
    );
    assert.deepEqual(single, { ok: true });
    const missing = await plugin.init({ config, secrets: {} }, f.ctx);
    assert.equal(missing.reason, "the secret github_token_one is not set");
  });

  test("GH-ACCOUNTS-21 owners takes a repository, and the first account that matches is used", async () => {
    const config = {
      accounts: [
        {
          me: "octo-work",
          owners: ["example-org/Secret-*"],
          token_secret: "github_token_2",
        },
        {
          me: "octo-me",
          owners: ["example-org"],
          token_secret: "github_token",
        },
      ],
    };
    const { plugin, ctx, requests } = await started(
      {
        ...pullRoutes("example-org/secret-app", 1),
        ...pullRoutes("example-org/app", 2),
      },
      config,
    );
    const ref = (/** @type {string} */ id) => ({
      system: "github",
      kind: "pr",
      id,
    });
    await plugin.refs.get(
      { refs: [ref("example-org/secret-app#1"), ref("example-org/app#2")] },
      ctx,
    );
    assert.ok(requests.length >= 2);
    for (const q of requests) {
      assert.equal(q.token, q.key.includes("/secret-app/") ? T2 : T1, q.key);
    }
  });
});

describe("GH-ACCOUNTS init", () => {
  test("GH-ACCOUNTS-03 init checks each account's token with GET /user", async () => {
    const f = fakeCtx(USERS);
    const plugin = createPlugin({ now: () => 0 });
    const r = await plugin.init({ config: CONFIG, secrets: SECRETS }, f.ctx);
    assert.deepEqual(r, { ok: true });
    assert.deepEqual(f.requests, [
      { key: `GET ${API}/user`, token: T1 },
      { key: `GET ${API}/user`, token: T2 },
    ]);
  });

  test("GH-ACCOUNTS-04 init without an account's secret gives unauthorized naming it", async () => {
    const f = fakeCtx(USERS);
    const r = await createPlugin({ now: () => 0 }).init(
      { config: CONFIG, secrets: { github_token: T1 } },
      f.ctx,
    );
    assert.equal(r.ok, false);
    assert.equal(r.code, "unauthorized");
    assert.match(String(r.reason), /github_token_2/);
    assert.equal(f.requests.length, 0);
  });

  test("GH-ACCOUNTS-05 init gives invalid when a token's login is not the account's me", async () => {
    const f = fakeCtx({
      ...USERS,
      [`GET ${API}/user @${T2}`]: ok({ login: "someone-else" }),
    });
    const r = await createPlugin({ now: () => 0 }).init(
      { config: CONFIG, secrets: SECRETS },
      f.ctx,
    );
    assert.equal(r.ok, false);
    assert.equal(r.code, "invalid");
    assert.equal(r.field, "/config/accounts/1/me");
  });

  test("GH-ACCOUNTS-06 the single form does not compare the login with me", async () => {
    const f = fakeCtx({ [`GET ${API}/user`]: ok({ login: "someone-else" }) });
    const r = await createPlugin({ now: () => 0 }).init(
      { config: { me: "octo-me" }, secrets: { github_token: T1 } },
      f.ctx,
    );
    assert.deepEqual(r, { ok: true });
  });
});

describe("GH-ACCOUNTS refs.get and actions", () => {
  test("GH-ACCOUNTS-07 refs.get uses the owner's account token and me; an unmatched owner uses the first", async () => {
    const { plugin, ctx, requests } = await started({
      ...pullRoutes("Work-Lab/app", 5, {
        requested_reviewers: [{ login: "octo-work" }],
      }),
      ...pullRoutes("other-org/x", 6),
    });
    const r = await plugin.refs.get(
      {
        refs: [
          { system: "github", kind: "pr", id: "Work-Lab/app#5" },
          { system: "github", kind: "pr", id: "other-org/x#6" },
        ],
      },
      ctx,
    );
    assert.equal(r.ok, true);
    assert.deepEqual(r.items[0].attention, { reason: "review requested" });
    assert.equal(r.items[1].attention, undefined);
    for (const q of requests) {
      const work = q.key.includes("/repos/Work-Lab/");
      assert.equal(q.token, work ? T2 : T1, q.key);
    }
  });

  test("GH-ACCOUNTS-08 an action validates and sends with the target repo's account token", async () => {
    const { plugin, ctx, requests } = await started({
      [`GET ${API}/repos/work-lab/app/issues/9`]: ok({ number: 9 }),
      [`POST ${API}/repos/work-lab/app/issues/9/comments`]: {
        status: 201,
        body: { id: 1, html_url: "https://github.com/work-lab/app/issues/9" },
      },
    });
    const draft = {
      action: "comment",
      target: { repo: "work-lab/app", number: 9 },
      content: "Done.",
    };
    assert.equal((await plugin.actions.validate(draft, ctx)).ok, true);
    assert.equal((await plugin.actions.send(draft, ctx)).ok, true);
    assert.deepEqual(
      requests.map((q) => q.token),
      [T2, T2],
    );
  });

  test("GH-ACCOUNTS-09 push authenticates git with the target repo's account token", async () => {
    const git = (/** @type {string[]} */ ...a) =>
      ["git", "-C", WT, ...a].join(" ");
    const { plugin, ctx, runs } = await started({}, CONFIG, {
      [git(
        "push",
        "https://github.com/work-lab/app.git",
        `${H}:refs/heads/feature/x`,
      )]: { exit: 0 },
    });
    const r = await plugin.actions.send(
      {
        action: "push",
        target: {
          repo: "work-lab/app",
          branch: "feature/x",
          worktree: WT,
          head: H,
        },
        content: "",
      },
      ctx,
    );
    assert.equal(r.ok, true);
    const basic = Buffer.from(`x-access-token:${T2}`).toString("base64");
    assert.equal(
      runs[0].options.env.GIT_CONFIG_VALUE_0,
      `Authorization: Basic ${basic}`,
    );
  });
});

describe("GH-ACCOUNTS poll", () => {
  const REPOS = ["example-org/app", "work-lab/svc"];
  const POLL_CONFIG = { ...CONFIG, repos: REPOS, watch: ["review_requested"] };
  const one = setSearches("octo-me", " repo:example-org/app");
  const two = setSearches("octo-work", " repo:work-lab/svc");

  test("GH-ACCOUNTS-10 poll searches per account with its me, token and repos, and merges the sets", async () => {
    const { plugin, ctx, requests } = await started({
      [one.review]: found([item("example-org/app", 1)]),
      [two.review]: found([item("work-lab/svc", 2)]),
    });
    const r = await plugin.poll(
      { config: POLL_CONFIG, cursor: null, jobs: [] },
      ctx,
    );
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.sets, {
      review_requested: ["example-org/app#1", "work-lab/svc#2"],
    });
    assert.deepEqual(requests, [
      { key: one.review, token: T1 },
      { key: two.review, token: T2 },
    ]);
  });

  test("GH-ACCOUNTS-11 with repos set, an account that covers none of them is not searched", async () => {
    const { plugin, ctx, requests } = await started({
      [one.review]: found([item("example-org/app", 1)]),
    });
    const r = await plugin.poll(
      {
        config: { ...POLL_CONFIG, repos: ["example-org/app"] },
        cursor: null,
        jobs: [],
      },
      ctx,
    );
    assert.equal(r.ok, true);
    assert.deepEqual(r.sets, { review_requested: ["example-org/app#1"] });
    assert.deepEqual(
      requests.map((q) => q.key),
      [one.review],
    );
  });

  test("GH-ACCOUNTS-12 without repos, an item found by two accounts is one item", async () => {
    const { plugin, ctx } = await started({
      [search("is:pr is:open review-requested:octo-me")]: found([
        item("example-org/app", 1),
      ]),
      [search("is:pr is:open review-requested:octo-work")]: found([
        item("example-org/app", 1),
        item("work-lab/svc", 2),
      ]),
    });
    const r = await plugin.poll(
      {
        config: { ...CONFIG, watch: ["review_requested"] },
        cursor: null,
        jobs: [],
      },
      ctx,
    );
    assert.equal(r.ok, true);
    assert.deepEqual(
      r.items.map((/** @type {any} */ i) => i.key),
      ["example-org/app#1", "work-lab/svc#2"],
    );
    assert.deepEqual(r.sets.review_requested, [
      "example-org/app#1",
      "work-lab/svc#2",
    ]);
  });

  test("GH-ACCOUNTS-13 an account whose search fails is skipped: no sets, a warning, the others' items count", async () => {
    const { plugin, ctx, warnings } = await started({
      [one.review]: found([item("example-org/app", 1)]),
      [two.review]: { status: 401, body: { message: "Bad credentials" } },
    });
    const r = await plugin.poll(
      { config: POLL_CONFIG, cursor: null, jobs: [] },
      ctx,
    );
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.sets, {});
    assert.deepEqual(
      r.items.map((/** @type {any} */ i) => i.key),
      ["example-org/app#1"],
    );
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].fields.secret, "github_token_2");
  });

  test("GH-ACCOUNTS-14 when every account's search fails, the poll fails", async () => {
    const { plugin, ctx } = await started({
      [one.review]: { status: 401, body: {} },
      [two.review]: { status: 401, body: {} },
    });
    const r = await plugin.poll(
      { config: POLL_CONFIG, cursor: null, jobs: [] },
      ctx,
    );
    assert.equal(r.ok, false);
    assert.equal(r.code, "unauthorized");
  });

  test("GH-ACCOUNTS-15 events and tracked refs use the owner's account and me", async () => {
    const tl = (/** @type {string} */ repo, /** @type {number} */ n) =>
      `GET ${API}/repos/${repo}/issues/${n}/timeline?per_page=100`;
    const { plugin, ctx, requests } = await started({
      [one.review]: found([]),
      [one.author]: found([]),
      [two.review]: found([]),
      [two.author]: found([
        item("work-lab/svc", 2, { user: "octo-work", updated: SINCE }),
      ]),
      [tl("work-lab/svc", 2)]: ok([
        {
          event: "commented",
          user: { login: "octo-work" },
          created_at: "2026-11-29T09:05:00Z",
        },
        {
          event: "commented",
          user: { login: "ann" },
          created_at: "2026-11-29T09:01:00Z",
        },
      ]),
      [`GET ${API}/repos/work-lab/svc/pulls/2`]: ok(pull("work-lab/svc", 2)),
      [`GET ${API}/repos/work-lab/svc/commits/abc1/check-runs?per_page=100`]:
        ok({ total_count: 0, check_runs: [] }),
      [`GET ${API}/repos/work-lab/svc/issues/7`]: ok({
        ...item("work-lab/svc", 7, { updated: SINCE }),
      }),
      [tl("work-lab/svc", 7)]: ok([]),
    });
    const r = await plugin.poll(
      {
        config: { ...POLL_CONFIG, watch: ["review_requested", "own_prs"] },
        cursor: CURSOR,
        jobs: [
          {
            id: "job-1",
            status: "active",
            refs: [
              {
                system: "github",
                kind: "pr",
                id: "work-lab/svc#7",
                role: "tracked",
              },
            ],
          },
        ],
      },
      ctx,
    );
    assert.equal(r.ok, true, JSON.stringify(r));
    const pr2 = r.items.find(
      (/** @type {any} */ i) => i.key === "work-lab/svc#2",
    );
    // octo-work's own later comment is left out; ann's is the event.
    assert.deepEqual(pr2.event, {
      type: "commented",
      text: "ann commented",
      by: "ann",
    });
    assert.ok(
      r.items.some((/** @type {any} */ i) => i.key === "work-lab/svc#7"),
    );
    for (const q of requests) {
      if (q.key.includes("/repos/work-lab/")) assert.equal(q.token, T2, q.key);
    }
  });
});

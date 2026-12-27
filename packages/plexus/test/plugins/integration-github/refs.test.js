// IG-1a: integration-github refs and init (plugin/integration.md 1, 2, 5),
// driven through a fake ctx.http and the injected clock.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createPlugin } from "../../../plugins/integration-github/src/plugin.js";
import { createClock } from "../../helpers/index.js";

const API = "https://api.github.com";
const CONFIG = { me: "octo-me", repos: ["example-org/app"] };
const SECRETS = { github_token: "github-fake-token-0001" };
const TEN_MINUTES = 10 * 60 * 1000;

/**
 * @typedef {{status: number, body?: any, headers?: Record<string, string>} | Error} Reply
 */

/**
 * A fake ctx.http: replies are queued per "METHOD url"; the last reply for a
 * key repeats. Every request is recorded.
 * @param {Record<string, Reply | Reply[]>} routes
 */
function fakeCtx(routes) {
  /** @type {Map<string, Reply[]>} */
  const queues = new Map(
    Object.entries(routes).map(([k, v]) => [
      k,
      Array.isArray(v) ? [...v] : [v],
    ]),
  );
  /** @type {{method: string, url: string, headers: any}[]} */
  const requests = [];
  const ctx = {
    log: { info() {}, warn() {}, error() {} },
    /** @param {string} url @param {any} [options] */
    async http(url, options = {}) {
      const method = (options.method ?? "GET").toUpperCase();
      requests.push({ method, url, headers: options.headers });
      const queue = queues.get(`${method} ${url}`);
      if (!queue?.length) throw new Error(`unexpected ${method} ${url}`);
      const reply = queue.length > 1 ? queue.shift() : queue[0];
      if (reply instanceof Error) throw reply;
      const r =
        /** @type {{status: number, body?: any, headers?: Record<string, string>}} */ (
          reply
        );
      return {
        status: r.status,
        ok: r.status >= 200 && r.status < 300,
        headers: new Headers(r.headers ?? {}),
        async json() {
          return structuredClone(r.body);
        },
        async text() {
          return JSON.stringify(r.body);
        },
      };
    },
    async exec() {
      throw new Error("no commands expected");
    },
  };
  return { ctx, requests };
}

const USER = { status: 200, body: { login: "octo-me" } };

/** @param {Record<string, Reply | Reply[]>} routes */
async function started(routes, clock = createClock("2026-11-01T10:00:00Z")) {
  const { ctx, requests } = fakeCtx({ [`GET ${API}/user`]: USER, ...routes });
  const plugin = createPlugin({ now: () => clock.nowMs() });
  const init = await plugin.init(
    { config: CONFIG, secrets: SECRETS },
    /** @type {any} */ (ctx),
  );
  assert.deepEqual(init, { ok: true });
  requests.length = 0;
  return { plugin, ctx: /** @type {any} */ (ctx), requests, clock };
}

/** @param {string} id @param {string} [kind] */
const ref = (id, kind = "pr") => ({ system: "github", kind, id });

/** @param {any} over */
const pull = (over = {}) => ({
  number: 412,
  title: "Use Node 22",
  state: "open",
  draft: false,
  merged: false,
  merged_at: null,
  html_url: "https://github.com/example-org/app/pull/412",
  user: { login: "someone" },
  requested_reviewers: [],
  head: { sha: "3f9c2a1e", ref: "iter/node22" },
  ...over,
});

/** @param {string} repo @param {number} n */
const pullsUrl = (repo, n) => `GET ${API}/repos/${repo}/pulls/${n}`;
/** @param {string} repo @param {number} n */
const reviewsUrl = (repo, n) =>
  `GET ${API}/repos/${repo}/pulls/${n}/reviews?per_page=100`;
/** @param {string} repo @param {string} sha */
const checksUrl = (repo, sha) =>
  `GET ${API}/repos/${repo}/commits/${sha}/check-runs?per_page=100`;
/** @param {string} repo @param {number} n */
const issuesUrl = (repo, n) => `GET ${API}/repos/${repo}/issues/${n}`;

/** @param {any[]} runs */
const checks = (runs) => ({
  status: 200,
  body: { total_count: runs.length, check_runs: runs },
});

describe("IG-1a init", () => {
  test("IG-1a init checks the token with GET /user", async () => {
    const { ctx, requests } = fakeCtx({ [`GET ${API}/user`]: USER });
    const plugin = createPlugin({ now: () => 0 });
    const r = await plugin.init({ config: CONFIG, secrets: SECRETS }, ctx);
    assert.deepEqual(r, { ok: true });
    assert.deepEqual(
      requests.map((q) => `${q.method} ${q.url}`),
      [`GET ${API}/user`],
    );
    assert.equal(
      new Headers(requests[0].headers).get("authorization"),
      `Bearer ${SECRETS.github_token}`,
    );
  });

  test("IG-1a init uses api_url without a trailing slash", async () => {
    const { ctx, requests } = fakeCtx({
      "GET https://ghe.example.test/api/v3/user": USER,
    });
    const plugin = createPlugin({ now: () => 0 });
    const r = await plugin.init(
      {
        config: { ...CONFIG, api_url: "https://ghe.example.test/api/v3/" },
        secrets: SECRETS,
      },
      ctx,
    );
    assert.deepEqual(r, { ok: true });
    assert.equal(requests[0].url, "https://ghe.example.test/api/v3/user");
  });

  test("IG-1a init gives unauthorized for a 401", async () => {
    const { ctx } = fakeCtx({
      [`GET ${API}/user`]: {
        status: 401,
        body: { message: "Bad credentials" },
      },
    });
    const r = await createPlugin({ now: () => 0 }).init(
      { config: CONFIG, secrets: SECRETS },
      ctx,
    );
    assert.equal(r.ok, false);
    assert.equal(r.code, "unauthorized");
  });

  test("IG-1a init stays ready when GitHub cannot be reached", async () => {
    const { ctx } = fakeCtx({ [`GET ${API}/user`]: new Error("ECONNREFUSED") });
    const r = await createPlugin({ now: () => 0 }).init(
      { config: CONFIG, secrets: SECRETS },
      ctx,
    );
    assert.deepEqual(r, { ok: true });
  });

  test("IG-1a init without the github_token secret gives unauthorized", async () => {
    const { ctx, requests } = fakeCtx({});
    const r = await createPlugin({ now: () => 0 }).init(
      { config: CONFIG, secrets: {} },
      ctx,
    );
    assert.equal(r.code, "unauthorized");
    assert.equal(requests.length, 0);
  });
});

describe("IG-1a refs.parse", () => {
  /** @param {string} text */
  async function parse(text) {
    const { plugin, ctx, requests } = await started({});
    const r = await plugin.refs.parse({ text }, ctx);
    assert.equal(requests.length, 0, "parse makes no request");
    return r;
  }

  test("IG-1a refs.parse reads the short form and both URL forms", async () => {
    const r = await parse(
      "See example-org/app#412, https://github.com/example-org/app/issues/7 and https://github.com/example-org/tools/pull/3/files",
    );
    assert.deepEqual(r, {
      ok: true,
      refs: [
        ref("example-org/app#412"),
        ref("example-org/app#7", "issue"),
        ref("example-org/tools#3"),
      ],
    });
  });

  test("IG-1a refs.parse gives one ref for texts naming the same object", async () => {
    const r = await parse(
      "See example-org/app#412 and https://github.com/example-org/app/pull/412 and Example-Org/App#412",
    );
    assert.deepEqual(r.refs, [ref("example-org/app#412")]);
  });

  test("IG-1a refs.parse takes the kind from a URL naming the same number", async () => {
    const r = await parse(
      "example-org/app#7 is https://github.com/example-org/app/issues/7",
    );
    assert.deepEqual(r.refs, [ref("example-org/app#7", "issue")]);
  });

  test("IG-1a refs.parse ignores text that is not a ref", async () => {
    const r = await parse(
      "a/b/c#4, path/to#, #12, x/y#0, https://gitlab.com/o/r/pull/5, see/also#",
    );
    assert.deepEqual(r, { ok: true, refs: [] });
  });

  test("IG-1a refs.parse returns at most 100 refs", async () => {
    const text = Array.from({ length: 130 }, (_, i) => `o/r#${i + 1}`).join(
      " ",
    );
    const r = await parse(text);
    assert.equal(r.refs.length, 100);
    assert.deepEqual(r.refs[99], ref("o/r#100"));
  });

  test("IG-1a refs.parse gives invalid for text that is not a string", async () => {
    const { plugin, ctx } = await started({});
    const r = await plugin.refs.parse({ text: 12 }, ctx);
    assert.equal(r.ok, false);
    assert.equal(r.code, "invalid");
    assert.equal(r.field, "/text");
  });
});

describe("IG-1a refs.get", () => {
  test("IG-1a refs.get maps an open PR with reviews to active and review requested", async () => {
    const { plugin, ctx } = await started({
      [pullsUrl("example-org/app", 412)]: {
        status: 200,
        body: pull({ requested_reviewers: [{ login: "Octo-Me" }] }),
      },
      [reviewsUrl("example-org/app", 412)]: {
        status: 200,
        body: [{ user: { login: "ann" }, state: "COMMENTED" }],
      },
      [checksUrl("example-org/app", "3f9c2a1e")]: checks([
        { status: "completed", conclusion: "success" },
      ]),
    });
    const r = await plugin.refs.get(
      { refs: [ref("example-org/app#412")] },
      ctx,
    );
    assert.deepEqual(r, {
      ok: true,
      items: [
        {
          ref: ref("example-org/app#412"),
          ok: true,
          title: "Use Node 22",
          state: "active",
          state_label: "open",
          url: "https://github.com/example-org/app/pull/412",
          attention: { reason: "review requested" },
          detail: {
            checks: "passing",
            branch: "iter/node22",
            head_sha: "3f9c2a1e",
            mergeable: "unknown",
          },
        },
      ],
    });
  });

  test("IG-1a refs.get maps an open PR with running checks to active", async () => {
    const { plugin, ctx } = await started({
      [pullsUrl("example-org/app", 412)]: { status: 200, body: pull() },
      [reviewsUrl("example-org/app", 412)]: { status: 200, body: [] },
      [checksUrl("example-org/app", "3f9c2a1e")]: checks([
        { status: "in_progress", conclusion: null },
      ]),
    });
    const r = await plugin.refs.get(
      { refs: [ref("example-org/app#412")] },
      ctx,
    );
    assert.equal(r.items[0].state, "active");
    assert.equal(r.items[0].attention, undefined);
  });

  test("iter:ref-pr-checks-1 refs.get summarises check runs of the head commit", async () => {
    /** @type {[string, any[]][]} */
    const cases = [
      ["none", []],
      [
        "passing",
        [
          { status: "completed", conclusion: "success" },
          { status: "completed", conclusion: "neutral" },
          { status: "completed", conclusion: "skipped" },
        ],
      ],
      [
        "running",
        [
          { status: "completed", conclusion: "success" },
          { status: "queued", conclusion: null },
        ],
      ],
      [
        "failing",
        [
          { status: "completed", conclusion: "success" },
          { status: "completed", conclusion: "failure" },
        ],
      ],
      ["failing", [{ status: "completed", conclusion: "timed_out" }]],
      ["failing", [{ status: "completed", conclusion: "cancelled" }]],
      ["failing", [{ status: "completed", conclusion: "action_required" }]],
      [
        "failing",
        [
          { status: "in_progress", conclusion: null },
          { status: "completed", conclusion: "failure" },
        ],
      ],
    ];
    for (const [want, runs] of cases) {
      const { plugin, ctx } = await started({
        [pullsUrl("example-org/app", 412)]: { status: 200, body: pull() },
        [reviewsUrl("example-org/app", 412)]: { status: 200, body: [] },
        [checksUrl("example-org/app", "3f9c2a1e")]: checks(runs),
      });
      const r = await plugin.refs.get(
        { refs: [ref("example-org/app#412")] },
        ctx,
      );
      assert.deepEqual(
        r.items[0].detail,
        {
          checks: want,
          branch: "iter/node22",
          head_sha: "3f9c2a1e",
          mergeable: "unknown",
        },
        JSON.stringify(runs),
      );
    }
  });

  test("iter:ref-pr-checks-2 refs.get maps mergeable and mergeable_state to one word", async () => {
    /** @type {[any, string][]} */
    const cases = [
      [{ mergeable: true, mergeable_state: "clean" }, "clean"],
      [{ mergeable: true, mergeable_state: "has_hooks" }, "clean"],
      [{ mergeable: false, mergeable_state: "dirty" }, "conflicting"],
      [{ mergeable: false, mergeable_state: "unknown" }, "conflicting"],
      [{ mergeable: true, mergeable_state: "behind" }, "behind"],
      [{ mergeable: true, mergeable_state: "blocked" }, "blocked"],
      [{ mergeable: true, mergeable_state: "unstable" }, "blocked"],
      [{ mergeable: true, mergeable_state: "draft" }, "blocked"],
      [{ mergeable: null, mergeable_state: "unknown" }, "unknown"],
      [{}, "unknown"],
    ];
    for (const [over, want] of cases) {
      const { plugin, ctx } = await started({
        [pullsUrl("example-org/app", 412)]: {
          status: 200,
          body: pull(over),
        },
        [reviewsUrl("example-org/app", 412)]: { status: 200, body: [] },
        [checksUrl("example-org/app", "3f9c2a1e")]: checks([]),
      });
      const r = await plugin.refs.get(
        { refs: [ref("example-org/app#412")] },
        ctx,
      );
      assert.equal(r.items[0].detail.mergeable, want, JSON.stringify(over));
    }
  });

  test("iter:ref-pr-checks-3 refs.get gives a merged PR its branch, and a closed one no detail", async () => {
    const { plugin, ctx } = await started({
      [pullsUrl("example-org/app", 5)]: {
        status: 200,
        body: pull({ number: 5, state: "closed", merged: true }),
      },
      [pullsUrl("example-org/app", 6)]: {
        status: 200,
        body: pull({ number: 6, state: "closed" }),
      },
    });
    const r = await plugin.refs.get(
      { refs: [ref("example-org/app#5"), ref("example-org/app#6")] },
      ctx,
    );
    assert.deepEqual(r.items[0].detail, {
      branch: "iter/node22",
      merged: true,
    });
    assert.equal(r.items[1].detail, undefined);
  });

  test("IG-1a refs.get maps draft and unreviewed PRs to open", async () => {
    const { plugin, ctx } = await started({
      [pullsUrl("example-org/app", 1)]: {
        status: 200,
        body: pull({ number: 1, draft: true, head: { sha: "aa" } }),
      },
      [reviewsUrl("example-org/app", 1)]: {
        status: 200,
        body: [{ user: { login: "ann" }, state: "COMMENTED" }],
      },
      [checksUrl("example-org/app", "aa")]: checks([]),
      [pullsUrl("example-org/app", 2)]: {
        status: 200,
        body: pull({ number: 2, head: { sha: "bb" } }),
      },
      [reviewsUrl("example-org/app", 2)]: { status: 200, body: [] },
      [checksUrl("example-org/app", "bb")]: checks([
        { status: "completed", conclusion: "success" },
      ]),
    });
    const r = await plugin.refs.get(
      { refs: [ref("example-org/app#1"), ref("example-org/app#2")] },
      ctx,
    );
    assert.deepEqual(
      r.items.map((/** @type {any} */ i) => [i.state, i.state_label]),
      [
        ["open", "draft"],
        ["open", "open"],
      ],
    );
  });

  test("IG-1a refs.get maps merged and closed PRs to closed", async () => {
    const { plugin, ctx, requests } = await started({
      [pullsUrl("example-org/app", 5)]: {
        status: 200,
        body: pull({ number: 5, state: "closed", merged: true }),
      },
      [pullsUrl("example-org/app", 6)]: {
        status: 200,
        body: pull({ number: 6, state: "closed" }),
      },
    });
    const r = await plugin.refs.get(
      { refs: [ref("example-org/app#5"), ref("example-org/app#6")] },
      ctx,
    );
    assert.deepEqual(
      r.items.map((/** @type {any} */ i) => [i.state, i.state_label]),
      [
        ["closed", "merged"],
        ["closed", "closed"],
      ],
    );
    assert.deepEqual(r.items[0].detail, {
      branch: "iter/node22",
      merged: true,
    });
    assert.equal(requests.length, 2, "no review or check calls when closed");
  });

  test("IG-1a refs.get flags changes requested and CI failed on the user's own PRs", async () => {
    const mine = { user: { login: "octo-me" } };
    const { plugin, ctx } = await started({
      [pullsUrl("example-org/app", 1)]: {
        status: 200,
        body: pull({ ...mine, number: 1, head: { sha: "aa" } }),
      },
      [reviewsUrl("example-org/app", 1)]: {
        status: 200,
        body: [
          { user: { login: "ann" }, state: "APPROVED" },
          { user: { login: "bob" }, state: "CHANGES_REQUESTED" },
          { user: { login: "bob" }, state: "COMMENTED" },
        ],
      },
      [checksUrl("example-org/app", "aa")]: checks([]),
      [pullsUrl("example-org/app", 2)]: {
        status: 200,
        body: pull({ ...mine, number: 2, head: { sha: "bb" } }),
      },
      [reviewsUrl("example-org/app", 2)]: { status: 200, body: [] },
      [checksUrl("example-org/app", "bb")]: checks([
        { status: "completed", conclusion: "success" },
        { status: "completed", conclusion: "failure" },
      ]),
      [pullsUrl("example-org/app", 3)]: {
        status: 200,
        body: pull({ number: 3, head: { sha: "cc" } }),
      },
      [reviewsUrl("example-org/app", 3)]: {
        status: 200,
        body: [{ user: { login: "bob" }, state: "CHANGES_REQUESTED" }],
      },
      [checksUrl("example-org/app", "cc")]: checks([
        { status: "completed", conclusion: "failure" },
      ]),
    });
    const r = await plugin.refs.get(
      {
        refs: [
          ref("example-org/app#1"),
          ref("example-org/app#2"),
          ref("example-org/app#3"),
        ],
      },
      ctx,
    );
    assert.deepEqual(
      r.items.map((/** @type {any} */ i) => i.attention),
      [{ reason: "changes requested" }, { reason: "CI failed" }, undefined],
    );
  });

  test("IG-1a refs.get reads issues, and falls back to the issue for a pr ref", async () => {
    const issue = {
      number: 7,
      title: "Crash on start",
      state: "closed",
      html_url: "https://github.com/example-org/app/issues/7",
    };
    const { plugin, ctx } = await started({
      [issuesUrl("example-org/app", 7)]: { status: 200, body: issue },
      [pullsUrl("example-org/app", 8)]: {
        status: 404,
        body: { message: "Not Found" },
      },
      [issuesUrl("example-org/app", 8)]: {
        status: 200,
        body: {
          ...issue,
          number: 8,
          state: "open",
          html_url: "https://github.com/example-org/app/issues/8",
        },
      },
    });
    const r = await plugin.refs.get(
      { refs: [ref("example-org/app#7", "issue"), ref("example-org/app#8")] },
      ctx,
    );
    assert.deepEqual(r.items, [
      {
        ref: ref("example-org/app#7", "issue"),
        ok: true,
        title: "Crash on start",
        state: "closed",
        state_label: "closed",
        url: "https://github.com/example-org/app/issues/7",
      },
      {
        ref: ref("example-org/app#8"),
        ok: true,
        title: "Crash on start",
        state: "open",
        state_label: "open",
        url: "https://github.com/example-org/app/issues/8",
      },
    ]);
  });

  test("IG-1a refs.get gives not_found for a missing ref without failing the call", async () => {
    const missing = { status: 404, body: { message: "Not Found" } };
    const { plugin, ctx } = await started({
      [pullsUrl("example-org/app", 999)]: missing,
      [issuesUrl("example-org/app", 999)]: missing,
      [issuesUrl("example-org/app", 998)]: missing,
      [pullsUrl("example-org/app", 5)]: {
        status: 200,
        body: pull({ number: 5, state: "closed" }),
      },
    });
    const refs = [
      ref("example-org/app#999"),
      ref("example-org/app#998", "issue"),
      { ...ref("example-org/app#5"), role: "tracked" },
    ];
    const r = await plugin.refs.get({ refs }, ctx);
    assert.equal(r.ok, true);
    assert.deepEqual(
      r.items.map((/** @type {any} */ i) => [i.ref, i.ok, i.code]),
      [
        [refs[0], false, "not_found"],
        [refs[1], false, "not_found"],
        [refs[2], true, undefined],
      ],
    );
  });

  test("IG-1a refs.get gives per-ref codes for other failures", async () => {
    const { plugin, ctx } = await started({
      [pullsUrl("example-org/app", 1)]: { status: 401, body: {} },
      [pullsUrl("example-org/app", 2)]: { status: 502, body: {} },
      [pullsUrl("example-org/app", 3)]: new Error("ECONNRESET"),
    });
    const r = await plugin.refs.get(
      {
        refs: [
          ref("example-org/app#1"),
          ref("example-org/app#2"),
          ref("example-org/app#3"),
        ],
      },
      ctx,
    );
    assert.deepEqual(
      r.items.map((/** @type {any} */ i) => i.code),
      ["unauthorized", "unavailable", "unavailable"],
    );
  });

  test("IG-1a refs.get gives rate_limited with retry_after_s for a 429", async () => {
    const { plugin, ctx } = await started({
      [pullsUrl("example-org/app", 1)]: {
        status: 429,
        headers: { "retry-after": "90" },
        body: {},
      },
    });
    const r = await plugin.refs.get({ refs: [ref("example-org/app#1")] }, ctx);
    assert.equal(r.ok, false);
    assert.equal(r.code, "rate_limited");
    assert.equal(r.retry_after_s, 90);
  });

  test("IG-1a refs.get reads the reset time of an exhausted rate limit", async () => {
    const clock = createClock("2026-11-01T10:00:00Z");
    const reset = Math.floor(clock.nowMs() / 1000) + 300;
    const { plugin, ctx } = await started(
      {
        [pullsUrl("example-org/app", 1)]: {
          status: 403,
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(reset),
          },
          body: {},
        },
      },
      clock,
    );
    const r = await plugin.refs.get({ refs: [ref("example-org/app#1")] }, ctx);
    assert.equal(r.code, "rate_limited");
    assert.equal(r.retry_after_s, 300);
  });

  test("IG-1a refs.get fetches each ref at most once per 10 minutes", async () => {
    const closed = (/** @type {string} */ title) => ({
      status: 200,
      body: pull({ number: 5, state: "closed", title }),
    });
    const { plugin, ctx, requests, clock } = await started({
      [pullsUrl("example-org/app", 5)]: [closed("First"), closed("Second")],
    });
    const params = { refs: [ref("example-org/app#5")] };
    const first = await plugin.refs.get(params, ctx);
    clock.advance(TEN_MINUTES - 1);
    const again = await plugin.refs.get(
      { refs: [{ ...ref("example-org/app#5"), role: "primary" }] },
      ctx,
    );
    assert.equal(requests.length, 1);
    assert.equal(first.items[0].title, "First");
    assert.equal(again.items[0].title, "First");
    assert.deepEqual(again.items[0].ref, {
      ...ref("example-org/app#5"),
      role: "primary",
    });
    clock.advance(1);
    const later = await plugin.refs.get(params, ctx);
    assert.equal(requests.length, 2);
    assert.equal(later.items[0].title, "Second");
  });

  test("IG-1a refs.get shares one fetch between concurrent calls and repeated refs", async () => {
    const { plugin, ctx, requests } = await started({
      [pullsUrl("example-org/app", 5)]: {
        status: 200,
        body: pull({ number: 5, state: "closed" }),
      },
    });
    const params = {
      refs: [ref("example-org/app#5"), ref("Example-Org/App#5")],
    };
    const [a, b] = await Promise.all([
      plugin.refs.get(params, ctx),
      plugin.refs.get(params, ctx),
    ]);
    assert.equal(requests.length, 1);
    assert.equal(a.items.length, 2);
    assert.deepEqual(a.items[1].ref, ref("Example-Org/App#5"));
    assert.deepEqual(a.items, b.items);
  });

  test("IG-1a refs.get does not keep a rate-limited result", async () => {
    const { plugin, ctx, requests } = await started({
      [pullsUrl("example-org/app", 5)]: [
        { status: 429, headers: { "retry-after": "1" }, body: {} },
        { status: 200, body: pull({ number: 5, state: "closed" }) },
      ],
    });
    const params = { refs: [ref("example-org/app#5")] };
    assert.equal((await plugin.refs.get(params, ctx)).code, "rate_limited");
    assert.equal((await plugin.refs.get(params, ctx)).ok, true);
    assert.equal(requests.length, 2);
  });

  test("IG-1a refs.get gives invalid for bad params, with the field", async () => {
    const { plugin, ctx, requests } = await started({});
    const cases = [
      [{}, "/refs"],
      [{ refs: "x" }, "/refs"],
      [{ refs: [] }, "/refs"],
      [{ refs: Array.from({ length: 51 }, () => ref("o/r#1")) }, "/refs"],
      [
        { refs: [ref("o/r#1"), { system: "jira", kind: "pr", id: "o/r#1" }] },
        "/refs/1",
      ],
      [{ refs: [ref("o/r#1", "epic")] }, "/refs/0"],
      [{ refs: [ref("o/r")] }, "/refs/0"],
      [{ refs: [ref("o/..#1")] }, "/refs/0"],
    ];
    for (const [params, field] of cases) {
      const r = await plugin.refs.get(params, ctx);
      assert.equal(r.code, "invalid", JSON.stringify(params));
      assert.equal(r.field, field, JSON.stringify(params));
    }
    assert.equal(requests.length, 0);
  });
});

test("IG-1b describe declares refs, watch and poll, with pr and issue kinds", () => {
  const { describe: d } = createPlugin({ now: () => 0 });
  assert.equal(d.id, "integration-github");
  assert.equal(d.interface, "integration");
  assert.deepEqual(d.capabilities, {
    refs: true,
    watch: true,
    poll: true,
    actions: true,
    ref_kinds: ["pr", "issue", "repo"],
  });
});

test("iter:DIRECT-WORK-12 a repo ref says whether its default branch is protected, by branch protection or a ruleset", async () => {
  const url = (/** @type {string} */ r, rest = "") =>
    `GET ${API}/repos/example-org/${r}${rest}`;
  const repo = (/** @type {string} */ r) => ({
    status: 200,
    body: {
      full_name: `example-org/${r}`,
      html_url: `https://github.com/example-org/${r}`,
      default_branch: "main",
    },
  });
  const { plugin, ctx } = await started({
    [url("a")]: repo("a"),
    [url("a", "/branches/main")]: { status: 200, body: { protected: true } },
    [url("b")]: repo("b"),
    [url("b", "/branches/main")]: { status: 200, body: { protected: false } },
    [url("b", "/rules/branches/main")]: {
      status: 200,
      body: [{ type: "pull_request" }],
    },
    [url("c")]: repo("c"),
    [url("c", "/branches/main")]: { status: 200, body: { protected: false } },
    [url("c", "/rules/branches/main")]: { status: 200, body: [] },
    [url("d")]: { status: 404, body: {} },
  });
  const res = await plugin.refs.get(
    { refs: ["a", "b", "c", "d"].map((r) => ref(`example-org/${r}`, "repo")) },
    ctx,
  );
  assert.deepEqual(
    /** @type {any} */ (res).items.map(
      (/** @type {any} */ i) => i.detail?.protected ?? i.code,
    ),
    [true, true, false, "not_found"],
  );
});

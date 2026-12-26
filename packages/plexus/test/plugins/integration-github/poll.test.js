// IG-1b: integration-github poll (plugin/integration.md 3 and 5, decision
// SD22) and bounded parallel refs.get lookups, driven through a fake ctx.http
// and the injected clock.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createPlugin } from "../../../plugins/integration-github/src/plugin.js";
import { createClock } from "../../helpers/index.js";

const API = "https://api.github.com";
const REPOS = ["example-org/app", "example-org/tools"];
const CONFIG = { me: "octo-me", repos: REPOS };
const SECRETS = { github_token: "github-fake-token-0002" };
const SCOPE = REPOS.map((r) => `repo:${r}`).join(" ");
const SINCE = "2026-11-29T09:00:00Z";
const CUTOFF = "2026-11-29T08:58:00Z";
const CURSOR = JSON.stringify({ since: SINCE });

/**
 * @typedef {{status: number, body?: any, headers?: Record<string, string>, gate?: Promise<void>} | Error} Reply
 */

/**
 * A fake ctx.http: replies are queued per "METHOD url"; the last reply for a
 * key repeats. Every request is recorded; `inFlight` and `maxInFlight` count
 * requests not yet answered.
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
  /** @type {string[]} */
  const requests = [];
  const stats = { inFlight: 0, maxInFlight: 0 };
  const ctx = {
    log: { info() {}, warn() {}, error() {} },
    /** @param {string} url @param {any} [options] */
    async http(url, options = {}) {
      const method = (options.method ?? "GET").toUpperCase();
      requests.push(`${method} ${url}`);
      const queue = queues.get(`${method} ${url}`);
      if (!queue?.length) throw new Error(`unexpected ${method} ${url}`);
      const reply = queue.length > 1 ? queue.shift() : queue[0];
      if (reply instanceof Error) throw reply;
      const r =
        /** @type {{status: number, body?: any, headers?: Record<string, string>, gate?: Promise<void>}} */ (
          reply
        );
      stats.inFlight++;
      stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
      try {
        if (r.gate) await r.gate;
      } finally {
        stats.inFlight--;
      }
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
  return { ctx: /** @type {any} */ (ctx), requests, stats };
}

/** @param {Record<string, Reply | Reply[]>} routes */
async function started(routes, clock = createClock("2026-11-29T09:30:00Z")) {
  const { ctx, requests, stats } = fakeCtx({
    [`GET ${API}/user`]: { status: 200, body: { login: "octo-me" } },
    [ASSIGNED_PRS]: found([]),
    ...routes,
  });
  const plugin = createPlugin({ now: () => clock.nowMs() });
  const init = await plugin.init({ config: CONFIG, secrets: SECRETS }, ctx);
  assert.deepEqual(init, { ok: true });
  requests.length = 0;
  return { plugin, ctx, requests, stats, clock };
}

/** @param {string} q */
const search = (q) =>
  `GET ${API}/search/issues?q=${encodeURIComponent(`${q} ${SCOPE}`)}&sort=updated&order=desc&per_page=100`;
const REVIEW = search("is:pr is:open review-requested:octo-me");
const ASSIGNED = search("is:issue is:open assignee:octo-me");
const ASSIGNED_PRS = search("is:pr is:open assignee:octo-me");
/** @param {string} cutoff */
const AUTHOR = (cutoff) => search(`is:pr author:octo-me updated:>=${cutoff}`);
/** @param {string} repo @param {number} n */
const timeline = (repo, n) =>
  `GET ${API}/repos/${repo}/issues/${n}/timeline?per_page=100`;
/** @param {string} repo @param {number} n */
const issueUrl = (repo, n) => `GET ${API}/repos/${repo}/issues/${n}`;
/** @param {string} repo @param {number} n */
const pullUrl = (repo, n) => `GET ${API}/repos/${repo}/pulls/${n}`;
/** @param {string} repo @param {string} sha */
const checksUrl = (repo, sha) =>
  `GET ${API}/repos/${repo}/commits/${sha}/check-runs?per_page=100`;

/**
 * A search or issue item.
 * @param {string} repo @param {number} n @param {any} [over]
 */
function item(repo, n, over = {}) {
  const pr = over.pr ?? true;
  return {
    number: n,
    title: over.title ?? `Item ${n}`,
    html_url: `https://github.com/${repo}/${pr ? "pull" : "issues"}/${n}`,
    repository_url: `${API}/repos/${repo}`,
    state: over.state ?? "open",
    user: { login: over.user ?? "someone" },
    created_at: over.created ?? "2026-11-01T08:00:00Z",
    updated_at: over.updated ?? "2026-11-29T08:00:00Z",
    closed_at: over.closed ?? null,
    ...(pr ? { pull_request: { merged_at: over.merged ?? null } } : {}),
  };
}

/** @param {any[]} items @param {string} [date] */
const found = (items, date) => ({
  status: 200,
  body: { total_count: items.length, incomplete_results: false, items },
  headers: date ? { date } : {},
});

/** @param {any[]} entries @param {Record<string, string>} [headers] */
const events = (entries, headers = {}) => ({
  status: 200,
  body: entries,
  headers,
});

const DATE = "Sun, 29 Nov 2026 09:00:00 GMT";
const DATE2 = "Sun, 29 Nov 2026 09:15:00 GMT";

describe("IG-1b describe", () => {
  test("IG-1b describe declares poll with a 120 s poll timeout", () => {
    const plugin = createPlugin({ now: () => 0 });
    assert.equal(plugin.describe.capabilities.poll, true);
    assert.equal(plugin.describe.capabilities.refs, true);
    assert.equal(plugin.describe.capabilities.actions, true);
    assert.equal(plugin.describe.timeouts?.poll, 120000);
  });
});

describe("IG-1b poll, first poll", () => {
  test("IG-1b poll with a null cursor returns set members without events and a cursor at the server's time", async () => {
    const { plugin, ctx, requests } = await started({
      [REVIEW]: found(
        [item("example-org/app", 412, { title: "Use Node 22" })],
        DATE,
      ),
      [ASSIGNED]: found(
        [item("Example-Org/App", 8, { pr: false, title: "Document it" })],
        DATE,
      ),
    });
    const r = await plugin.poll(
      { config: CONFIG, cursor: null, jobs: [] },
      ctx,
    );
    assert.deepEqual(r, {
      ok: true,
      items: [
        {
          key: "example-org/app#412",
          kind: "pr",
          title: "Use Node 22",
          url: "https://github.com/example-org/app/pull/412",
          updated: "2026-11-29T08:00:00.000Z",
        },
        {
          key: "example-org/app#8",
          kind: "issue",
          title: "Document it",
          url: "https://github.com/Example-Org/App/issues/8",
          updated: "2026-11-29T08:00:00.000Z",
        },
      ],
      cursor: CURSOR,
      sets: {
        review_requested: ["example-org/app#412"],
        assigned: ["example-org/app#8"],
      },
    });
    assert.deepEqual(requests, [REVIEW, ASSIGNED, ASSIGNED_PRS]);
  });

  test("IG-1b poll with a null cursor makes no history request even for recent changes", async () => {
    const { plugin, ctx, requests } = await started({
      [REVIEW]: found(
        [item("example-org/app", 420, { created: "2026-11-29T08:59:00Z" })],
        DATE,
      ),
      [ASSIGNED]: found([], DATE),
    });
    const jobs = [
      {
        id: "job-1",
        status: "active",
        refs: [
          {
            system: "github",
            kind: "pr",
            id: "example-org/app#420",
            role: "tracked",
          },
          {
            system: "github",
            kind: "pr",
            id: "example-org/app#500",
            role: "tracked",
          },
        ],
      },
    ];
    const r = await plugin.poll({ config: CONFIG, cursor: null, jobs }, ctx);
    assert.equal(r.ok, true);
    assert.equal(
      r.items.some((/** @type {any} */ i) => i.event),
      false,
    );
    assert.deepEqual(r.items[0].refs, [
      { system: "github", kind: "pr", id: "example-org/app#420" },
    ]);
    assert.equal(r.items.length, 1);
    assert.deepEqual(requests, [REVIEW, ASSIGNED, ASSIGNED_PRS]);
  });

  test("IG-1b poll uses the injected clock when GitHub sends no date", async () => {
    const { plugin, ctx } = await started(
      { [REVIEW]: found([]), [ASSIGNED]: found([]) },
      createClock("2026-11-29T10:11:12.345Z"),
    );
    const r = await plugin.poll(
      { config: CONFIG, cursor: null, jobs: [] },
      ctx,
    );
    assert.equal(r.cursor, JSON.stringify({ since: "2026-11-29T10:11:12Z" }));
  });

  test("IG-1b poll treats an unreadable cursor as a first poll", async () => {
    const { plugin, ctx, requests } = await started({
      [REVIEW]: found([], DATE),
      [ASSIGNED]: found([], DATE),
    });
    for (const cursor of ["not json", "{}", '{"since":"yesterday"}']) {
      requests.length = 0;
      const r = await plugin.poll({ config: CONFIG, cursor, jobs: [] }, ctx);
      assert.equal(r.ok, true);
      assert.equal(r.cursor, CURSOR);
      assert.deepEqual(requests, [REVIEW, ASSIGNED, ASSIGNED_PRS]);
    }
  });
});

describe("IG-1b poll, later polls", () => {
  /** A second poll touching every event type. */
  function routes() {
    return {
      [REVIEW]: found(
        [
          item("example-org/app", 412, {
            title: "Use Node 22",
            updated: "2026-11-29T09:10:00Z",
          }),
          item("example-org/app", 420, {
            title: "Add a cache",
            user: "bob",
            created: "2026-11-29T09:07:00Z",
            updated: "2026-11-29T09:07:00Z",
          }),
        ],
        DATE2,
      ),
      [ASSIGNED]: found(
        [
          item("example-org/app", 8, { pr: false }),
          item("example-org/app", 9, {
            pr: false,
            user: "ann",
            created: "2026-11-29T08:59:00Z",
            updated: "2026-11-29T08:59:00Z",
          }),
        ],
        DATE2,
      ),
      [AUTHOR(CUTOFF)]: found(
        [
          item("example-org/tools", 3, {
            user: "octo-me",
            updated: "2026-11-29T09:08:00Z",
          }),
          item("example-org/tools", 4, {
            user: "octo-me",
            created: "2026-11-29T09:01:00Z",
            updated: "2026-11-29T09:01:00Z",
          }),
        ],
        DATE2,
      ),
      [issueUrl("example-org/app", 500)]: {
        status: 200,
        body: item("example-org/app", 500, {
          state: "closed",
          updated: "2026-11-29T09:05:00Z",
          closed: "2026-11-29T09:05:00Z",
          merged: "2026-11-29T09:05:00Z",
        }),
      },
      [issueUrl("example-org/app", 501)]: {
        status: 200,
        body: item("example-org/app", 501, { updated: "2026-11-20T09:05:00Z" }),
      },
      [issueUrl("example-org/app", 502)]: {
        status: 404,
        body: { message: "Not Found" },
      },
      [timeline("example-org/app", 412)]: events([
        {
          event: "commented",
          created_at: "2026-11-28T09:00:00Z",
          user: { login: "bob" },
        },
        {
          event: "reviewed",
          submitted_at: "2026-11-29T09:01:00Z",
          state: "approved",
          user: { login: "carol" },
        },
        {
          event: "commented",
          created_at: "2026-11-29T09:10:00Z",
          user: { login: "ann" },
        },
        {
          event: "commented",
          created_at: "2026-11-29T09:11:00Z",
          user: { login: "octo-me" },
        },
      ]),
      [timeline("example-org/app", 420)]: events([
        {
          event: "review_requested",
          created_at: "2026-11-29T09:07:00Z",
          actor: { login: "bob" },
          requested_reviewer: { login: "octo-me" },
        },
      ]),
      [timeline("example-org/app", 9)]: events([]),
      [timeline("example-org/tools", 3)]: events([
        {
          event: "reviewed",
          submitted_at: "2026-11-29T09:02:00Z",
          state: "changes_requested",
          user: { login: "dan" },
        },
      ]),
      [pullUrl("example-org/tools", 3)]: {
        status: 200,
        body: { number: 3, state: "open", head: { sha: "9a8b" } },
      },
      [checksUrl("example-org/tools", "9a8b")]: {
        status: 200,
        body: {
          total_count: 3,
          check_runs: [
            {
              name: "lint",
              status: "completed",
              conclusion: "success",
              completed_at: "2026-11-29T09:08:00Z",
            },
            {
              name: "test",
              status: "completed",
              conclusion: "failure",
              completed_at: "2026-11-29T09:08:00Z",
            },
            {
              name: "old",
              status: "completed",
              conclusion: "failure",
              completed_at: "2026-11-20T09:08:00Z",
            },
          ],
        },
      },
      [timeline("example-org/tools", 4)]: events([]),
      [pullUrl("example-org/tools", 4)]: {
        status: 200,
        body: { number: 4, state: "open", head: { sha: "4444" } },
      },
      [checksUrl("example-org/tools", "4444")]: {
        status: 200,
        body: { total_count: 0, check_runs: [] },
      },
      [timeline("example-org/app", 500)]: events([
        {
          event: "merged",
          created_at: "2026-11-29T09:05:00Z",
          actor: { login: "ann" },
        },
        {
          event: "closed",
          created_at: "2026-11-29T09:05:00Z",
          actor: { login: "ann" },
        },
      ]),
    };
  }

  const JOBS = [
    {
      id: "job-1",
      status: "active",
      refs: [
        {
          system: "github",
          kind: "pr",
          id: "example-org/app#500",
          role: "tracked",
        },
        {
          system: "github",
          kind: "pr",
          id: "example-org/app#501",
          role: "tracked",
        },
        {
          system: "github",
          kind: "pr",
          id: "example-org/app#502",
          role: "tracked",
        },
        { system: "github", kind: "pr", id: "example-org/app#503" },
        { system: "jira", kind: "issue", id: "ABC-1", role: "tracked" },
      ],
    },
  ];

  test("IG-1b poll with a cursor searches from the cursor minus 2 minutes and reports events", async () => {
    const { plugin, ctx, requests } = await started(routes());
    const r = await plugin.poll(
      { config: CONFIG, cursor: CURSOR, jobs: JOBS },
      ctx,
    );
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.cursor, JSON.stringify({ since: "2026-11-29T09:15:00Z" }));
    assert.deepEqual(r.sets, {
      review_requested: ["example-org/app#412", "example-org/app#420"],
      assigned: ["example-org/app#8", "example-org/app#9"],
    });
    /** @type {Record<string, any>} */
    const byKey = Object.fromEntries(
      r.items.map((/** @type {any} */ i) => [i.key, i]),
    );
    assert.deepEqual(Object.keys(byKey), [
      "example-org/app#412",
      "example-org/app#420",
      "example-org/app#8",
      "example-org/app#9",
      "example-org/tools#3",
      "example-org/tools#4",
      "example-org/app#500",
    ]);
    assert.deepEqual(byKey["example-org/app#412"].event, {
      type: "commented",
      text: "ann commented",
      by: "ann",
    });
    assert.deepEqual(byKey["example-org/app#420"].event, {
      type: "review_requested",
      text: "bob requested your review",
      by: "bob",
    });
    assert.equal(byKey["example-org/app#8"].event, undefined);
    assert.deepEqual(byKey["example-org/app#9"].event, {
      type: "opened",
      text: "Opened by ann",
      by: "ann",
    });
    assert.deepEqual(byKey["example-org/tools#3"].event, {
      type: "checks_failed",
      text: "CI failed: test",
    });
    assert.equal(byKey["example-org/tools#4"].event, undefined);
    assert.deepEqual(byKey["example-org/app#500"], {
      key: "example-org/app#500",
      kind: "pr",
      title: "Item 500",
      url: "https://github.com/example-org/app/pull/500",
      updated: "2026-11-29T09:05:00.000Z",
      refs: [{ system: "github", kind: "pr", id: "example-org/app#500" }],
      event: { type: "merged", text: "Merged by ann", by: "ann" },
    });
    assert.equal(requests.includes(timeline("example-org/app", 8)), false);
    assert.equal(requests.includes(timeline("example-org/app", 501)), false);
    assert.deepEqual(requests.slice(0, 4), [
      REVIEW,
      ASSIGNED,
      ASSIGNED_PRS,
      AUTHOR(CUTOFF),
    ]);
  });

  test("IG-1b poll keeps item keys stable across polls", async () => {
    const { plugin, ctx } = await started({
      ...routes(),
      [REVIEW]: [found([item("Example-Org/App", 412)], DATE), routes()[REVIEW]],
      [ASSIGNED]: [found([], DATE), routes()[ASSIGNED]],
    });
    const first = await plugin.poll(
      { config: CONFIG, cursor: null, jobs: [] },
      ctx,
    );
    const second = await plugin.poll(
      { config: CONFIG, cursor: first.cursor, jobs: [] },
      ctx,
    );
    assert.equal(first.items[0].key, "example-org/app#412");
    assert.equal(second.items[0].key, "example-org/app#412");
  });

  test("IG-1b poll reviews give approved and changes requested texts", async () => {
    const { plugin, ctx } = await started({
      [REVIEW]: found(
        [
          item("example-org/app", 1, { updated: "2026-11-29T09:10:00Z" }),
          item("example-org/app", 2, { updated: "2026-11-29T09:10:00Z" }),
        ],
        DATE2,
      ),
      [ASSIGNED]: found([], DATE2),
      [AUTHOR(CUTOFF)]: found([], DATE2),
      [timeline("example-org/app", 1)]: events([
        {
          event: "reviewed",
          submitted_at: "2026-11-29T09:09:00Z",
          state: "approved",
          user: { login: "ann" },
        },
      ]),
      [timeline("example-org/app", 2)]: events([
        {
          event: "reviewed",
          submitted_at: "2026-11-29T09:09:00Z",
          state: "changes_requested",
          user: { login: "bob" },
        },
        {
          event: "closed",
          created_at: "2026-11-29T09:09:30Z",
          actor: { login: "bob" },
        },
      ]),
    });
    const r = await plugin.poll(
      { config: CONFIG, cursor: CURSOR, jobs: [] },
      ctx,
    );
    assert.deepEqual(
      r.items.map((/** @type {any} */ i) => i.event),
      [
        { type: "reviewed", text: "ann approved", by: "ann" },
        { type: "closed", text: "Closed by bob", by: "bob" },
      ],
    );
  });

  test("IG-1b poll reads the last timeline page when there are more", async () => {
    const last = `${API}/repositories/1/issues/412/timeline?per_page=100&page=3`;
    const { plugin, ctx, requests } = await started({
      [REVIEW]: found(
        [item("example-org/app", 412, { updated: "2026-11-29T09:10:00Z" })],
        DATE2,
      ),
      [ASSIGNED]: found([], DATE2),
      [AUTHOR(CUTOFF)]: found([], DATE2),
      [timeline("example-org/app", 412)]: events(
        [
          {
            event: "commented",
            created_at: "2026-11-01T09:00:00Z",
            user: { login: "bob" },
          },
        ],
        {
          link: `<${API}/repositories/1/issues/412/timeline?per_page=100&page=2>; rel="next", <${last}>; rel="last"`,
        },
      ),
      [`GET ${last}`]: events([
        {
          event: "reviewed",
          submitted_at: "2026-11-29T09:09:00Z",
          state: "commented",
          user: { login: "eve" },
        },
      ]),
    });
    const r = await plugin.poll(
      { config: CONFIG, cursor: CURSOR, jobs: [] },
      ctx,
    );
    assert.deepEqual(r.items[0].event, {
      type: "reviewed",
      text: "eve reviewed",
      by: "eve",
    });
    assert.ok(requests.includes(`GET ${last}`));
  });
});

describe("IG-1b poll failures", () => {
  test("IG-1b poll gives rate_limited with retry_after_s for a 429", async () => {
    const { plugin, ctx } = await started({
      [REVIEW]: {
        status: 429,
        body: { message: "API rate limit exceeded" },
        headers: { "retry-after": "30" },
      },
    });
    const r = await plugin.poll(
      { config: CONFIG, cursor: CURSOR, jobs: [] },
      ctx,
    );
    assert.equal(r.ok, false);
    assert.equal(r.code, "rate_limited");
    assert.equal(r.retry_after_s, 30);
    assert.equal(typeof r.reason, "string");
  });

  test("IG-1b poll takes the wait from x-ratelimit-reset on a 403 and the clock", async () => {
    const clock = createClock("2026-11-29T09:30:00Z");
    const reset = String(clock.nowMs() / 1000 + 90);
    const { plugin, ctx } = await started(
      {
        [REVIEW]: found([], DATE2),
        [ASSIGNED]: {
          status: 403,
          body: { message: "API rate limit exceeded" },
          headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset },
        },
      },
      clock,
    );
    const r = await plugin.poll(
      { config: CONFIG, cursor: CURSOR, jobs: [] },
      ctx,
    );
    assert.equal(r.code, "rate_limited");
    assert.equal(r.retry_after_s, 90);
  });

  test("IG-1b poll gives rate_limited when a later request is limited", async () => {
    const { plugin, ctx } = await started({
      [REVIEW]: found(
        [item("example-org/app", 412, { updated: "2026-11-29T09:10:00Z" })],
        DATE2,
      ),
      [ASSIGNED]: found([], DATE2),
      [AUTHOR(CUTOFF)]: found([], DATE2),
      [timeline("example-org/app", 412)]: {
        status: 429,
        body: {},
        headers: { "retry-after": "12" },
      },
    });
    const r = await plugin.poll(
      { config: CONFIG, cursor: CURSOR, jobs: [] },
      ctx,
    );
    assert.equal(r.code, "rate_limited");
    assert.equal(r.retry_after_s, 12);
  });

  test("IG-1b poll gives unavailable when GitHub fails or cannot be reached", async () => {
    for (const reply of [
      { status: 503, body: {} },
      new Error("ECONNREFUSED"),
    ]) {
      const { plugin, ctx } = await started({ [REVIEW]: reply });
      const r = await plugin.poll(
        { config: CONFIG, cursor: null, jobs: [] },
        ctx,
      );
      assert.equal(r.ok, false);
      assert.equal(r.code, "unavailable");
    }
  });

  test("SL3-09 a failed poll's reason names the HTTP status or the network error code", async () => {
    const down = Object.assign(new Error("fetch failed"), {
      cause: { code: "UND_ERR_CONNECT_TIMEOUT" },
    });
    for (const [reply, text] of /** @type {[any, string][]} */ ([
      [{ status: 503, body: {} }, "HTTP 503"],
      [down, "UND_ERR_CONNECT_TIMEOUT"],
    ])) {
      const { plugin, ctx } = await started({ [REVIEW]: reply });
      const r = await plugin.poll(
        { config: CONFIG, cursor: null, jobs: [] },
        ctx,
      );
      assert.equal(r.code, "unavailable");
      assert.ok(r.reason.includes(text), r.reason);
    }
  });

  test("IG-1b poll gives unauthorized for a 401", async () => {
    const { plugin, ctx } = await started({
      [REVIEW]: { status: 401, body: { message: "Bad credentials" } },
    });
    const r = await plugin.poll(
      { config: CONFIG, cursor: null, jobs: [] },
      ctx,
    );
    assert.equal(r.code, "unauthorized");
  });

  test("IG-1b poll gives invalid for params of the wrong type", async () => {
    const { plugin, ctx, requests } = await started({});
    for (const [params, field] of /** @type {[any, string][]} */ ([
      [{ config: 1, cursor: null, jobs: [] }, "/config"],
      [{ config: CONFIG, cursor: 5, jobs: [] }, "/cursor"],
      [{ config: CONFIG, cursor: null, jobs: {} }, "/jobs"],
      [{ config: CONFIG, cursor: null, jobs: [{ id: "j" }] }, "/jobs/0"],
    ])) {
      const r = await plugin.poll(params, ctx);
      assert.equal(r.ok, false);
      assert.equal(r.code, "invalid");
      assert.equal(r.field, field);
    }
    assert.deepEqual(requests, []);
  });
});

describe("IG-1b refs.get lookups", () => {
  test("IG-1b refs.get runs lookups in parallel, at most 8 at a time, in input order", async () => {
    /** @type {(() => void)[]} */
    const release = [];
    /** @type {Record<string, Reply>} */
    const routes = {};
    const refs = [];
    for (let n = 1; n <= 20; n++) {
      /** @type {Promise<void>} */
      const gate = new Promise((resolve) => release.push(() => resolve()));
      routes[pullUrl("example-org/app", n)] = {
        status: 200,
        body: {
          number: n,
          title: `PR ${n}`,
          state: "closed",
          merged: true,
          merged_at: "2026-11-01T00:00:00Z",
          html_url: `https://github.com/example-org/app/pull/${n}`,
        },
        gate,
      };
      refs.push({ system: "github", kind: "pr", id: `example-org/app#${n}` });
    }
    const { plugin, ctx, stats } = await started(routes);
    const pending = plugin.refs.get({ refs }, ctx);
    // Answer the requests in reverse order as they arrive.
    for (let tick = 0; tick < 200 && release.length; tick++) {
      await new Promise((r) => setImmediate(r));
      release.pop()?.();
    }
    for (const r of release) r();
    const r = await pending;
    assert.equal(r.ok, true);
    assert.deepEqual(
      r.items.map((/** @type {any} */ i) => i.title),
      refs.map((_, i) => `PR ${i + 1}`),
    );
    assert.ok(stats.maxInFlight > 1, `max in flight ${stats.maxInFlight}`);
    assert.ok(stats.maxInFlight <= 8, `max in flight ${stats.maxInFlight}`);
  });

  test("IG-1b refs.get gives rate_limited when any parallel lookup is limited", async () => {
    /** @type {Record<string, Reply>} */
    const routes = {};
    const refs = [];
    for (let n = 1; n <= 10; n++) {
      routes[pullUrl("example-org/app", n)] =
        n === 4
          ? { status: 429, body: {}, headers: { "retry-after": "7" } }
          : {
              status: 200,
              body: { number: n, title: `PR ${n}`, state: "closed" },
            };
      refs.push({ system: "github", kind: "pr", id: `example-org/app#${n}` });
    }
    const { plugin, ctx } = await started(routes);
    const r = await plugin.refs.get({ refs }, ctx);
    assert.equal(r.code, "rate_limited");
    assert.equal(r.retry_after_s, 7);
  });
});

describe("IG-1b poll, complete set membership", () => {
  const MAX_ITEMS = 500;
  const DATE3 = "Sun, 29 Nov 2026 09:20:00 GMT";

  /** @param {string} route @param {number} page */
  const pageOf = (route, page) => `${route}&page=${page}`;
  /** @param {string} route */
  const urlOf = (route) => route.slice("GET ".length);

  /**
   * `count` members of `repo`, numbered from 1.
   * @param {string} repo @param {number} count @param {any} [over]
   */
  const members = (repo, count, over = {}) =>
    Array.from({ length: count }, (_, i) => item(repo, i + 1, over));

  /**
   * One search split into pages of 100 linked with rel="next". Page 1 may be
   * a queue of replies (for example to vary the date between polls).
   * @param {string} route @param {any[]} all
   * @param {{date?: string | string[], total?: number, incomplete?: boolean}} [o]
   * @returns {Record<string, Reply | Reply[]>}
   */
  function paged(route, all, o = {}) {
    const total = o.total ?? all.length;
    const pages = Math.max(1, Math.ceil(all.length / 100));
    /** @type {Record<string, Reply | Reply[]>} */
    const out = {};
    for (let p = 1; p <= pages; p++) {
      /** @type {Record<string, string>} */
      const headers = {};
      if (p < pages) {
        const next = urlOf(pageOf(route, p + 1));
        const last = urlOf(pageOf(route, pages));
        headers.link = `<${next}>; rel="next", <${last}>; rel="last"`;
      }
      const reply = (/** @type {string | undefined} */ date) => ({
        status: 200,
        body: {
          total_count: total,
          incomplete_results: o.incomplete ?? false,
          items: all.slice((p - 1) * 100, p * 100),
        },
        headers: date ? { ...headers, date } : headers,
      });
      const dates = Array.isArray(o.date) ? o.date : [o.date ?? DATE];
      out[p === 1 ? route : pageOf(route, p)] =
        p === 1 && dates.length > 1 ? dates.map(reply) : reply(dates[0]);
    }
    return out;
  }

  /** @param {string[]} keys */
  const unique = (keys) => new Set(keys).size === keys.length;

  test("IG-1b poll follows rel=next so a set of 150 over two pages has all 150 keys", async () => {
    const { plugin, ctx, requests } = await started({
      ...paged(REVIEW, members("example-org/app", 150)),
      [ASSIGNED]: found([], DATE),
    });
    const r = await plugin.poll(
      { config: CONFIG, cursor: null, jobs: [] },
      ctx,
    );
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
    assert.equal(r.sets.review_requested.length, 150);
    assert.ok(unique(r.sets.review_requested));
    for (let n = 1; n <= 150; n++) {
      assert.ok(r.sets.review_requested.includes(`example-org/app#${n}`));
    }
    assert.deepEqual(r.sets.assigned, []);
    assert.equal(r.items.length, 150);
    assert.notEqual(r.more, true);
    assert.deepEqual(requests, [
      REVIEW,
      pageOf(REVIEW, 2),
      ASSIGNED,
      ASSIGNED_PRS,
    ]);
  });

  test("IG-1b poll leaves out a set whose search reports incomplete_results", async () => {
    const { plugin, ctx } = await started({
      [REVIEW]: found([item("example-org/app", 412)], DATE),
      ...paged(ASSIGNED, members("example-org/tools", 3, { pr: false }), {
        incomplete: true,
      }),
    });
    const r = await plugin.poll(
      { config: CONFIG, cursor: null, jobs: [] },
      ctx,
    );
    assert.equal(r.ok, true);
    assert.deepEqual(r.sets, { review_requested: ["example-org/app#412"] });
  });

  test("IG-1b poll leaves out a set when total_count is larger than the keys read", async () => {
    const { plugin, ctx } = await started({
      ...paged(REVIEW, members("example-org/app", 100), { total: 150 }),
      [ASSIGNED]: found([item("example-org/app", 8, { pr: false })], DATE),
    });
    const r = await plugin.poll(
      { config: CONFIG, cursor: null, jobs: [] },
      ctx,
    );
    assert.equal(r.ok, true);
    assert.deepEqual(r.sets, { assigned: ["example-org/app#8"] });
  });

  test("IG-1b poll leaves out a set when a later page of its search fails", async () => {
    const { plugin, ctx } = await started({
      ...paged(REVIEW, members("example-org/app", 150)),
      [pageOf(REVIEW, 2)]: { status: 502, body: {} },
      [ASSIGNED]: found([item("example-org/app", 8, { pr: false })], DATE),
    });
    const r = await plugin.poll(
      { config: CONFIG, cursor: null, jobs: [] },
      ctx,
    );
    assert.equal(r.ok, true);
    assert.deepEqual(r.sets, { assigned: ["example-org/app#8"] });
  });

  test("IG-1b poll gives rate_limited when a later page of a set search is limited", async () => {
    const { plugin, ctx } = await started({
      ...paged(REVIEW, members("example-org/app", 150)),
      [pageOf(REVIEW, 2)]: {
        status: 429,
        body: {},
        headers: { "retry-after": "20" },
      },
      [ASSIGNED]: found([], DATE),
    });
    const r = await plugin.poll(
      { config: CONFIG, cursor: null, jobs: [] },
      ctx,
    );
    assert.equal(r.code, "rate_limited");
    assert.equal(r.retry_after_s, 20);
  });

  test("IG-1b poll first poll over maxItems returns more and the next polls continue without since", async () => {
    const review = members("example-org/app", 600);
    const assigned = members("example-org/tools", 600, { pr: false });
    const { plugin, ctx, requests } = await started({
      ...paged(REVIEW, review, { date: [DATE, DATE3] }),
      ...paged(ASSIGNED, assigned, { date: DATE3 }),
    });
    /** @type {string[]} */
    const keys = [];
    /** @type {string | null} */
    let cursor = null;
    /** @type {any} */
    let r;
    let calls = 0;
    do {
      requests.length = 0;
      r = await plugin.poll({ config: CONFIG, cursor, jobs: [] }, ctx);
      calls++;
      assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
      assert.ok(r.items.length <= MAX_ITEMS);
      assert.ok(r.cursor.length <= 65536);
      assert.equal(r.sets.review_requested.length, 600);
      assert.equal(r.sets.assigned.length, 600);
      assert.equal(
        r.items.some((/** @type {any} */ i) => i.event),
        false,
      );
      assert.equal(
        requests.every((q) => q.startsWith(`GET ${API}/search/issues?`)),
        true,
      );
      keys.push(...r.items.map((/** @type {any} */ i) => i.key));
      if (r.more) {
        assert.equal(r.items.length, MAX_ITEMS);
        assert.equal(JSON.parse(r.cursor).since, undefined);
      }
      cursor = r.cursor;
    } while (r.more && calls < 10);
    assert.equal(calls, 3);
    assert.equal(keys.length, 1200);
    assert.ok(unique(keys));
    assert.equal(r.cursor, CURSOR);
  });

  test("IG-1b poll later polls stay within maxItems and put changed things first", async () => {
    const tracked = {
      system: "github",
      kind: "pr",
      id: "example-org/tools#9000",
      role: "tracked",
    };
    const { plugin, ctx } = await started({
      ...paged(REVIEW, members("example-org/app", 600), { date: DATE2 }),
      [ASSIGNED]: found([], DATE2),
      [AUTHOR(CUTOFF)]: found([], DATE2),
      [issueUrl("example-org/tools", 9000)]: {
        status: 200,
        body: item("example-org/tools", 9000, {
          updated: "2026-11-29T09:05:00Z",
        }),
      },
      [timeline("example-org/tools", 9000)]: events([
        {
          event: "commented",
          created_at: "2026-11-29T09:05:00Z",
          user: { login: "ann" },
        },
      ]),
    });
    const r = await plugin.poll(
      {
        config: CONFIG,
        cursor: CURSOR,
        jobs: [{ id: "job-1", status: "active", refs: [tracked] }],
      },
      ctx,
    );
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
    assert.ok(r.items.length <= MAX_ITEMS);
    assert.equal(r.sets.review_requested.length, 600);
    const changed = r.items.find(
      (/** @type {any} */ i) => i.key === "example-org/tools#9000",
    );
    assert.deepEqual(changed?.event, {
      type: "commented",
      text: "ann commented",
      by: "ann",
    });
    assert.deepEqual(changed?.refs, [
      { system: "github", kind: "pr", id: "example-org/tools#9000" },
    ]);
    assert.notEqual(r.more, true);
    assert.equal(r.cursor, JSON.stringify({ since: "2026-11-29T09:15:00Z" }));
  });

  test("IG-1b poll later poll with more changes than maxItems returns more and continues from the same since", async () => {
    const changed = members("example-org/app", 600, {
      pr: false,
      updated: "2026-11-29T09:05:00Z",
    });
    /** @type {Record<string, Reply>} */
    const timelines = {};
    for (let n = 1; n <= 600; n++) {
      timelines[timeline("example-org/app", n)] = events([]);
    }
    const { plugin, ctx, requests } = await started({
      [REVIEW]: [found([], DATE2), found([], DATE3)],
      ...paged(ASSIGNED, changed, { date: DATE2 }),
      [AUTHOR(CUTOFF)]: found([], DATE2),
      ...timelines,
    });
    const first = await plugin.poll(
      { config: CONFIG, cursor: CURSOR, jobs: [] },
      ctx,
    );
    assert.equal(first.ok, true, JSON.stringify(first).slice(0, 300));
    assert.equal(first.more, true);
    assert.equal(first.items.length, MAX_ITEMS);
    assert.equal(JSON.parse(first.cursor).since, SINCE);
    assert.equal(
      requests.filter((q) => q.includes("/timeline?")).length,
      MAX_ITEMS,
    );
    requests.length = 0;
    const second = await plugin.poll(
      { config: CONFIG, cursor: first.cursor, jobs: [] },
      ctx,
    );
    assert.equal(second.ok, true);
    assert.notEqual(second.more, true);
    assert.equal(second.items.length, 100);
    assert.ok(requests.includes(AUTHOR(CUTOFF)));
    const keys = [...first.items, ...second.items].map(
      (/** @type {any} */ i) => i.key,
    );
    assert.equal(keys.length, 600);
    assert.ok(unique(keys));
    assert.equal(
      second.cursor,
      JSON.stringify({ since: "2026-11-29T09:15:00Z" }),
    );
  });

  test("GH-POLL-422 a search GitHub rejects with 422 leaves out its set and keeps the other searches' items", async () => {
    const { plugin, ctx } = await started({
      [REVIEW]: found([item("example-org/app", 7)], DATE),
      [ASSIGNED]: found([item("example-org/app", 8, { pr: false })], DATE),
      [ASSIGNED_PRS]: {
        status: 422,
        body: { message: "Validation Failed" },
      },
    });
    const r = await plugin.poll(
      { config: CONFIG, cursor: null, jobs: [] },
      ctx,
    );
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.items.map((/** @type {any} */ i) => i.key).sort(), [
      "example-org/app#7",
      "example-org/app#8",
    ]);
    assert.deepEqual(r.sets, { review_requested: ["example-org/app#7"] });
  });

  test("GH-POLL-422 assigned issues and assigned pull requests make one set", async () => {
    const { plugin, ctx } = await started({
      [REVIEW]: found([], DATE),
      [ASSIGNED]: found([item("example-org/app", 8, { pr: false })], DATE),
      [ASSIGNED_PRS]: found([item("example-org/app", 9)], DATE),
    });
    const r = await plugin.poll(
      { config: CONFIG, cursor: null, jobs: [] },
      ctx,
    );
    assert.deepEqual([...r.sets.assigned].sort(), [
      "example-org/app#8",
      "example-org/app#9",
    ]);
  });

  test("IG-1b poll gives invalid naming a search when GitHub rejects every one with 422", async () => {
    const no = { status: 422, body: { message: "Validation Failed" } };
    const { plugin, ctx } = await started({
      [REVIEW]: no,
      [ASSIGNED]: no,
      [ASSIGNED_PRS]: no,
    });
    const r = await plugin.poll(
      { config: CONFIG, cursor: null, jobs: [] },
      ctx,
    );
    assert.equal(r.ok, false);
    assert.equal(r.code, "invalid");
    assert.equal(r.field, "/config");
    assert.match(r.reason, /review_requested/);
  });
});

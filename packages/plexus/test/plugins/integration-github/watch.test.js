// GH-1: integration-github options watch, ignore_authors and own_pr_events,
// driven through a fake ctx.http and the injected clock.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createPlugin } from "../../../plugins/integration-github/src/plugin.js";
import { createClock } from "../../helpers/index.js";

const API = "https://api.github.com";
const REPO = "example-org/app";
const SECRETS = { github_token: "github-fake-token-0003" };
const CURSOR = JSON.stringify({ since: "2026-11-29T09:00:00Z" });
const CUTOFF = "2026-11-29T08:58:00Z";
const DATE = "Sun, 29 Nov 2026 09:15:00 GMT";

/** @param {Record<string, any>} routes */
function fakeCtx(routes) {
  /** @type {string[]} */
  const requests = [];
  const ctx = {
    log: { info() {}, warn() {}, error() {} },
    /** @param {string} url @param {any} [options] */
    async http(url, options = {}) {
      const key = `${(options.method ?? "GET").toUpperCase()} ${url}`;
      requests.push(key);
      const r = routes[key];
      if (!r) throw new Error(`unexpected ${key}`);
      return {
        status: r.status,
        ok: r.status < 300,
        headers: new Headers(r.headers ?? {}),
        async json() {
          return structuredClone(r.body);
        },
      };
    },
    async exec() {
      throw new Error("no commands expected");
    },
  };
  return { ctx: /** @type {any} */ (ctx), requests };
}

/** @param {Record<string, any>} routes @param {Record<string, any>} config */
async function started(routes, config) {
  const { ctx, requests } = fakeCtx({
    [`GET ${API}/user`]: { status: 200, body: { login: "octo-me" } },
    ...routes,
  });
  const clock = createClock("2026-11-29T09:30:00Z");
  const plugin = createPlugin({ now: () => clock.nowMs() });
  await plugin.init({ config, secrets: SECRETS }, ctx);
  requests.length = 0;
  return { plugin, ctx, requests };
}

// No `repos` in these configs: the searches are not scoped.
/** @param {string} q */
const search = (q) =>
  `GET ${API}/search/issues?q=${encodeURIComponent(q)}&sort=updated&order=desc&per_page=100`;
const REVIEW = search("is:pr is:open review-requested:octo-me");
const ASSIGNED = search("is:issue is:open assignee:octo-me");
const ASSIGNED_PRS = search("is:pr is:open assignee:octo-me");
const AUTHOR = search(`is:pr author:octo-me updated:>=${CUTOFF}`);
/** @param {number} n */
const timeline = (n) =>
  `GET ${API}/repos/${REPO}/issues/${n}/timeline?per_page=100`;

/** @param {number} n @param {any} [over] */
function item(n, over = {}) {
  return {
    number: n,
    title: `Item ${n}`,
    html_url: `https://github.com/${REPO}/pull/${n}`,
    repository_url: `${API}/repos/${REPO}`,
    state: "open",
    user: { login: over.user ?? "someone" },
    created_at: "2026-11-01T08:00:00Z",
    updated_at: over.updated ?? "2026-11-29T09:10:00Z",
    pull_request: { merged_at: null },
  };
}

/** @param {any[]} items */
const found = (items) => ({
  status: 200,
  body: { total_count: items.length, incomplete_results: false, items },
  headers: { date: DATE },
});
/** @param {any[]} entries */
const events = (entries) => ({ status: 200, body: entries });

/** @param {any} plugin @param {any} ctx @param {any} config @param {string | null} cursor @param {any[]} [jobs] */
const poll = (plugin, ctx, config, cursor, jobs = []) =>
  plugin.poll({ config, cursor, jobs }, ctx);

describe("GH-1 watch", () => {
  test("GH-1 without watch every search runs and both sets are reported", async () => {
    const config = { me: "octo-me" };
    const { plugin, ctx, requests } = await started(
      {
        [REVIEW]: found([item(1)]),
        [ASSIGNED]: found([]),
        [ASSIGNED_PRS]: found([]),
        [AUTHOR]: found([]),
        [timeline(1)]: events([]),
      },
      config,
    );
    const r = await poll(plugin, ctx, config, CURSOR);
    assert.deepEqual(requests.slice(0, 4), [
      REVIEW,
      ASSIGNED,
      ASSIGNED_PRS,
      AUTHOR,
    ]);
    assert.deepEqual(Object.keys(r.sets), ["review_requested", "assigned"]);
  });

  test("GH-1 watch own_prs runs only the author search and reports no set", async () => {
    const config = { me: "octo-me", watch: ["own_prs"] };
    const { plugin, ctx, requests } = await started(
      { [AUTHOR]: found([]) },
      config,
    );
    const later = await poll(plugin, ctx, config, CURSOR);
    assert.deepEqual(requests, [AUTHOR]);
    assert.deepEqual(later.sets, {});
    requests.length = 0;
    const first = await poll(plugin, ctx, config, null);
    assert.deepEqual(requests, []);
    assert.equal(first.ok, true);
  });

  test("GH-1 watch review_requested runs only that search", async () => {
    const config = { me: "octo-me", watch: ["review_requested"] };
    const { plugin, ctx, requests } = await started(
      { [REVIEW]: found([]) },
      config,
    );
    const r = await poll(plugin, ctx, config, null);
    assert.deepEqual(requests, [REVIEW]);
    assert.deepEqual(r.sets, { review_requested: [] });
  });

  test("GH-1 an empty watch runs no search but still reads tracked refs", async () => {
    const config = { me: "octo-me", watch: [] };
    const tracked = `GET ${API}/repos/${REPO}/issues/7`;
    const { plugin, ctx, requests } = await started(
      {
        [tracked]: { status: 200, body: item(7) },
        [timeline(7)]: events([]),
      },
      config,
    );
    const jobs = [
      {
        refs: [
          { system: "github", kind: "pr", id: `${REPO}#7`, role: "tracked" },
        ],
      },
    ];
    const r = await poll(plugin, ctx, config, CURSOR, jobs);
    assert.deepEqual(requests.slice(0, 1), [tracked]);
    assert.deepEqual(r.sets, {});
    assert.deepEqual(
      r.items.map((/** @type {any} */ i) => i.key),
      [`${REPO}#7`],
    );
  });
});

describe("GH-1 ignore_authors", () => {
  test("GH-1 items by ignored authors are dropped, with globs, case-insensitively", async () => {
    const config = {
      me: "octo-me",
      watch: ["review_requested"],
      ignore_authors: ["Dependabot[bot]", "renovate*", "*-bot"],
    };
    const { plugin, ctx } = await started(
      {
        [REVIEW]: found([
          item(1, { user: "dependabot[bot]" }),
          item(2, { user: "Renovate-Helper" }),
          item(3, { user: "ci-bot" }),
          item(4, { user: "ann" }),
        ]),
      },
      config,
    );
    const r = await poll(plugin, ctx, config, null);
    assert.deepEqual(
      r.items.map((/** @type {any} */ i) => i.key),
      [`${REPO}#4`],
    );
    assert.deepEqual(r.sets, { review_requested: [`${REPO}#4`] });
  });

  test("GH-1 a tracked ref by an ignored author still reports", async () => {
    const config = {
      me: "octo-me",
      watch: ["review_requested"],
      ignore_authors: ["*[bot]"],
    };
    const { plugin, ctx } = await started(
      { [REVIEW]: found([item(1, { user: "dependabot[bot]" })]) },
      config,
    );
    const jobs = [
      {
        refs: [
          { system: "github", kind: "pr", id: `${REPO}#1`, role: "tracked" },
        ],
      },
    ];
    const r = await poll(plugin, ctx, config, null, jobs);
    assert.deepEqual(
      r.items.map((/** @type {any} */ i) => i.key),
      [`${REPO}#1`],
    );
  });

  test("GH-1 comments and reviews by ignored authors raise no event", async () => {
    const config = {
      me: "octo-me",
      watch: ["review_requested"],
      ignore_authors: ["*[bot]"],
    };
    const { plugin, ctx } = await started(
      {
        [REVIEW]: found([item(1), item(2)]),
        [timeline(1)]: events([
          {
            event: "commented",
            created_at: "2026-11-29T09:05:00Z",
            user: { login: "ci[bot]" },
          },
          {
            event: "reviewed",
            submitted_at: "2026-11-29T09:06:00Z",
            state: "commented",
            user: { login: "scan[bot]" },
          },
        ]),
        [timeline(2)]: events([
          {
            event: "commented",
            created_at: "2026-11-29T09:05:00Z",
            user: { login: "ci[bot]" },
          },
          {
            event: "commented",
            created_at: "2026-11-29T09:04:00Z",
            user: { login: "ann" },
          },
        ]),
      },
      config,
    );
    const r = await poll(plugin, ctx, config, CURSOR);
    assert.equal(r.items[0].event, undefined);
    assert.deepEqual(r.items[1].event, {
      type: "commented",
      text: "ann commented",
      by: "ann",
    });
  });
});

describe("GH-1 own pull requests", () => {
  const mine = () => item(5, { user: "octo-me" });
  const pull = `GET ${API}/repos/${REPO}/pulls/5`;
  const checks = `GET ${API}/repos/${REPO}/commits/abc123/check-runs?per_page=100`;
  const routes = () => ({
    [AUTHOR]: found([mine()]),
    [timeline(5)]: events([
      {
        event: "commented",
        created_at: "2026-11-29T09:05:00Z",
        user: { login: "ann" },
      },
      {
        event: "commented",
        created_at: "2026-11-29T09:08:00Z",
        user: { login: "octo-me" },
      },
      {
        event: "closed",
        created_at: "2026-11-29T09:09:00Z",
        actor: { login: "ann" },
      },
    ]),
    [pull]: { status: 200, body: { head: { sha: "abc123" } } },
    [checks]: {
      status: 200,
      body: {
        check_runs: [
          {
            name: "build",
            status: "completed",
            conclusion: "failure",
            completed_at: "2026-11-29T09:07:00Z",
          },
        ],
      },
    },
  });

  test("GH-1 a comment by someone else and failed checks are events; your own comment is not", async () => {
    const config = {
      me: "octo-me",
      watch: ["own_prs"],
      own_pr_events: ["commented", "checks_failed"],
    };
    const { plugin, ctx } = await started(routes(), config);
    const r = await poll(plugin, ctx, config, CURSOR);
    assert.deepEqual(r.items[0].event, {
      type: "checks_failed",
      text: "CI failed: build",
    });
    const only = { ...config, own_pr_events: ["commented"] };
    const again = await poll(plugin, ctx, only, CURSOR);
    assert.deepEqual(again.items[0].event, {
      type: "commented",
      text: "ann commented",
      by: "ann",
    });
  });

  test("GH-1 unset own_pr_events reports every type and the item still updates when all are filtered out", async () => {
    const config = { me: "octo-me", watch: ["own_prs"] };
    const { plugin, ctx } = await started(routes(), config);
    const all = await poll(plugin, ctx, config, CURSOR);
    assert.equal(all.items[0].event.type, "closed");
    const none = await poll(
      plugin,
      ctx,
      { ...config, own_pr_events: ["merged"] },
      CURSOR,
    );
    assert.equal(none.items.length, 1);
    assert.equal(none.items[0].event, undefined);
  });
});

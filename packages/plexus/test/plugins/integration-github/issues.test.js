// GitHub issues as a tracker: the repositories to follow, what a ref shows,
// a project's watch, and creating, editing, closing and reopening.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createPlugin } from "../../../plugins/integration-github/src/plugin.js";
import { validate } from "../../../src/core/schemas/index.js";

const API = "https://api.github.com";
const REPO = "example-org/app";
const ISSUES = `${API}/repos/${REPO}/issues`;
const DATE = "Sun, 29 Nov 2026 09:15:00 GMT";

/** @param {number} n @param {Record<string, any>} [over] */
const issue = (n, over = {}) => ({
  number: n,
  title: `Issue ${n}`,
  html_url: `https://github.com/${REPO}/issues/${n}`,
  repository_url: `${API}/repos/${REPO}`,
  state: "open",
  user: { login: "someone" },
  created_at: "2026-11-01T08:00:00Z",
  updated_at: "2026-11-02T08:00:00Z",
  labels: [],
  assignees: [],
  ...over,
});

/** @param {any} body @param {number} [status] */
const reply = (body, status = 200) => ({ status, body });
/** @param {any[]} items */
const results = (items) => reply({ total_count: items.length, items });
/** @param {string} q */
const search = (q) =>
  `GET ${API}/search/issues?q=${encodeURIComponent(q)}&sort=updated&order=desc&per_page=100`;
/** @param {number} n */
const subs = (n) => `GET ${ISSUES}/${n}/sub_issues?per_page=100&page=1`;
/** @param {number} n */
const ref = (n) => ({ system: "github", kind: "issue", id: `${REPO}#${n}` });

/**
 * @param {Record<string, {status: number, body: any}>} routes
 * @param {Record<string, any>} [config]
 */
async function started(routes, config = { me: "octo-me" }) {
  /** @type {{key: string, body: any}[]} */
  const requests = [];
  const ctx = /** @type {any} */ ({
    log: { info() {}, warn() {}, error() {} },
    /** @param {string} url @param {any} [o] */
    async http(url, o = {}) {
      const key = `${o.method ?? "GET"} ${url}`;
      requests.push({ key, body: o.body ? JSON.parse(o.body) : undefined });
      const r = key.endsWith("/user")
        ? reply({ login: "octo-me" })
        : routes[key];
      if (!r) throw new Error(`unexpected ${key}`);
      return {
        status: r.status,
        ok: r.status < 300,
        headers: new Headers({ date: DATE }),
        json: async () => structuredClone(r.body),
      };
    },
  });
  const plugin = /** @type {any} */ (
    createPlugin({ now: () => Date.parse("2026-11-29T09:30:00Z") })
  );
  const secrets = { github_token: "github-fake-token-0009" };
  assert.deepEqual(await plugin.init({ config, secrets }, ctx), { ok: true });
  requests.length = 0;
  return { plugin, ctx, requests, config };
}

test("iter:GH-ISSUES-2 the open issues of issue_repos reach the inbox, whatever repos and watch say", async () => {
  const q = search("is:issue is:open repo:example-org/app repo:other/tools");
  const config = {
    me: "octo-me",
    repos: ["example-org/web"],
    watch: ["review_requested"],
    issue_repos: ["example-org/app", "other/tools"],
  };
  const { plugin, ctx } = await started(
    {
      [q]: results([issue(1), issue(2)]),
      [search("is:pr is:open review-requested:octo-me repo:example-org/web")]:
        results([]),
    },
    config,
  );
  const r = await plugin.poll({ config, cursor: null, jobs: [] }, ctx);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(
    r.items.map((/** @type {any} */ i) => [i.key, i.kind]),
    [
      [`${REPO}#1`, "issue"],
      [`${REPO}#2`, "issue"],
    ],
  );
  assert.deepEqual(r.sets, {
    review_requested: [],
    repo_issues: [`${REPO}#1`, `${REPO}#2`],
  });
});

test("iter:GH-ISSUES-3 each account searches the issue_repos it covers, even when repos gives it nothing", async () => {
  const config = {
    accounts: [
      { me: "octo-me", owners: ["example-org"], token_secret: "github_token" },
      { me: "octo-me", owners: ["*"], token_secret: "github_token" },
    ],
    repos: ["example-org/web"],
    watch: ["review_requested"],
    issue_repos: ["other/tools"],
  };
  const { plugin, ctx, requests } = await started(
    {
      [search("is:pr is:open review-requested:octo-me repo:example-org/web")]:
        results([]),
      [search("is:issue is:open repo:other/tools")]: results([]),
    },
    config,
  );
  const r = await plugin.poll({ config, cursor: null, jobs: [] }, ctx);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(requests.length, 2);
});

test("iter:GH-ISSUES-4 an open issue's ref shows who has it and whether a label says blocked", async () => {
  const { plugin, ctx } = await started({
    [`GET ${ISSUES}/1`]: reply(
      issue(1, {
        assignees: [{ login: "ana" }, { login: "ben" }],
        labels: [{ name: "status: Blocked" }],
      }),
    ),
    [`GET ${ISSUES}/2`]: reply(issue(2, { labels: [{ name: "unblocked" }] })),
  });
  const r = await plugin.refs.get({ refs: [ref(1), ref(2)] }, ctx);
  assert.equal(r.items[0].assignee, "ana, ben");
  assert.equal(r.items[0].blocked, true);
  assert.equal("assignee" in r.items[1], false);
  assert.equal("blocked" in r.items[1], false);
});

test("iter:GH-ISSUES-5 watching an issue lists its sub-issues and theirs once each, open and closed", async () => {
  const { plugin, ctx } = await started({
    [subs(1)]: reply([issue(2), issue(3, { state: "closed" })]),
    [subs(2)]: reply([issue(4), issue(1)]),
    [subs(3)]: reply({}, 404),
    [subs(4)]: reply([]),
  });
  const r = await plugin.refs.watch({ watch: { children_of: ref(1) } }, ctx);
  assert.deepEqual(
    r.items.map((/** @type {any} */ i) => [i.ref.id, i.state]),
    [
      [`${REPO}#2`, "open"],
      [`${REPO}#3`, "closed"],
      [`${REPO}#4`, "open"],
    ],
  );
  assert.equal(r.complete, true);
  const checked = validate(
    "plugin/integration.schema.json#/$defs/refsWatchResult",
    r,
  );
  assert.ok(checked.ok, JSON.stringify(checked));

  const some = await plugin.refs.watch(
    { watch: { children_of: ref(1) }, max: 1 },
    ctx,
  );
  assert.equal(some.items.length, 1);
  assert.equal(some.complete, false);
});

test("iter:GH-ISSUES-6 a watch takes a repository or a search, and leaves out pull requests", async () => {
  const { plugin, ctx } = await started({
    [search(`is:issue is:open repo:${REPO}`)]: results([issue(5)]),
    [search(`is:issue repo:${REPO} label:bug`)]: results([
      issue(6),
      issue(7, { pull_request: {} }),
    ]),
    [search("is:issue nonsense:")]: reply({}, 422),
  });
  /** @param {any} watch */
  const ids = async (watch) =>
    (await plugin.refs.watch({ watch }, ctx)).items.map(
      (/** @type {any} */ i) => i.ref.id,
    );
  const repo = { system: "github", kind: "repo", id: REPO };
  assert.deepEqual(await ids({ children_of: repo }), [`${REPO}#5`]);
  assert.deepEqual(await ids({ query: `repo:${REPO} label:bug` }), [
    `${REPO}#6`,
  ]);
  const bad = await plugin.refs.watch({ watch: { query: "nonsense:" } }, ctx);
  assert.deepEqual([bad.code, bad.field], ["invalid", "/watch/query"]);
  const pr = await plugin.refs.watch(
    { watch: { children_of: { ...ref(1), kind: "pr" } } },
    ctx,
  );
  assert.deepEqual([pr.code, pr.field], ["invalid", "/watch/children_of"]);
});

test("iter:GH-ISSUES-7 issue.create checks the repository and labels, shows them, and posts the issue", async () => {
  const { plugin, ctx, requests } = await started({
    [`GET ${API}/repos/${REPO}`]: reply({ has_issues: true }),
    [`GET ${API}/repos/${REPO}/labels/needs%20triage`]: reply({}),
    [`GET ${API}/repos/${REPO}/labels/nope`]: reply({}, 404),
    [`GET ${API}/repos/other/quiet`]: reply({ has_issues: false }),
    [`POST ${ISSUES}`]: reply(issue(9), 201),
  });
  const draft = {
    action: "issue.create",
    target: { repo: REPO },
    content: {
      title: "Crash on start",
      body: "Steps",
      labels: ["needs triage"],
    },
  };
  assert.equal((await plugin.actions.validate(draft, ctx)).ok, true);
  const { preview } = await plugin.actions.preview(draft, ctx);
  assert.equal(preview.title, "Open issue: Crash on start");
  assert.equal(preview.text, "Steps");
  assert.deepEqual(preview.lines, ["Labels: needs triage", "Assignees: none"]);
  const sent = await plugin.actions.send(draft, ctx);
  assert.deepEqual(sent, {
    ok: true,
    url: `https://github.com/${REPO}/issues/9`,
    external_id: `${REPO}#9`,
  });
  assert.deepEqual(requests.at(-1)?.body, draft.content);

  const label = await plugin.actions.validate(
    { ...draft, content: { title: "x", labels: ["nope"] } },
    ctx,
  );
  assert.equal(label.field, "/content/labels/0");
  const off = await plugin.actions.validate(
    { ...draft, target: { repo: "other/quiet" }, content: { title: "x" } },
    ctx,
  );
  assert.equal(off.field, "/target/repo");
});

test("iter:GH-ISSUES-8 issue.edit shows what changes and sends only the named fields", async () => {
  const { plugin, ctx, requests } = await started({
    [`GET ${ISSUES}/1`]: reply(issue(1, { labels: [{ name: "bug" }] })),
    [`GET ${ISSUES}/2`]: reply(issue(2, { pull_request: {} })),
    [`PATCH ${ISSUES}/1`]: reply(issue(1)),
  });
  const draft = {
    action: "issue.edit",
    target: { repo: REPO, number: 1 },
    content: { title: "Better title", labels: [] },
  };
  assert.equal((await plugin.actions.validate(draft, ctx)).ok, true);
  const { preview } = await plugin.actions.preview(draft, ctx);
  assert.deepEqual(preview.lines, [
    "Title: Issue 1 → Better title",
    "Labels: bug → none",
  ]);
  assert.equal(
    (await plugin.actions.send(draft, ctx)).external_id,
    `${REPO}#1`,
  );
  assert.deepEqual(requests.at(-1)?.body, draft.content);

  const pr = { ...draft, target: { repo: REPO, number: 2 } };
  assert.equal(
    (await plugin.actions.validate(pr, ctx)).field,
    "/target/number",
  );
  const none = await plugin.actions.validate({ ...draft, content: {} }, ctx);
  assert.equal(none.code, "invalid");
});

test("iter:GH-ISSUES-9 issue.close and issue.reopen need the other state, and closing says why", async () => {
  const { plugin, ctx, requests } = await started({
    [`GET ${ISSUES}/1`]: reply(issue(1)),
    [`GET ${ISSUES}/2`]: reply(issue(2, { state: "closed" })),
    [`PATCH ${ISSUES}/1`]: reply(issue(1)),
    [`PATCH ${ISSUES}/2`]: reply(issue(2)),
  });
  /** @param {string} action @param {number} number @param {any} [more] */
  const draft = (action, number, more) => ({
    action,
    target: { repo: REPO, number, ...more },
    content: "",
  });
  /** @param {any} d */
  const check = (d) => plugin.actions.validate(d, ctx);
  assert.equal(
    (await check(draft("issue.close", 1))).target.reason,
    "completed",
  );
  assert.equal((await check(draft("issue.reopen", 2))).ok, true);
  assert.equal((await check(draft("issue.close", 2))).code, "conflict");
  assert.equal((await check(draft("issue.reopen", 1))).code, "conflict");

  await plugin.actions.send(
    draft("issue.close", 1, { reason: "not_planned" }),
    ctx,
  );
  assert.deepEqual(requests.at(-1)?.body, {
    state: "closed",
    state_reason: "not_planned",
  });
  await plugin.actions.send(draft("issue.reopen", 2), ctx);
  assert.deepEqual(requests.at(-1)?.body, { state: "open" });
});

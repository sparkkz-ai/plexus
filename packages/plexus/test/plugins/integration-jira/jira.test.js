// IJ-1: integration-jira skeleton (plugin/integration.md 1, 2, 4 and 6),
// driven through the SDK context replaying the recorded fixtures.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createContext } from "plexus-plugin-sdk";
import { loadTestInputs, validateManifest } from "plexus-plugin-testkit";
import { createPlugin } from "../../../plugins/integration-jira/src/plugin.js";
import {
  compileCustomSchema,
  validate,
} from "../../../src/core/schemas/index.js";

const PKG = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../plugins/integration-jira",
);
const SCHEMA = "https://plexus.dev/schemas/plugin/integration.schema.json";
const API = "https://tracker.example.com/rest/api/2";
const inputs = loadTestInputs(PKG);
const CONFIG = inputs.config["integration-jira"];
const SECRETS = inputs.secrets;
const SCENARIOS = inputs.scenarios["integration-jira"];
const RECORDED = JSON.parse(
  fs.readFileSync(
    path.join(PKG, "test", "fixtures", "integration-jira", "http.json"),
    "utf8",
  ),
).interactions;

/** @param {string} [key] */
const issueUrl = (key = "ABC-12") =>
  `${API}/issue/${key}?fields=summary,status,parent`;

/** The read `refs.get` makes, which also asks for the assignee. @param {string} key */
const lookupUrl = (key) => `${issueUrl(key)},assignee`;

/**
 * A temporary replay folder holding `interactions` with no delays.
 * @param {import("node:test").TestContext} t @param {any[]} interactions
 */
function replayDir(t, interactions) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "px-"));
  t.after(() =>
    fs.rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }),
  );
  const undelayed = interactions.map((i) => ({ ...i, delay_ms: 0 }));
  fs.writeFileSync(
    path.join(dir, "http.json"),
    `${JSON.stringify({ interactions: undelayed })}\n`,
  );
  return dir;
}

/**
 * The plugin after init, with an SDK context that replays `interactions` and
 * records every request and log line.
 * @param {import("node:test").TestContext} t
 * @param {{interactions?: any[], secrets?: any, config?: any}} [o]
 */
async function start(t, o = {}) {
  const dir = replayDir(t, o.interactions ?? RECORDED);
  let logged = "";
  const stderr = new Writable({
    write(chunk, _enc, done) {
      logged += String(chunk);
      done();
    },
  });
  const params = {
    config: o.config ?? CONFIG,
    secrets: o.secrets ?? SECRETS,
    test: { replay_dir: dir },
  };
  const base = createContext(params, { stderr });
  /** @type {{method: string, url: string, headers: any, body?: any}[]} */
  const requests = [];
  const ctx = {
    ...base,
    /** @param {string} url @param {any} [options] */
    http(url, options = {}) {
      requests.push({
        method: String(options.method ?? "GET").toUpperCase(),
        url: String(url),
        headers: options.headers ?? {},
        ...(options.body === undefined
          ? {}
          : { body: JSON.parse(String(options.body)) }),
      });
      return base.http(url, options);
    },
  };
  const plugin = createPlugin();
  const init = await plugin.init(params, /** @type {any} */ (ctx));
  return {
    plugin,
    init,
    ctx: /** @type {any} */ (ctx),
    requests,
    logged: () => logged,
  };
}

/** @param {string} url @param {number} status @param {any} [body] @param {Record<string, string>} [headers] */
const reply = (url, status, body = {}, headers = {}) => ({
  request: { method: "GET", url },
  response: { status, headers, body },
});

const ME = RECORDED[0];

test("plan:IJ-1-1 the manifest, config schema and kit inputs are valid", async () => {
  const m = await validateManifest(PKG);
  assert.ok(m.ok, JSON.stringify(m.problems));
  assert.equal(m.manifest.id, "integration-jira");
  assert.deepEqual(
    m.manifest.plugins.map((/** @type {any} */ p) => [p.id, p.interface]),
    [["integration-jira", "integration"]],
  );
  assert.deepEqual(
    m.manifest.secrets.map((/** @type {any} */ s) => s.name),
    ["tracker_token"],
  );
  const schema = JSON.parse(
    fs.readFileSync(path.join(PKG, "config.schema.json"), "utf8"),
  );
  const check = compileCustomSchema(schema);
  assert.equal(check(CONFIG).ok, true);
  assert.equal(check({ ...CONFIG, projects: [] }).ok, false);
  assert.equal(check({ ...CONFIG, projects: ["abc"] }).ok, false);
  const { projects: _p, ...noProjects } = CONFIG;
  assert.equal(check(noProjects).ok, false);
  assert.equal(check({ ...CONFIG, extra: 1 }).ok, false);
});

test("plan:IJ-1-2 refs.parse finds configured keys and URLs only, in order", async (t) => {
  const { plugin, ctx, requests } = await start(t);
  requests.length = 0;
  for (const e of SCENARIOS["refs.parse"]) {
    const r = await plugin.refs.parse({ text: e.text }, ctx);
    assert.deepEqual(r, { ok: true, refs: e.refs });
    assert.ok(validate(`${SCHEMA}#/$defs/refsParseResult`, r).ok);
  }
  const many = Array.from({ length: 120 }, (_, i) => `ABC-${i + 1}`).join(" ");
  const r = await plugin.refs.parse({ text: `${many} ABC-1` }, ctx);
  assert.equal(r.refs.length, 100);
  assert.equal(r.refs[0].id, "ABC-1");
  assert.equal(r.refs[99].id, "ABC-100");
  const glued = await plugin.refs.parse(
    { text: "XABC-1 ABC-1x ABC-0 DEF-007" },
    ctx,
  );
  assert.deepEqual(glued, { ok: true, refs: [] });
  assert.deepEqual(requests, [], "parsing makes no request");
  for (const text of [1, null, "x".repeat(100001)]) {
    const bad = await plugin.refs.parse({ text }, ctx);
    assert.equal(bad.ok, false);
    assert.equal(bad.code, "invalid");
    assert.equal(bad.field, "/text");
  }
});

test("plan:IJ-1-3 refs.get maps recorded issues and keeps input order", async (t) => {
  const { plugin, ctx, requests } = await start(t);
  requests.length = 0;
  const refs = SCENARIOS["refs.get"][0].refs;
  const r = await plugin.refs.get({ refs }, ctx);
  assert.ok(validate(`${SCHEMA}#/$defs/refsGetResult`, r).ok);
  assert.deepEqual(r, {
    ok: true,
    items: [
      {
        ref: refs[0],
        ok: true,
        title: "Use Node 22 in CI",
        state: "active",
        state_label: "In Review",
        url: "https://tracker.example.com/browse/ABC-12",
        parent: { system: "jira", kind: "issue", id: "ABC-1" },
        assignee: "Ada Example",
      },
      {
        ref: refs[1],
        ok: true,
        title: "CI upgrades",
        state: "open",
        state_label: "To Do",
        url: "https://tracker.example.com/browse/ABC-1",
      },
      {
        ref: refs[2],
        ok: true,
        title: "Drop Node 18",
        state: "closed",
        state_label: "Done",
        url: "https://tracker.example.com/browse/DEF-3",
      },
      { ref: refs[3], ok: false, code: "not_found" },
    ],
  });
  assert.ok(requests.every((q) => q.method === "GET"));
  assert.deepEqual(
    requests.map((q) => q.url).sort(),
    ["ABC-12", "ABC-1", "DEF-3", "ABC-404"].map(lookupUrl).sort(),
  );
});

test("plan:IJ-1-3 refs.get refuses bad refs and maps failures", async (t) => {
  const { plugin, ctx, requests } = await start(t, {
    interactions: [
      ME,
      reply(lookupUrl("ABC-12"), 503),
      reply(lookupUrl("ABC-1"), 401),
      reply(lookupUrl("ABC-2"), 429, {}, { "retry-after": "17" }),
    ],
  });
  requests.length = 0;
  const ref = (/** @type {string} */ id) => ({
    system: "jira",
    kind: "issue",
    id,
  });
  for (const [params, field] of [
    [{ refs: [] }, "/refs"],
    [{ refs: "ABC-12" }, "/refs"],
    [{ refs: Array.from({ length: 51 }, () => ref("ABC-12")) }, "/refs"],
    [
      { refs: [ref("ABC-12"), { ...ref("ABC-1"), system: "github" }] },
      "/refs/1",
    ],
    [{ refs: [{ ...ref("ABC-12"), kind: "epic" }] }, "/refs/0"],
    [{ refs: [ref("abc-12")] }, "/refs/0"],
  ]) {
    const r = await plugin.refs.get(params, ctx);
    assert.equal(r.code, "invalid", JSON.stringify(params));
    assert.equal(r.field, field);
  }
  assert.deepEqual(requests, []);
  const r = await plugin.refs.get({ refs: [ref("ABC-12"), ref("ABC-1")] }, ctx);
  assert.deepEqual(r, {
    ok: true,
    items: [
      { ref: ref("ABC-12"), ok: false, code: "unavailable" },
      { ref: ref("ABC-1"), ok: false, code: "unauthorized" },
    ],
  });
  const limited = await plugin.refs.get({ refs: [ref("ABC-2")] }, ctx);
  assert.equal(limited.ok, false);
  assert.equal(limited.code, "rate_limited");
  assert.equal(limited.retry_after_s, 17);
  const offline = await plugin.refs.get({ refs: [ref("ABC-3")] }, ctx);
  assert.deepEqual(offline.items, [
    { ref: ref("ABC-3"), ok: false, code: "unavailable" },
  ]);
});

test("plan:IJ-1-4 actions.list declares the five actions with compiling schemas", async (t) => {
  const { plugin, ctx } = await start(t);
  const r = await plugin.actions.list({}, ctx);
  assert.ok(validate(`${SCHEMA}#/$defs/actionsListResult`, r).ok);
  assert.deepEqual(
    r.actions.map((/** @type {any} */ a) => a.name),
    [
      "comment.add",
      "issue.transition",
      "issue.edit",
      "issue.create",
      "issue.link",
    ],
  );
  /** @type {Record<string, (v: unknown) => {ok: boolean}>} */
  const check = {};
  /** @type {Record<string, (v: unknown) => {ok: boolean}>} */
  const checkContent = {};
  for (const a of r.actions) {
    assert.equal(a.target_schema.type, "object");
    check[a.name] = compileCustomSchema(a.target_schema);
    checkContent[a.name] = compileCustomSchema(a.content_schema);
  }
  for (const d of SCENARIOS["actions.valid"]) {
    assert.ok(check[d.action](d.target).ok, JSON.stringify(d));
    assert.ok(checkContent[d.action](d.content).ok, JSON.stringify(d));
  }
  for (const d of SCENARIOS["actions.invalid"])
    assert.ok(check[d.action](d.target).ok, JSON.stringify(d));
  /** @type {[string, any][]} */
  const wrong = [
    ["comment.add", {}],
    ["comment.add", { key: "ABC-12", extra: "x" }],
    ["comment.add", { key: 12 }],
    ["issue.transition", { key: "ABC-12" }],
    ["issue.edit", { key: "ABC-12", field: "summary" }],
    ["issue.create", { project: "ABC" }],
    ["issue.create", { type: "Task" }],
    ["issue.create", { project: "ABC", type: "Task", parent: 1 }],
    ["issue.link", { type: "Blocks", inward: "ABC-1" }],
    ["issue.link", { type: "Blocks", inward: "ABC-1", outward: "abc" }],
  ];
  for (const [name, target] of wrong) {
    assert.equal(
      check[name](target).ok,
      false,
      `${name} ${JSON.stringify(target)}`,
    );
  }
  /** @type {[string, any][]} */
  const wrongContent = [
    ["comment.add", ""],
    ["comment.add", { type: "doc" }],
    ["issue.edit", {}],
    ["issue.edit", { field: "summary" }],
    ["issue.edit", { labels: ["two words"] }],
    ["issue.edit", { fields: { summary: "x" } }],
    ["issue.edit", { fields: { customfield_1: null } }],
    ["issue.create", { description: "x" }],
    ["issue.create", { summary: "x", parent: "ABC-1" }],
    ["issue.create", { summary: "two\nlines" }],
    ["issue.link", "x"],
  ];
  for (const [name, content] of wrongContent) {
    assert.equal(
      checkContent[name](content).ok,
      false,
      `${name} ${JSON.stringify(content)}`,
    );
  }
});

test("plan:IJ-1-5 actions.validate replays the recorded checks with GET only", async (t) => {
  const { plugin, ctx, requests } = await start(t);
  requests.length = 0;
  const draft = (/** @type {any} */ e) => ({
    action: e.action,
    target: e.target,
    content: e.content,
  });
  for (const e of SCENARIOS["actions.valid"]) {
    const r = await plugin.actions.validate(draft(e), ctx);
    assert.deepEqual(r, { ok: true }, JSON.stringify(e));
    assert.ok(validate(`${SCHEMA}#/$defs/validateResult`, r).ok);
  }
  for (const e of SCENARIOS["actions.invalid"]) {
    const r = await plugin.actions.validate(draft(e), ctx);
    assert.equal(r.ok, false, JSON.stringify(e));
    assert.equal(r.code, "invalid");
    assert.equal(r.field, e.field);
    assert.equal(typeof r.reason, "string");
  }
  assert.ok(requests.length > 0);
  assert.ok(requests.every((q) => q.method === "GET"));
  assert.ok(requests.every((q) => q.url.startsWith(`${API}/`)));
});

test("plan:IJ-1-5 actions.validate refuses malformed drafts without a request", async (t) => {
  const { plugin, ctx, requests } = await start(t, { interactions: [ME] });
  requests.length = 0;
  for (const [params, field] of [
    [{ action: 1, target: { key: "ABC-12" }, content: "" }, "/action"],
    [
      { action: "issue.delete", target: { key: "ABC-12" }, content: "" },
      "/action",
    ],
    [{ action: "comment.add", target: "ABC-12", content: "" }, "/target"],
    [
      { action: "comment.add", target: { key: "ABC-12" }, content: 3 },
      "/content",
    ],
    [{ action: "comment.add", target: {}, content: "" }, "/target/key"],
    [
      { action: "comment.add", target: { key: "abc 12" }, content: "" },
      "/target/key",
    ],
    [
      {
        action: "issue.transition",
        target: { key: "ABC-12", to: 5 },
        content: "",
      },
      "/target/to",
    ],
    [
      { action: "issue.edit", target: { key: "ABC-12" }, content: "" },
      "/content",
    ],
    [
      { action: "issue.edit", target: { key: "ABC-12" }, content: {} },
      "/content",
    ],
    [
      {
        action: "issue.edit",
        target: { key: "ABC-12" },
        content: { fields: { Team: "x" } },
      },
      "/content/fields/Team",
    ],
    [
      {
        action: "issue.edit",
        target: { key: "ABC-12" },
        content: { labels: ["a b"] },
      },
      "/content/labels/0",
    ],
    [
      {
        action: "issue.create",
        target: { project: "ABC", type: "Task" },
        content: { description: "x" },
      },
      "/content/summary",
    ],
    [
      {
        action: "issue.link",
        target: { type: "Blocks", inward: "ABC-1", outward: "ABC-1" },
        content: "",
      },
      "/target/outward",
    ],
    [
      {
        action: "issue.link",
        target: { type: "Blocks", inward: "ABC-1", outward: "ABC-2" },
        content: "x",
      },
      "/content",
    ],
    [
      {
        action: "issue.create",
        target: { project: "abc", type: "Task" },
        content: "",
      },
      "/target/project",
    ],
    [
      { action: "issue.create", target: { project: "ABC" }, content: "" },
      "/target/type",
    ],
  ]) {
    const r = await plugin.actions.validate(params, ctx);
    assert.equal(r.code, "invalid", JSON.stringify(params));
    assert.equal(r.field, field, JSON.stringify(params));
  }
  assert.deepEqual(requests, []);
});

test("plan:IJ-1-5 actions.validate maps failures of the tracker", async (t) => {
  const { plugin, ctx } = await start(t, {
    interactions: [
      ME,
      reply(issueUrl("ABC-12"), 401),
      reply(`${API}/issue/ABC-12/transitions`, 429, {}, { "retry-after": "9" }),
      reply(`${API}/project/ABC`, 404),
      reply(`${API}/issue/ABC-12/editmeta`, 500),
    ],
  });
  const v = (
    /** @type {string} */ action,
    /** @type {any} */ target,
    /** @type {any} */ content = "x",
  ) => plugin.actions.validate({ action, target, content }, ctx);
  assert.equal(
    (await v("comment.add", { key: "ABC-12" })).code,
    "unauthorized",
  );
  const limited = await v("issue.transition", { key: "ABC-12", to: "Done" });
  assert.equal(limited.code, "rate_limited");
  assert.equal(limited.retry_after_s, 9);
  const project = await v(
    "issue.create",
    { project: "ABC", type: "Task" },
    { summary: "x" },
  );
  assert.equal(project.code, "invalid");
  assert.equal(project.field, "/target/project");
  assert.equal(
    (await v("issue.edit", { key: "ABC-12" }, { summary: "x" })).code,
    "unavailable",
  );
  assert.equal((await v("comment.add", { key: "ABC-99" })).code, "unavailable");
});

test("plan:IJ-1-6 init checks the token once and never fails when offline", async (t) => {
  const ok = await start(t);
  assert.deepEqual(ok.init, { ok: true });
  assert.deepEqual(
    ok.requests.map((q) => [q.method, q.url]),
    [["GET", `${API}/myself`]],
  );
  const token = SECRETS.tracker_token;
  assert.equal(ok.requests[0].headers.authorization, `Bearer ${token}`);

  const denied = await start(t, { interactions: [RECORDED[1]] });
  assert.equal(denied.init.ok, false);
  assert.equal(denied.init.code, "unauthorized");
  assert.ok(!denied.init.reason.includes(token));

  const offline = await start(t, { interactions: [] });
  assert.deepEqual(offline.init, { ok: true });

  const unset = await start(t, { secrets: {} });
  assert.equal(unset.init.code, "unauthorized");
  assert.deepEqual(unset.requests, []);

  for (const s of [ok, denied, offline, unset]) {
    assert.ok(!s.logged().includes(token), "the token is never logged");
  }
});

test("plan:IJ-1-7 the plugin declares poll, preview and send", async (t) => {
  const { plugin } = await start(t);
  assert.deepEqual(plugin.describe, {
    id: "integration-jira",
    interface: "integration",
    protocol: 1,
    version: "0.1.0",
    capabilities: {
      refs: true,
      poll: true,
      actions: true,
      watch: true,
      ref_kinds: ["issue"],
    },
    timeouts: { poll: 120000 },
    max_concurrency: 2,
  });
  assert.equal(typeof plugin.poll, "function");
  assert.equal(typeof plugin.actions.preview, "function");
  assert.equal(typeof plugin.actions.send, "function");
});

const POLL_SCHEMA = `${SCHEMA}#/$defs/pollResult`;
const JOBS = SCENARIOS.poll[1].jobs;

test("behaviour:JIRA-POLL-01 the first poll returns the assigned set without events", async (t) => {
  const { plugin, ctx, requests } = await start(t);
  requests.length = 0;
  const r = await plugin.poll(
    { config: CONFIG, cursor: null, jobs: JOBS },
    ctx,
  );
  assert.ok(validate(POLL_SCHEMA, r).ok, JSON.stringify(r));
  assert.deepEqual(
    r.items.map((/** @type {any} */ i) => i.key),
    ["ABC-1", "ABC-12", "ABC-31", "ABC-40"],
  );
  assert.ok(r.items.every((/** @type {any} */ i) => !i.event && !i.refs));
  assert.deepEqual(r.items[1], {
    key: "ABC-12",
    kind: "issue",
    title: "Use Node 22 in CI",
    url: "https://tracker.example.com/browse/ABC-12",
    updated: "2026-11-29T08:50:00.000Z",
  });
  assert.deepEqual(r.sets, {
    assigned: ["ABC-12", "ABC-1", "ABC-31", "ABC-40"],
  });
  assert.equal(r.cursor, '{"updated":"2026-11-29T09:00:00Z"}');
  assert.equal(r.more, undefined);
  assert.equal(requests.length, 1, "no tracked-ref read on a first poll");
  assert.ok(requests[0].url.startsWith(`${API}/search?jql=`));
});

test("behaviour:JIRA-POLL-02 a later poll reports issues changed since the cursor minus 2 minutes", async (t) => {
  const { plugin, ctx, requests } = await start(t);
  const first = await plugin.poll(
    { config: CONFIG, cursor: null, jobs: [] },
    ctx,
  );
  requests.length = 0;
  const r = await plugin.poll(
    { config: CONFIG, cursor: first.cursor, jobs: JOBS },
    ctx,
  );
  assert.ok(validate(POLL_SCHEMA, r).ok, JSON.stringify(r));
  // ABC-31 changed at 08:59, before the cursor (09:00) but inside the overlap;
  // ABC-1 did not change; ABC-50 changed at 08:57:59, just outside it.
  assert.deepEqual(
    r.items.map((/** @type {any} */ i) => i.key),
    ["ABC-12", "ABC-31", "ABC-40", "DEF-3"],
  );
  assert.deepEqual(r.sets, {
    assigned: ["ABC-12", "ABC-1", "ABC-31", "ABC-40"],
  });
  assert.equal(r.cursor, '{"updated":"2026-11-29T09:20:00Z"}');
  assert.equal(requests.length, 2);
  assert.ok(
    decodeURIComponent(requests[1].url).includes(
      'key in (DEF-3,ABC-50) AND updated >= "2026-11-28"',
    ),
    "tracked refs are read by key; a related ref is not",
  );
});

test("behaviour:JIRA-POLL-03 events are assigned, status_changed and commented, by someone else", async (t) => {
  const { plugin, ctx } = await start(t);
  const first = await plugin.poll(
    { config: CONFIG, cursor: null, jobs: [] },
    ctx,
  );
  const r = await plugin.poll(
    { config: CONFIG, cursor: first.cursor, jobs: JOBS },
    ctx,
  );
  /** @type {Record<string, any>} */
  const byKey = Object.fromEntries(
    r.items.map((/** @type {any} */ i) => [i.key, i]),
  );
  assert.deepEqual(byKey["ABC-12"].event, {
    type: "status_changed",
    text: "Status: In Progress → In Review",
    by: "Bob Example",
  });
  assert.deepEqual(byKey["ABC-31"].event, {
    type: "assigned",
    text: "Assigned to you",
    by: "Carol Example",
  });
  assert.deepEqual(byKey["DEF-3"].event, {
    type: "commented",
    text: "Node 18 is gone from the matrix.",
    by: "Dana Example",
  });
});

test("behaviour:JIRA-POLL-04 the user's own changes give no event", async (t) => {
  const { plugin, ctx } = await start(t);
  const first = await plugin.poll(
    { config: CONFIG, cursor: null, jobs: [] },
    ctx,
  );
  const r = await plugin.poll(
    { config: CONFIG, cursor: first.cursor, jobs: JOBS },
    ctx,
  );
  const own = r.items.find((/** @type {any} */ i) => i.key === "ABC-40");
  assert.ok(own, "an issue the user changed is still an item");
  assert.equal(own.event, undefined);
  // ABC-12 also holds the user's later comment, which does not hide Bob's change.
  const mixed = r.items.find((/** @type {any} */ i) => i.key === "ABC-12");
  assert.equal(mixed.event.type, "status_changed");
});

test("behaviour:JIRA-POLL-05 tracked refs outside the assigned query carry their refs", async (t) => {
  const { plugin, ctx } = await start(t);
  const first = await plugin.poll(
    { config: CONFIG, cursor: null, jobs: [] },
    ctx,
  );
  const r = await plugin.poll(
    { config: CONFIG, cursor: first.cursor, jobs: JOBS },
    ctx,
  );
  const item = r.items.find((/** @type {any} */ i) => i.key === "DEF-3");
  assert.deepEqual(item.refs, [{ system: "jira", kind: "issue", id: "DEF-3" }]);
  assert.ok(!r.sets.assigned.includes("DEF-3"));
  assert.equal(
    r.items.find((/** @type {any} */ i) => i.key === "ABC-12").refs,
    undefined,
    "a related ref is not routed",
  );
});

test("behaviour:JIRA-POLL-06 a custom assigned_query loses its ORDER BY and is kept whole", async (t) => {
  const query = "project = ABC AND assignee = currentUser() ORDER BY created";
  const jql = encodeURIComponent(
    "(project = ABC AND assignee = currentUser()) ORDER BY updated DESC",
  );
  const url = `${API}/search?jql=${jql}&fields=summary,status,updated&maxResults=100&startAt=0`;
  const { plugin, ctx, requests } = await start(t, {
    interactions: [
      ME,
      reply(
        url,
        200,
        { total: 0, issues: [] },
        { date: "Sun, 29 Nov 2026 09:00:00 GMT" },
      ),
    ],
  });
  requests.length = 0;
  const r = await plugin.poll(
    { config: { ...CONFIG, assigned_query: query }, cursor: null, jobs: [] },
    ctx,
  );
  assert.deepEqual(r.items, []);
  assert.deepEqual(r.sets, { assigned: [] });
  assert.equal(requests[0].url, url);
});

test("behaviour:JIRA-POLL-07 auth basic with an email:token secret uses /search/jql and page tokens", async (t) => {
  const secrets = { tracker_token: "me@example.com:cloud-token" };
  const jql = encodeURIComponent(
    "(assignee = currentUser() AND statusCategory != Done) ORDER BY updated DESC",
  );
  const base = `${API}/search/jql?jql=${jql}&fields=summary,status,updated&maxResults=100`;
  const issue = (/** @type {string} */ key) => ({
    key,
    fields: { summary: key, updated: "2026-11-28T10:00:00.000+0000" },
  });
  const { plugin, ctx, requests, init } = await start(t, {
    secrets,
    config: { ...CONFIG, auth: "basic" },
    interactions: [
      ME,
      reply(
        base,
        200,
        { issues: [issue("ABC-2")], nextPageToken: "p2" },
        { date: "Sun, 29 Nov 2026 09:00:00 GMT" },
      ),
      reply(`${base}&nextPageToken=p2`, 200, {
        issues: [issue("ABC-3")],
        isLast: true,
      }),
    ],
  });
  assert.deepEqual(init, { ok: true });
  requests.length = 0;
  const r = await plugin.poll({ config: CONFIG, cursor: null, jobs: [] }, ctx);
  assert.deepEqual(r.sets, { assigned: ["ABC-2", "ABC-3"] });
  assert.equal(r.cursor, '{"updated":"2026-11-29T09:00:00Z"}');
  const basic = `Basic ${Buffer.from(secrets.tracker_token).toString("base64")}`;
  assert.ok(
    requests.length === 2 &&
      requests.every((q) => q.headers.authorization === basic),
  );
});

const { auth: _bearer, ...NO_AUTH } = CONFIG;

test("behaviour:JIRA-AUTH-01 auth defaults to basic: me and a bare token are combined", async (t) => {
  const s = await start(t, { config: NO_AUTH });
  assert.deepEqual(s.init, { ok: true });
  const want = `Basic ${Buffer.from(`${NO_AUTH.me}:${SECRETS.tracker_token}`).toString("base64")}`;
  assert.equal(s.requests[0].headers.authorization, want);
  assert.ok(!s.logged().includes(SECRETS.tracker_token));
});

test("behaviour:JIRA-AUTH-02 basic with a token holding a colon sends it unchanged", async (t) => {
  const secrets = { tracker_token: "other@example.com:abc-token" };
  const s = await start(t, {
    secrets,
    config: { ...NO_AUTH, me: "not-an-email" },
  });
  assert.deepEqual(s.init, { ok: true });
  assert.equal(
    s.requests[0].headers.authorization,
    `Basic ${Buffer.from(secrets.tracker_token).toString("base64")}`,
  );
});

test("behaviour:JIRA-AUTH-03 basic with a bare token and a non-email me fails invalid", async (t) => {
  const s = await start(t, {
    config: { ...NO_AUTH, me: "5b10a2844c20165700ede21g" },
  });
  assert.equal(s.init.ok, false);
  assert.equal(s.init.code, "invalid");
  assert.equal(s.init.field, "/config/me");
  assert.match(s.init.reason, /\bme\b.*\bauth\b/);
  assert.ok(!s.init.reason.includes(SECRETS.tracker_token));
  assert.deepEqual(s.requests, []);
  assert.ok(!s.logged().includes(SECRETS.tracker_token));
});

test("behaviour:JIRA-AUTH-04 bearer sends the token as Bearer for any me", async (t) => {
  const s = await start(t, {
    config: { ...CONFIG, auth: "bearer", me: "jdoe" },
  });
  assert.deepEqual(s.init, { ok: true });
  assert.equal(
    s.requests[0].headers.authorization,
    `Bearer ${SECRETS.tracker_token}`,
  );
});

test("behaviour:JIRA-AUTH-05 an unknown auth value fails invalid", async (t) => {
  const s = await start(t, { config: { ...CONFIG, auth: "digest" } });
  assert.equal(s.init.code, "invalid");
  assert.equal(s.init.field, "/config/auth");
});

test("behaviour:JIRA-AUTH-06 the search endpoint follows auth", async (t) => {
  const jql = encodeURIComponent(
    "(assignee = currentUser() AND statusCategory != Done) ORDER BY updated DESC",
  );
  const q = `jql=${jql}&fields=summary,status,updated&maxResults=100`;
  const date = { date: "Sun, 29 Nov 2026 09:00:00 GMT" };
  const run = async (/** @type {any} */ config, /** @type {string} */ url) => {
    const s = await start(t, {
      config,
      interactions: [
        ME,
        reply(url, 200, { issues: [], total: 0, isLast: true }, date),
      ],
    });
    s.requests.length = 0;
    await s.plugin.poll({ config, cursor: null, jobs: [] }, s.ctx);
    return s.requests[0].url;
  };
  assert.equal(
    await run(NO_AUTH, `${API}/search/jql?${q}`),
    `${API}/search/jql?${q}`,
  );
  const dc = { ...CONFIG, auth: "bearer" };
  assert.equal(
    await run(dc, `${API}/search?${q}&startAt=0`),
    `${API}/search?${q}&startAt=0`,
  );
});

test("behaviour:JIRA-POLL-08 a long result is paged with more and finishes on the next call", async (t) => {
  const jql = encodeURIComponent(
    "(assignee = currentUser() AND statusCategory != Done) ORDER BY updated DESC",
  );
  const url = `${API}/search?jql=${jql}&fields=summary,status,updated&maxResults=100&startAt=0`;
  const issues = Array.from({ length: 501 }, (_, i) => ({
    key: `ABC-${i + 1}`,
    fields: { summary: "x", updated: "2026-11-28T10:00:00.000+0000" },
  }));
  const body = { total: 501, issues };
  const date = { date: "Sun, 29 Nov 2026 09:00:00 GMT" };
  const { plugin, ctx } = await start(t, {
    interactions: [
      ME,
      reply(url, 200, body, date),
      reply(url, 200, body, { date: "Sun, 29 Nov 2026 09:05:00 GMT" }),
    ],
  });
  const one = await plugin.poll(
    { config: CONFIG, cursor: null, jobs: [] },
    ctx,
  );
  assert.equal(one.items.length, 500);
  assert.equal(one.more, true);
  assert.equal(one.sets.assigned.length, 501);
  const two = await plugin.poll(
    { config: CONFIG, cursor: one.cursor, jobs: [] },
    ctx,
  );
  assert.deepEqual(
    two.items.map((/** @type {any} */ i) => i.key),
    ["ABC-99"],
  );
  assert.equal(two.more, undefined);
  assert.equal(two.cursor, '{"updated":"2026-11-29T09:00:00Z"}');
});

test("behaviour:JIRA-POLL-09 poll refuses bad params and maps tracker failures", async (t) => {
  const jql = encodeURIComponent(
    "(assignee = currentUser() AND statusCategory != Done) ORDER BY updated DESC",
  );
  const url = `${API}/search?jql=${jql}&fields=summary,status,updated&maxResults=100&startAt=0`;
  const { plugin, ctx, requests } = await start(t, {
    interactions: [
      ME,
      reply(url, 429, {}, { "retry-after": "30" }),
      reply(url, 400, { errorMessages: ["bad jql"] }),
      reply(url, 401),
    ],
  });
  requests.length = 0;
  for (const [params, field] of [
    [{ config: null, cursor: null, jobs: [] }, "/config"],
    [{ config: CONFIG, cursor: 5, jobs: [] }, "/cursor"],
    [{ config: CONFIG, cursor: null, jobs: {} }, "/jobs"],
    [{ config: CONFIG, cursor: null, jobs: [{ id: "j" }] }, "/jobs/0"],
  ]) {
    const r = await plugin.poll(params, ctx);
    assert.equal(r.code, "invalid", JSON.stringify(params));
    assert.equal(r.field, field);
  }
  assert.deepEqual(requests, []);
  const limited = await plugin.poll(
    { config: CONFIG, cursor: null, jobs: [] },
    ctx,
  );
  assert.equal(limited.code, "rate_limited");
  assert.equal(limited.retry_after_s, 30);
  const bad = await plugin.poll(
    { config: CONFIG, cursor: null, jobs: [] },
    ctx,
  );
  assert.equal(bad.code, "invalid");
  assert.equal(bad.field, "/config");
  const denied = await plugin.poll(
    { config: CONFIG, cursor: null, jobs: [] },
    ctx,
  );
  assert.equal(denied.code, "unauthorized");
  const offline = await plugin.poll(
    { config: CONFIG, cursor: "not json", jobs: [] },
    ctx,
  );
  assert.equal(offline.code, "unavailable");
});

const API3 = "https://tracker.example.com/rest/api/3";
const CLOUD = { ...CONFIG, auth: "basic" };
/** A Jira Cloud plugin replaying `interactions` after init. @param {import("node:test").TestContext} t @param {any[]} interactions */
const cloud = (t, interactions) =>
  start(t, { config: CLOUD, interactions: [ME, ...interactions] });
/** @param {string} method @param {string} url @param {number} status @param {any} [body] @param {Record<string, string>} [headers] */
const answer = (method, url, status, body = null, headers = {}) => ({
  request: { method, url },
  response: { status, headers, body },
});
const SEND_SCHEMA = `${SCHEMA}#/$defs/sendResult`;
const PROJECT_ABC = RECORDED.find(
  (/** @type {any} */ i) => i.request.url === `${API}/project/ABC`,
);
const TRANSITIONS = RECORDED.find(
  (/** @type {any} */ i) => i.request.url === `${API}/issue/ABC-12/transitions`,
);
/** The writes a run made. @template {{method: string}} T @param {T[]} requests */
const writes = (requests) => requests.filter((q) => q.method !== "GET");

test("behaviour:JIRA-SEND-01 comment.add on Jira Cloud posts ADF to API 3", async (t) => {
  const { plugin, ctx, requests } = await cloud(t, [
    answer("POST", `${API3}/issue/ABC-12/comment`, 201, { id: "10500" }),
    answer("POST", `${API3}/issue/ABC-12/comment`, 201, { id: "10501" }),
  ]);
  const md = "Rebased on `main`.";
  const r = await plugin.actions.send(
    { id: "a1", action: "comment.add", target: { key: "ABC-12" }, content: md },
    ctx,
  );
  assert.deepEqual(r, {
    ok: true,
    url: "https://tracker.example.com/browse/ABC-12?focusedCommentId=10500",
    external_id: "10500",
  });
  assert.ok(validate(SEND_SCHEMA, r).ok);
  const adf = {
    type: "doc",
    version: 1,
    content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }],
  };
  const r2 = await plugin.actions.send(
    {
      id: "a2",
      action: "comment.add",
      target: { key: "ABC-12" },
      content: adf,
    },
    ctx,
  );
  assert.equal(r2.external_id, "10501");
  const [first, second] = writes(requests);
  assert.deepEqual(first.body, {
    body: {
      type: "doc",
      version: 1,
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Rebased on " },
            { type: "text", text: "main", marks: [{ type: "code" }] },
            { type: "text", text: "." },
          ],
        },
      ],
    },
  });
  assert.equal(first.headers["content-type"], "application/json");
  assert.match(first.headers.authorization, /^Basic /);
  assert.deepEqual(second.body, { body: adf }, "ADF content is sent unchanged");
});

test("behaviour:JIRA-SEND-02 issue.create sends the named fields and custom fields by id", async (t) => {
  const { plugin, ctx, requests } = await cloud(t, [
    PROJECT_ABC,
    answer("POST", `${API3}/issue`, 201, { id: "10900", key: "ABC-77" }),
  ]);
  const content = {
    summary: "Pin the Node version",
    description: "- [ ] CI reads `.nvmrc`",
    labels: ["ci", "plexus"],
    assignee: "5b10a2844c20165700ede21g",
    fields: {
      customfield_13400: "team-example-1",
      customfield_14038: { id: "10123" },
    },
  };
  const target = { project: "ABC", type: "Task", parent: "ABC-1" };
  const r = await plugin.actions.send(
    { id: "a1", action: "issue.create", target, content },
    ctx,
  );
  assert.deepEqual(r, {
    ok: true,
    url: "https://tracker.example.com/browse/ABC-77",
    external_id: "ABC-77",
  });
  const [post] = writes(requests);
  assert.equal(post.url, `${API3}/issue`);
  assert.deepEqual(post.body, {
    fields: {
      project: { key: "ABC" },
      issuetype: { id: "10001" },
      parent: { key: "ABC-1" },
      summary: "Pin the Node version",
      description: {
        type: "doc",
        version: 1,
        content: [
          {
            type: "taskList",
            attrs: { localId: "00000000-0000-4000-8000-000000000001" },
            content: [
              {
                type: "taskItem",
                attrs: {
                  localId: "00000000-0000-4000-8000-000000000002",
                  state: "TODO",
                },
                content: [
                  { type: "text", text: "CI reads " },
                  { type: "text", text: ".nvmrc", marks: [{ type: "code" }] },
                ],
              },
            ],
          },
        ],
      },
      labels: ["ci", "plexus"],
      assignee: { accountId: "5b10a2844c20165700ede21g" },
      customfield_13400: "team-example-1",
      customfield_14038: { id: "10123" },
    },
  });
});

test("behaviour:JIRA-SEND-03 issue.edit sets only the fields the content names", async (t) => {
  const { plugin, ctx, requests } = await cloud(t, [
    answer("PUT", `${API3}/issue/ABC-12`, 204),
  ]);
  const r = await plugin.actions.send(
    {
      id: "a1",
      action: "issue.edit",
      target: { key: "ABC-12" },
      content: { parent: "ABC-1", fields: { customfield_14038: { id: "1" } } },
    },
    ctx,
  );
  assert.deepEqual(r, {
    ok: true,
    url: "https://tracker.example.com/browse/ABC-12",
    external_id: "ABC-12",
  });
  assert.deepEqual(writes(requests)[0].body, {
    fields: { parent: { key: "ABC-1" }, customfield_14038: { id: "1" } },
  });
});

test("behaviour:JIRA-SEND-04 issue.transition applies the named transition by id", async (t) => {
  const { plugin, ctx, requests } = await cloud(t, [
    TRANSITIONS,
    answer("POST", `${API3}/issue/ABC-12/transitions`, 204),
    TRANSITIONS,
    answer("POST", `${API3}/issue/ABC-12/transitions`, 204),
    TRANSITIONS,
  ]);
  const send = (/** @type {string} */ to, /** @type {string} */ content) =>
    plugin.actions.send(
      {
        id: "a",
        action: "issue.transition",
        target: { key: "ABC-12", to },
        content,
      },
      ctx,
    );
  assert.equal((await send("In Review", "")).ok, true);
  assert.equal((await send("In Review", "Ready.")).ok, true);
  const gone = await send("Done", "");
  assert.equal(gone.code, "conflict");
  const [plain, commented, ...rest] = writes(requests);
  assert.deepEqual(plain.body, { transition: { id: "21" } });
  assert.deepEqual(commented.body, {
    transition: { id: "21" },
    update: {
      comment: [
        {
          add: {
            body: {
              type: "doc",
              version: 1,
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "Ready." }],
                },
              ],
            },
          },
        },
      ],
    },
  });
  assert.deepEqual(rest, [], "a transition that is gone sends nothing");
});

test("behaviour:JIRA-SEND-05 issue.link posts the type and both keys", async (t) => {
  const { plugin, ctx, requests } = await cloud(t, [
    answer("POST", `${API3}/issueLink`, 201, null, {
      location: `${API3}/issueLink/10042`,
    }),
  ]);
  const r = await plugin.actions.send(
    {
      id: "a1",
      action: "issue.link",
      target: { type: "Blocks", inward: "DEF-3", outward: "ABC-12" },
      content: "",
    },
    ctx,
  );
  assert.deepEqual(r, {
    ok: true,
    url: "https://tracker.example.com/browse/DEF-3",
    external_id: "10042",
  });
  assert.deepEqual(writes(requests)[0].body, {
    type: { name: "Blocks" },
    inwardIssue: { key: "DEF-3" },
    outwardIssue: { key: "ABC-12" },
  });
});

test("behaviour:JIRA-SEND-06 send maps the tracker's failures", async (t) => {
  const url = `${API3}/issue/ABC-12/comment`;
  const { plugin, ctx } = await cloud(t, [
    answer("POST", url, 400, {
      errorMessages: [],
      errors: { customfield_14038: "Option id 'x' is not valid" },
    }),
    answer("POST", url, 403),
    answer("POST", url, 409),
    answer("POST", url, 429, null, { "retry-after": "7" }),
    answer("POST", url, 503),
  ]);
  const send = () =>
    plugin.actions.send(
      {
        id: "a",
        action: "comment.add",
        target: { key: "ABC-12" },
        content: "x",
      },
      ctx,
    );
  const bad = await send();
  assert.equal(bad.code, "invalid");
  assert.match(bad.reason, /customfield_14038: Option id 'x' is not valid/);
  assert.equal((await send()).code, "unauthorized");
  assert.equal((await send()).code, "conflict");
  const limited = await send();
  assert.equal(limited.code, "rate_limited");
  assert.equal(limited.retry_after_s, 7);
  assert.equal((await send()).code, "unavailable");
  const offline = await send();
  assert.equal(offline.code, "unavailable");
  assert.match(offline.reason, /outcome is unknown/);
  for (const r of [bad, limited, offline])
    assert.ok(validate(SEND_SCHEMA, r).ok);
});

test("behaviour:JIRA-SEND-07 Data Center writes text to API 2 and refuses ADF", async (t) => {
  const { plugin, ctx, requests } = await start(t, {
    interactions: [
      ME,
      PROJECT_ABC,
      answer("POST", `${API}/issue`, 201, { id: "1", key: "ABC-78" }),
    ],
  });
  const content = {
    summary: "S",
    description: "Plain **text**",
    assignee: "jdoe",
  };
  const r = await plugin.actions.send(
    {
      id: "a1",
      action: "issue.create",
      target: { project: "ABC", type: "Task" },
      content,
    },
    ctx,
  );
  assert.equal(r.external_id, "ABC-78");
  assert.deepEqual(writes(requests)[0].body.fields, {
    project: { key: "ABC" },
    issuetype: { id: "10001" },
    summary: "S",
    description: "Plain **text**",
    assignee: { name: "jdoe" },
  });
  const adf = { type: "doc", version: 1, content: [] };
  for (const [action, target, c, field] of [
    ["comment.add", { key: "ABC-12" }, adf, "/content"],
    [
      "issue.edit",
      { key: "ABC-12" },
      { description: adf },
      "/content/description",
    ],
  ]) {
    const v = await plugin.actions.validate(
      { action, target, content: c },
      ctx,
    );
    assert.equal(v.code, "invalid");
    assert.equal(v.field, field);
  }
});

/** ABC-12's editmeta with the option values of Taxonomy of Demand. */
const EDITMETA_NAMED = (() => {
  const recorded = RECORDED.find(
    (/** @type {any} */ i) => i.request.url === `${API}/issue/ABC-12/editmeta`,
  );
  const copy = structuredClone(recorded);
  copy.response.body.fields.customfield_14038.allowedValues = [
    { id: "10122", value: "Keep the lights on" },
    { id: "10123", value: "Feature work" },
  ];
  return copy;
})();

test("behaviour:JIRA-SEND-08 preview describes each action and only reads", async (t) => {
  const issue = RECORDED.find(
    (/** @type {any} */ i) => i.request.url === issueUrl("ABC-12"),
  );
  const linkType = RECORDED.find(
    (/** @type {any} */ i) => i.request.url === `${API}/issueLinkType`,
  );
  const def3 = RECORDED.find(
    (/** @type {any} */ i) => i.request.url === issueUrl("DEF-3"),
  );
  const abc1 = RECORDED.find(
    (/** @type {any} */ i) => i.request.url === issueUrl("ABC-1"),
  );
  const { plugin, ctx, requests } = await cloud(t, [
    issue,
    EDITMETA_NAMED,
    issue,
    abc1,
    issue,
    TRANSITIONS,
    linkType,
    def3,
    issue,
  ]);
  requests.length = 0;
  /** @param {string} action @param {any} target @param {any} content */
  const preview = async (action, target, content) => {
    const r = await plugin.actions.preview({ action, target, content }, ctx);
    assert.ok(
      validate(`${SCHEMA}#/$defs/previewResult`, r).ok,
      JSON.stringify(r),
    );
    return r.preview;
  };
  assert.deepEqual(await preview("comment.add", { key: "ABC-12" }, "Hi"), {
    title: "Comment on ABC-12",
    target_label: "ABC-12: Use Node 22 in CI",
    url: "https://tracker.example.com/browse/ABC-12",
    text: "Hi",
  });
  const edit = await preview(
    "issue.edit",
    { key: "ABC-12" },
    {
      labels: ["ci"],
      fields: {
        customfield_14038: { id: "10123" },
        customfield_13400: "3f2a-team",
      },
    },
  );
  // Custom fields by name, an option by its value (editmeta), a team id as it is.
  assert.equal(edit.title, "Edit ABC-12: labels, Taxonomy of Demand, Team");
  assert.deepEqual(edit.lines, [
    "Labels: ci",
    "Taxonomy of Demand: Feature work",
    "Team: 3f2a-team",
  ]);
  const create = await preview(
    "issue.create",
    { project: "ABC", type: "Task", parent: "ABC-1" },
    { summary: "Pin Node", description: "a\nb", assignee: "abc" },
  );
  assert.deepEqual(create, {
    title: "Create Task in ABC: Pin Node",
    target_label: "ABC Task under ABC-1",
    url: "https://tracker.example.com/browse/ABC-1",
    lines: [
      "Project: ABC",
      "Issue type: Task",
      "Parent: ABC-1: CI upgrades",
      "Summary: Pin Node",
      "Description: 1 line, shown as the text",
      "Assignee: abc",
    ],
    text: "a b",
  });
  const transition = await preview(
    "issue.transition",
    { key: "ABC-12", to: "Back to To Do" },
    "Not *yet*.",
  );
  assert.deepEqual(transition.lines, [
    'Status: In Review → To Do (transition "Back to To Do")',
    "With a comment, shown as the text",
  ]);
  assert.equal(transition.text, "Not *yet*.");
  const link = await preview(
    "issue.link",
    { type: "Blocks", inward: "DEF-3", outward: "ABC-12" },
    "",
  );
  assert.equal(link.title, "Link DEF-3 and ABC-12: Blocks");
  assert.deepEqual(link.lines, [
    "Inward issue DEF-3: Drop Node 18",
    "Outward issue ABC-12: Use Node 22 in CI",
    'Blocks: inward "is blocked by", outward "blocks"',
  ]);
  assert.ok(requests.length > 0);
  assert.ok(requests.every((q) => q.method === "GET"));
});

test("behaviour:JIRA-SEND-08b preview shows a Team by its name, found by schema", async (t) => {
  const TEAM_SCHEMA = {
    type: "team",
    custom: "com.atlassian.jira.plugin.system.customfieldtypes:atlassian-team",
  };
  const meta = structuredClone(EDITMETA_NAMED);
  // Another field id, so detection cannot depend on customfield_13400.
  meta.response.body.fields.customfield_15500 = {
    name: "Squad",
    required: false,
    operations: ["set"],
    schema: TEAM_SCHEMA,
  };
  const abc12 = RECORDED.find(
    (/** @type {any} */ i) => i.request.url === issueUrl("ABC-12"),
  );
  const field = (/** @type {string} */ id) => encodeURIComponent(id);
  const current = answer(
    "GET",
    `${API}/issue/ABC-12?fields=customfield_15500`,
    200,
    {
      fields: {
        customfield_15500: {
          id: "team-old",
          name: "Cerberus",
          title: "Cerberus",
        },
      },
    },
  );
  const search = (
    /** @type {string} */ team,
    /** @type {number} */ status,
    /** @type {any} */ body,
  ) =>
    answer(
      "GET",
      `${API}/search/jql?jql=${field(`cf[15500] = "${team}"`)}&fields=customfield_15500&maxResults=1`,
      status,
      body,
    );
  const found = (/** @type {string} */ id, /** @type {string} */ name) => ({
    issues: [{ key: "ABC-9", fields: { customfield_15500: { id, name } } }],
  });
  const { plugin, ctx, requests } = await cloud(t, [
    abc12, // the label of the edited issue
    meta,
    current,
    search("team-new", 200, found("team-new", "Falcon")),
    abc12,
    meta,
    current, // new id equals the current one: no search
    abc12,
    meta,
    current,
    search("team-new", 500, {}), // the lookup fails
    abc12,
    meta,
    answer("GET", `${API}/issue/ABC-12?fields=customfield_15500`, 500, {}),
    search("team-new", 200, found("team-new", "Falcon")),
  ]);
  requests.length = 0;
  /** @param {string} team */
  const lines = async (team) =>
    (
      await plugin.actions.preview(
        {
          action: "issue.edit",
          target: { key: "ABC-12" },
          content: { fields: { customfield_15500: team } },
        },
        ctx,
      )
    ).preview.lines;
  assert.deepEqual(await lines("team-new"), ["Squad: from Cerberus to Falcon"]);
  assert.deepEqual(await lines("team-old"), ["Squad: Cerberus"]);
  assert.deepEqual(
    await lines("team-new"),
    ["Squad: team-new"],
    "the id when the team's name cannot be read",
  );
  assert.deepEqual(
    await lines("team-new"),
    ["Squad: Falcon"],
    "no current value when the issue read fails",
  );
  assert.ok(requests.every((q) => q.method === "GET"));
});

test("behaviour:JIRA-SEND-08c issue.create resolves a Team name, and keeps the id without a match", async (t) => {
  const list = answer("GET", `${API}/field`, 200, [
    { id: "summary", name: "Summary", custom: false },
    {
      id: "customfield_13400",
      name: "Team",
      custom: true,
      schema: {
        type: "team",
        custom:
          "com.atlassian.jira.plugin.system.customfieldtypes:atlassian-team",
      },
    },
  ]);
  const search = (/** @type {any} */ body) =>
    answer(
      "GET",
      `${API}/search/jql?jql=${encodeURIComponent('cf[13400] = "team-new"')}&fields=customfield_13400&maxResults=1`,
      200,
      body,
    );
  const { plugin, ctx } = await cloud(t, [
    list,
    search({
      issues: [
        { fields: { customfield_13400: { id: "team-new", name: "Falcon" } } },
      ],
    }),
    list,
    search({ issues: [] }),
  ]);
  /** @param {string} team */
  const lines = async (team) =>
    (
      await plugin.actions.preview(
        {
          action: "issue.create",
          target: { project: "ABC", type: "Task" },
          content: { summary: "S", fields: { customfield_13400: team } },
        },
        ctx,
      )
    ).preview.lines;
  assert.deepEqual((await lines("team-new")).slice(-1), ["Team: Falcon"]);
  assert.deepEqual((await lines("team-new")).slice(-1), ["Team: team-new"]);
});

test("behaviour:JIRA-SEND-09 Markdown becomes ADF with task lists kept as task lists", async () => {
  const { markdownToAdf } = await import(
    "../../../plugins/integration-jira/src/adf.js"
  );
  const text =
    "## Acceptance Criteria\n\n- [ ] `a` passes\n- [x] b\n\n* [ ] c\n* d\n\n```js\nx()\n```\n\n1. **one** [link](https://example.com)";
  const doc = markdownToAdf(text);
  assert.deepEqual(
    doc,
    markdownToAdf(text),
    "the same text gives the same document",
  );
  assert.deepEqual(
    doc.content?.map((/** @type {any} */ n) => n.type),
    ["heading", "taskList", "bulletList", "codeBlock", "orderedList"],
  );
  const [, tasks, mixed, code, ordered] = /** @type {any[]} */ (doc.content);
  assert.deepEqual(
    tasks.content.map((/** @type {any} */ i) => i.attrs.state),
    ["TODO", "DONE"],
  );
  assert.deepEqual(tasks.content[0].content[0], {
    type: "text",
    text: "a",
    marks: [{ type: "code" }],
  });
  assert.equal(
    mixed.content[0].content[0].content[0].text,
    "[ ] c",
    "a list with a plain item stays a bullet list",
  );
  assert.deepEqual(code, {
    type: "codeBlock",
    attrs: { language: "js" },
    content: [{ type: "text", text: "x()" }],
  });
  assert.deepEqual(ordered.content[0].content[0].content, [
    { type: "text", text: "one", marks: [{ type: "strong" }] },
    { type: "text", text: " " },
    {
      type: "text",
      text: "link",
      marks: [{ type: "link", attrs: { href: "https://example.com" } }],
    },
  ]);
});

/** The ADF document of the bankfeeds-style comment: a heading, a list and a link. */
const ADF_DOC = {
  type: "doc",
  version: 1,
  content: [
    {
      type: "heading",
      attrs: { level: 2 },
      content: [{ type: "text", text: "Initiation" }],
    },
    {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Depth: " },
                { type: "text", text: "epic", marks: [{ type: "strong" }] },
              ],
            },
          ],
        },
      ],
    },
    {
      type: "paragraph",
      content: [
        {
          type: "text",
          text: "the spec",
          marks: [{ type: "link", attrs: { href: "https://example.com/s" } }],
        },
      ],
    },
  ],
};

test("behaviour:JIRA-SEND-10 a string holding an ADF document is sent as that document", async (t) => {
  const { plugin, ctx, requests } = await cloud(t, [
    answer("POST", `${API3}/issue/ABC-12/comment`, 201, { id: "10600" }),
    PROJECT_ABC,
    answer("POST", `${API3}/issue`, 201, { id: "10901", key: "ABC-79" }),
  ]);
  // As an agent passes it through `outbox.draft --content`: JSON text.
  const asText = JSON.stringify(ADF_DOC, null, 2);
  const r = await plugin.actions.send(
    {
      id: "a1",
      action: "comment.add",
      target: { key: "ABC-12" },
      content: asText,
    },
    ctx,
  );
  assert.equal(r.external_id, "10600");
  const c = await plugin.actions.send(
    {
      id: "a2",
      action: "issue.create",
      target: { project: "ABC", type: "Task" },
      content: { summary: "S", description: ` ${JSON.stringify(ADF_DOC)}` },
    },
    ctx,
  );
  assert.equal(c.external_id, "ABC-79");
  const [comment, issue] = writes(requests);
  assert.deepEqual(comment.body, { body: ADF_DOC }, "not the JSON as text");
  assert.deepEqual(issue.body.fields.description, ADF_DOC);

  for (const [content, field] of [
    [JSON.stringify({ ...ADF_DOC, version: 2 }), "/content/version"],
    [JSON.stringify({ type: "doc", version: 1 }), "/content/content"],
  ]) {
    const v = await plugin.actions.validate(
      { action: "comment.add", target: { key: "ABC-12" }, content },
      ctx,
    );
    assert.equal(v.code, "invalid", content);
    assert.equal(v.field, field);
    assert.match(v.reason, /holds an ADF document/);
  }
  assert.equal(writes(requests).length, 2, "a bad document sends nothing");
});

test("behaviour:JIRA-SEND-11 Markdown that is not an ADF document is converted, and JSON that is not a doc stays text", async (t) => {
  const { plugin, ctx, requests } = await cloud(t, [
    answer("POST", `${API3}/issue/ABC-12/comment`, 201, { id: "1" }),
    answer("POST", `${API3}/issue/ABC-12/comment`, 201, { id: "2" }),
  ]);
  const md =
    "## Initiation\n\n- Depth: **epic**\n\n[the spec](https://example.com/s)";
  const notDoc = '{"type": "note", "text": "kept"}';
  for (const content of [md, notDoc]) {
    const r = await plugin.actions.send(
      { id: "a", action: "comment.add", target: { key: "ABC-12" }, content },
      ctx,
    );
    assert.equal(r.ok, true);
  }
  const [converted, text] = writes(requests);
  assert.deepEqual(converted.body, { body: ADF_DOC });
  assert.deepEqual(text.body.body.content[0].content[0], {
    type: "text",
    text: notDoc,
  });
});

test("behaviour:JIRA-SEND-12 the preview text is the comment as Markdown, for Markdown and for an ADF string", async (t) => {
  const issue = RECORDED.find(
    (/** @type {any} */ i) => i.request.url === issueUrl("ABC-12"),
  );
  const { plugin, ctx } = await cloud(t, [issue, issue, issue]);
  const expected =
    "## Initiation\n\n- Depth: **epic**\n\n[the spec](https://example.com/s)";
  for (const content of [
    expected,
    JSON.stringify(ADF_DOC),
    /** @type {any} */ (ADF_DOC),
  ]) {
    const r = await plugin.actions.preview(
      { action: "comment.add", target: { key: "ABC-12" }, content },
      ctx,
    );
    assert.ok(validate(`${SCHEMA}#/$defs/previewResult`, r).ok);
    assert.equal(r.preview.title, "Comment on ABC-12");
    assert.equal(r.preview.text, expected, typeof content);
  }
});

test("behaviour:JIRA-SEND-13 ADF becomes readable Markdown", async () => {
  const { adfToMarkdown, markdownToAdf } = await import(
    "../../../plugins/integration-jira/src/adf.js"
  );
  const text =
    "# T\n\n- [ ] `a` passes\n- [x] b\n\n1. one\n2. two\n   - nested\n\n> quoted\n\n```js\nx()\n```\n\n---\n\nA *b* ~~c~~ 2 \\* 3";
  assert.equal(adfToMarkdown(markdownToAdf(text)), text);
  assert.equal(
    adfToMarkdown({
      type: "doc",
      version: 1,
      content: [
        {
          type: "paragraph",
          content: [
            { type: "mention", attrs: { id: "x", text: "@Ann" } },
            { type: "text", text: " see " },
            { type: "inlineCard", attrs: { url: "https://example.com/i" } },
          ],
        },
        { type: "mediaSingle", content: [{ type: "media", attrs: {} }] },
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "k" }],
                    },
                  ],
                },
              ],
            },
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "v" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    }),
    "@Ann see <https://example.com/i>\n\n[media]\n\n| k |\n| --- |\n| v |",
  );
});

const WATCH_FIELDS = "summary,status,parent,assignee";
const WATCH_SCHEMA = `${SCHEMA}#/$defs/refsWatchResult`;
const JIRA_CLOUD = { ...NO_AUTH };
const CLOUD_SECRETS = { tracker_token: "me@example.com:cloud-token" };

/** A search URL as the plugin builds it. @param {string} jql @param {boolean} cloud */
const searchUrl = (jql, cloud) =>
  cloud
    ? `${API}/search/jql?jql=${encodeURIComponent(jql)}&fields=${WATCH_FIELDS}&maxResults=100`
    : `${API}/search?jql=${encodeURIComponent(jql)}&fields=${WATCH_FIELDS}&maxResults=100&startAt=0`;

/** @param {string} key @param {Record<string, any>} [fields] */
const found = (key, fields = {}) => ({
  key,
  fields: {
    summary: `Title ${key}`,
    status: { name: "To Do", statusCategory: { key: "new" } },
    ...fields,
  },
});

const issueRef = (/** @type {string} */ id) => ({
  system: "jira",
  kind: "issue",
  id,
});

test("behaviour:JIRA-WATCH-01 children_of reads descendants level by level on Jira Cloud", async (t) => {
  const level = (/** @type {string} */ keys) =>
    searchUrl(`parent in (${keys})`, true);
  const { plugin, ctx, requests } = await start(t, {
    secrets: CLOUD_SECRETS,
    config: JIRA_CLOUD,
    interactions: [
      ME,
      reply(level("ABC-1"), 200, {
        issues: [
          found("ABC-2", {
            status: {
              name: "Blocked by security",
              statusCategory: { key: "indeterminate" },
            },
            assignee: { displayName: "Ada Example" },
            parent: { key: "ABC-1" },
          }),
          found("ABC-3", { parent: { key: "ABC-1" } }),
        ],
      }),
      reply(level("ABC-2,ABC-3"), 200, {
        issues: [found("ABC-4", { parent: { key: "ABC-2" } })],
      }),
      reply(level("ABC-4"), 200, { issues: [] }),
    ],
  });
  requests.length = 0;
  const r = await plugin.refs.watch(
    { watch: { children_of: issueRef("ABC-1") } },
    ctx,
  );
  assert.ok(validate(WATCH_SCHEMA, r).ok, JSON.stringify(r));
  assert.equal(r.complete, true);
  assert.deepEqual(
    r.items.map((/** @type {any} */ i) => i.ref.id),
    ["ABC-2", "ABC-3", "ABC-4"],
  );
  assert.deepEqual(r.items[0], {
    ref: issueRef("ABC-2"),
    ok: true,
    title: "Title ABC-2",
    state: "active",
    state_label: "Blocked by security",
    url: "https://tracker.example.com/browse/ABC-2",
    parent: issueRef("ABC-1"),
    assignee: "Ada Example",
    blocked: true,
  });
  assert.equal("blocked" in r.items[1], false);
  assert.equal("assignee" in r.items[1], false);
  assert.ok(requests.every((q) => q.method === "GET"));
  assert.equal(requests.length, 3);
});

test("behaviour:JIRA-WATCH-02 on Data Center a level also matches the Epic Link, and query is sent as JQL unchanged", async (t) => {
  const jql = 'parent in (ABC-1) OR "Epic Link" in (ABC-1)';
  const query = 'project = ABC AND labels = "q1" ORDER BY rank';
  const { plugin, ctx, requests } = await start(t, {
    interactions: [
      ME,
      reply(searchUrl(jql, false), 200, {
        issues: [found("ABC-2")],
        total: 1,
      }),
      reply(
        searchUrl(`parent in (ABC-2) OR "Epic Link" in (ABC-2)`, false),
        200,
        {
          issues: [],
          total: 0,
        },
      ),
      reply(searchUrl(query, false), 200, {
        issues: [found("DEF-7"), found("ABC-9")],
        total: 2,
      }),
    ],
  });
  requests.length = 0;
  const kids = await plugin.refs.watch(
    { watch: { children_of: issueRef("ABC-1") } },
    ctx,
  );
  assert.deepEqual(
    kids.items.map((/** @type {any} */ i) => i.ref.id),
    ["ABC-2"],
  );
  assert.equal(kids.complete, true);
  const q = await plugin.refs.watch({ watch: { query } }, ctx);
  assert.ok(validate(WATCH_SCHEMA, q).ok, JSON.stringify(q));
  assert.deepEqual(
    q.items.map((/** @type {any} */ i) => i.ref.id),
    ["DEF-7", "ABC-9"],
  );
  assert.equal(new URL(requests[2].url).searchParams.get("jql"), query);
});

test("behaviour:JIRA-WATCH-03 max cuts the list and sets complete false", async (t) => {
  const { plugin, ctx } = await start(t, {
    interactions: [
      ME,
      reply(searchUrl("project = ABC", false), 200, {
        issues: [found("ABC-2"), found("ABC-3"), found("ABC-4")],
        total: 3,
      }),
      reply(searchUrl("project = ABC", false), 200, {
        issues: [found("ABC-2"), found("ABC-3")],
        total: 2,
      }),
    ],
  });
  const cut = await plugin.refs.watch(
    { watch: { query: "project = ABC" }, max: 2 },
    ctx,
  );
  assert.deepEqual(
    cut.items.map((/** @type {any} */ i) => i.ref.id),
    ["ABC-2", "ABC-3"],
  );
  assert.equal(cut.complete, false);
  const exact = await plugin.refs.watch(
    { watch: { query: "project = ABC" }, max: 2 },
    ctx,
  );
  assert.equal(exact.items.length, 2);
  assert.equal(exact.complete, true);
});

test("behaviour:JIRA-WATCH-04 refs.watch refuses bad params and maps tracker failures", async (t) => {
  const { plugin, ctx, requests } = await start(t, {
    interactions: [
      ME,
      reply(searchUrl("bad ((", false), 400, {
        errorMessages: ["Error in the JQL Query"],
      }),
      reply(
        searchUrl(`parent in (ABC-9) OR "Epic Link" in (ABC-9)`, false),
        400,
        {
          errorMessages: ["Issue does not exist"],
        },
      ),
      reply(searchUrl("project = ABC", false), 429, {}, { "retry-after": "9" }),
      reply(searchUrl("project = DEF", false), 503),
    ],
  });
  requests.length = 0;
  for (const [params, field] of [
    [{}, "/watch"],
    [{ watch: {} }, "/watch"],
    [{ watch: { query: "x", children_of: issueRef("ABC-1") } }, "/watch"],
    [{ watch: { query: "  " } }, "/watch/query"],
    [{ watch: { query: 7 } }, "/watch/query"],
    [{ watch: { query: "x".repeat(2001) } }, "/watch/query"],
    [
      { watch: { children_of: { ...issueRef("ABC-1"), system: "github" } } },
      "/watch/children_of",
    ],
    [{ watch: { children_of: issueRef("abc-1") } }, "/watch/children_of"],
    [{ watch: { query: "x" }, max: 0 }, "/max"],
    [{ watch: { query: "x" }, max: 501 }, "/max"],
    [{ watch: { query: "x" }, max: 1.5 }, "/max"],
  ]) {
    const r = await plugin.refs.watch(params, ctx);
    assert.equal(r.code, "invalid", JSON.stringify(params));
    assert.equal(r.field, field, JSON.stringify(params));
  }
  assert.deepEqual(requests, []);
  const badQuery = await plugin.refs.watch({ watch: { query: "bad ((" } }, ctx);
  assert.equal(badQuery.code, "invalid");
  assert.equal(badQuery.field, "/watch/query");
  const missing = await plugin.refs.watch(
    { watch: { children_of: issueRef("ABC-9") } },
    ctx,
  );
  assert.equal(missing.code, "invalid");
  assert.equal(missing.field, "/watch/children_of");
  const limited = await plugin.refs.watch(
    { watch: { query: "project = ABC" } },
    ctx,
  );
  assert.equal(limited.code, "rate_limited");
  assert.equal(limited.retry_after_s, 9);
  const down = await plugin.refs.watch(
    { watch: { query: "project = DEF" } },
    ctx,
  );
  assert.equal(down.code, "unavailable");
});

test("behaviour:JIRA-WATCH-05 refs.get sets blocked from the status name and assignee from the display name", async (t) => {
  const { plugin, ctx } = await start(t, {
    interactions: [
      ME,
      reply(`${issueUrl("ABC-5")},assignee`, 200, {
        key: "ABC-5",
        fields: {
          summary: "Waiting",
          status: { name: "BLOCKED", statusCategory: { key: "indeterminate" } },
          assignee: { displayName: "Ada Example", accountId: "abc" },
        },
      }),
      reply(`${issueUrl("ABC-6")},assignee`, 200, {
        key: "ABC-6",
        fields: {
          summary: "Free",
          status: {
            name: "In Progress",
            statusCategory: { key: "indeterminate" },
          },
          assignee: null,
        },
      }),
    ],
  });
  const r = await plugin.refs.get(
    { refs: [issueRef("ABC-5"), issueRef("ABC-6")] },
    ctx,
  );
  assert.equal(r.items[0].blocked, true);
  assert.equal(r.items[0].assignee, "Ada Example");
  assert.equal("blocked" in r.items[1], false);
  assert.equal("assignee" in r.items[1], false);
});

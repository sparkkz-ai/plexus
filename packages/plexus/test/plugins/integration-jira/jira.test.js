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
  /** @type {{method: string, url: string, headers: any}[]} */
  const requests = [];
  const ctx = {
    ...base,
    /** @param {string} url @param {any} [options] */
    http(url, options = {}) {
      requests.push({
        method: String(options.method ?? "GET").toUpperCase(),
        url: String(url),
        headers: options.headers ?? {},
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

test("plan:IJ-1-1 the manifest, config schema and kit inputs are valid", () => {
  const m = validateManifest(PKG);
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
    ["ABC-12", "ABC-1", "DEF-3", "ABC-404"].map(issueUrl).sort(),
  );
});

test("plan:IJ-1-3 refs.get refuses bad refs and maps failures", async (t) => {
  const { plugin, ctx, requests } = await start(t, {
    interactions: [
      ME,
      reply(issueUrl("ABC-12"), 503),
      reply(issueUrl("ABC-1"), 401),
      reply(issueUrl("ABC-2"), 429, {}, { "retry-after": "17" }),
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

test("plan:IJ-1-4 actions.list declares the four actions with compiling schemas", async (t) => {
  const { plugin, ctx } = await start(t);
  const r = await plugin.actions.list({}, ctx);
  assert.ok(validate(`${SCHEMA}#/$defs/actionsListResult`, r).ok);
  assert.deepEqual(
    r.actions.map((/** @type {any} */ a) => a.name),
    ["comment.add", "issue.transition", "issue.edit", "issue.create"],
  );
  /** @type {Record<string, (v: unknown) => {ok: boolean}>} */
  const check = Object.fromEntries(
    r.actions.map((/** @type {any} */ a) => {
      assert.equal(a.target_schema.type, "object");
      assert.equal(a.content_schema, undefined);
      return [a.name, compileCustomSchema(a.target_schema)];
    }),
  );
  const drafts = [
    ...SCENARIOS["actions.valid"],
    ...SCENARIOS["actions.invalid"],
  ];
  for (const d of drafts)
    assert.ok(check[d.action](d.target).ok, JSON.stringify(d));
  /** @type {[string, any][]} */
  const wrong = [
    ["comment.add", {}],
    ["comment.add", { key: "ABC-12", extra: "x" }],
    ["comment.add", { key: 12 }],
    ["issue.transition", { key: "ABC-12" }],
    ["issue.edit", { key: "ABC-12" }],
    ["issue.create", { project: "ABC" }],
    ["issue.create", { type: "Task" }],
    ["issue.create", { project: "ABC", type: "Task", parent: 1 }],
  ];
  for (const [name, target] of wrong) {
    assert.equal(
      check[name](target).ok,
      false,
      `${name} ${JSON.stringify(target)}`,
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
      "/target/field",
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
  const v = (/** @type {string} */ action, /** @type {any} */ target) =>
    plugin.actions.validate({ action, target, content: "x" }, ctx);
  assert.equal(
    (await v("comment.add", { key: "ABC-12" })).code,
    "unauthorized",
  );
  const limited = await v("issue.transition", { key: "ABC-12", to: "Done" });
  assert.equal(limited.code, "rate_limited");
  assert.equal(limited.retry_after_s, 9);
  const project = await v("issue.create", { project: "ABC", type: "Task" });
  assert.equal(project.code, "invalid");
  assert.equal(project.field, "/target/project");
  assert.equal(
    (await v("issue.edit", { key: "ABC-12", field: "summary" })).code,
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

test("plan:IJ-1-7 the plugin declares poll and has no preview or send", async (t) => {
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
      ref_kinds: ["issue"],
    },
    timeouts: { poll: 120000 },
    max_concurrency: 2,
  });
  assert.equal(typeof plugin.poll, "function");
  assert.equal(plugin.actions.preview, undefined);
  assert.equal(plugin.actions.send, undefined);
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

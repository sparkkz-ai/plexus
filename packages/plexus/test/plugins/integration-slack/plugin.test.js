// IS-1: the integration-slack skeleton (plugin/integration.md 1 to 4 and 7):
// refs.parse, the actions schemas and validate, poll over the recorded
// fixtures, and the methods the skeleton leaves unsupported.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createContext } from "plexus-plugin-sdk";
import { createPlugin } from "../../../plugins/integration-slack/src/plugin.js";
import { createClock, createTempFolders } from "../../helpers/index.js";

const require = createRequire(import.meta.url);
const Ajv2020Module = require("ajv/dist/2020");
const Ajv2020 =
  typeof Ajv2020Module === "function" ? Ajv2020Module : Ajv2020Module.default;

const PKG = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../plugins/integration-slack",
);
const FIXTURES = path.join(PKG, "test/fixtures/integration-slack");
const API = "https://slack.com/api/";
const TOKEN = "xoxp-fake-token-0001";
const SECRETS = { slack_token: TOKEN };
const CONFIG = { member_id: "U0MEMBER1", channels: ["C0WATCH01", "C0WATCH02"] };
const TEAM = "https://example-team.slack.com/";
const AUTH = {
  status: 200,
  body: { ok: true, url: TEAM, user_id: "U0MEMBER1" },
};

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
  return { ctx: /** @type {any} */ (ctx), requests };
}

/**
 * The Web API URL of a method with its query, in order.
 * @param {string} method @param {[string, string][]} [query]
 */
function url(method, query = []) {
  const u = new URL(API + method);
  for (const [k, v] of query) u.searchParams.append(k, v);
  return u.toString();
}

/** @param {string} channel */
const infoUrl = (channel) =>
  `GET ${url("conversations.info", [["channel", channel]])}`;

/** @param {Record<string, Reply | Reply[]>} routes */
async function started(routes, clock = createClock("2025-11-29T08:00:00Z")) {
  const { ctx, requests } = fakeCtx({
    [`GET ${API}auth.test`]: AUTH,
    ...routes,
  });
  const plugin = createPlugin({
    now: () => clock.nowMs(),
    sleep: async () => {},
  });
  const init = await plugin.init({ config: CONFIG, secrets: SECRETS }, ctx);
  assert.deepEqual(init, { ok: true });
  requests.length = 0;
  return { plugin, ctx, requests };
}

/** @param {string} id */
const msgRef = (id) => ({ system: "slack", kind: "message", id });

describe("integration-slack skeleton", () => {
  test("plan:IS-1-4 refs.parse gives one canonical message ref per permalink, in order", async () => {
    const plugin = createPlugin({ now: () => 0 });
    const parse = (/** @type {any} */ text) =>
      plugin.refs.parse({ text }, /** @type {any} */ ({}));

    assert.deepEqual(
      await parse(
        "https://example-team.slack.com/archives/C0WATCH01/p1764400300000300 and " +
          "https://Example-Team.slack.com/archives/c0watch01/p1764400300000300?thread_ts=1764400000.000100&cid=C0WATCH01, " +
          "then https://acme.enterprise.slack.com/archives/G0PRIV001/p1764400000000100.",
      ),
      {
        ok: true,
        refs: [
          msgRef("C0WATCH01:1764400300.000300"),
          msgRef("G0PRIV001:1764400000.000100"),
        ],
      },
    );
    assert.deepEqual(
      await parse(
        "No refs: https://example.com/archives/C0WATCH01/p1764400300000300, " +
          "https://example-team.slack.com/archives/C0WATCH01/p123 and C0WATCH01:1764400300.000300",
      ),
      { ok: true, refs: [] },
    );

    const many = Array.from(
      { length: 120 },
      (_, i) =>
        `https://example-team.slack.com/archives/C0WATCH01/p${1764400000000000 + i}`,
    ).join(" ");
    const capped = await parse(many);
    assert.equal(capped.refs.length, 100);
    assert.deepEqual(capped.refs[99], msgRef("C0WATCH01:1764400000.000099"));

    for (const text of [42, null, undefined, "x".repeat(100001)]) {
      const r = await parse(text);
      assert.equal(r.ok, false);
      assert.equal(r.code, "invalid");
      assert.equal(r.field, "/text");
    }
  });

  test("plan:IS-1-5 actions.list gives message.post and message.reply with 2020-12 target schemas", async () => {
    const plugin = createPlugin({ now: () => 0 });
    const r = await plugin.actions.list({}, /** @type {any} */ ({}));
    assert.equal(r.ok, true);
    assert.deepEqual(
      r.actions.map((/** @type {any} */ a) => a.name),
      ["message.post", "message.reply"],
    );
    const ajv = new Ajv2020({ strict: true });
    /** @type {Record<string, any>} */
    const check = {};
    for (const a of r.actions) {
      assert.equal(a.content_schema, undefined, "content is a plain string");
      assert.equal(a.target_schema.type, "object");
      check[a.name] = ajv.compile(a.target_schema);
    }
    const post = check["message.post"];
    assert.equal(post({ channel: "C0WATCH01" }), true);
    assert.equal(post({}), false);
    assert.equal(post({ channel: 7 }), false);
    assert.equal(post({ channel: "C0WATCH01", thread_ts: "1.2" }), false);
    const reply = check["message.reply"];
    assert.equal(
      reply({ channel: "C0WATCH01", thread_ts: "1764400300.000300" }),
      true,
    );
    assert.equal(reply({ channel: "C0WATCH01" }), false);
    assert.equal(reply({ thread_ts: "1764400300.000300" }), false);
  });

  test("plan:IS-1-6 actions.validate checks membership with GET requests only", async () => {
    const member = {
      status: 200,
      body: { ok: true, channel: { id: "C0WATCH01", is_member: true } },
    };
    const { plugin, ctx, requests } = await started({
      [infoUrl("C0WATCH01")]: member,
      [infoUrl("D0DIRECT1")]: {
        status: 200,
        body: { ok: true, channel: { id: "D0DIRECT1", is_im: true } },
      },
      [infoUrl("C0NOTMEM1")]: {
        status: 200,
        body: { ok: true, channel: { id: "C0NOTMEM1", is_member: false } },
      },
      [infoUrl("C0MISSING")]: {
        status: 200,
        body: { ok: false, error: "channel_not_found" },
      },
      [infoUrl("C0LIMITED")]: {
        status: 429,
        headers: { "retry-after": "30" },
        body: { ok: false, error: "ratelimited" },
      },
      [infoUrl("C0REVOKED")]: {
        status: 200,
        body: { ok: false, error: "token_revoked" },
      },
      [infoUrl("C0OFFLINE")]: new Error("connect ECONNREFUSED"),
    });
    const validate = (/** @type {any} */ draft) =>
      plugin.actions.validate(draft, ctx);

    assert.deepEqual(
      await validate({
        action: "message.post",
        target: { channel: "C0WATCH01" },
        content: "Deploy is done.",
      }),
      { ok: true },
    );
    assert.deepEqual(
      await validate({
        id: "01JABCDEFGHJKMNPQRSTVWXYZ0",
        action: "message.reply",
        target: { channel: "C0WATCH01", thread_ts: "1764400300.000300" },
        content: "Thanks.",
        job: "node22",
      }),
      { ok: true },
    );
    assert.deepEqual(
      await validate({
        action: "message.post",
        target: { channel: "D0DIRECT1" },
        content: "Hi",
      }),
      { ok: true },
    );

    /** @param {any} draft @param {string} code @param {string} [field] */
    const fails = async (draft, code, field) => {
      const r = await validate(draft);
      assert.equal(r.ok, false, JSON.stringify(draft));
      assert.equal(r.code, code, JSON.stringify(r));
      assert.equal(r.field, field, JSON.stringify(r));
      assert.equal(typeof r.reason, "string");
      assert.ok(!r.reason.includes(TOKEN));
      return r;
    };
    const post = (/** @type {string} */ channel) => ({
      action: "message.post",
      target: { channel },
      content: "Hello",
    });
    await fails(post("C0NOTMEM1"), "invalid", "/target/channel");
    await fails(post("C0MISSING"), "invalid", "/target/channel");
    const limited = await fails(post("C0LIMITED"), "rate_limited");
    assert.equal(limited.retry_after_s, 30);
    await fails(post("C0REVOKED"), "unauthorized");
    await fails(post("C0OFFLINE"), "unavailable");

    const before = requests.length;
    await fails(
      {
        action: "message.reply",
        target: { channel: "C0WATCH01" },
        content: "x",
      },
      "invalid",
      "/target/thread_ts",
    );
    await fails(
      {
        action: "message.reply",
        target: { channel: "C0WATCH01", thread_ts: "yesterday" },
        content: "x",
      },
      "invalid",
      "/target/thread_ts",
    );
    await fails(
      { action: "message.post", target: {}, content: "x" },
      "invalid",
      "/target/channel",
    );
    await fails(
      {
        action: "message.post",
        target: { channel: "C0WATCH01", extra: 1 },
        content: "x",
      },
      "invalid",
      "/target/extra",
    );
    await fails(
      {
        action: "message.delete",
        target: { channel: "C0WATCH01" },
        content: "x",
      },
      "invalid",
      "/action",
    );
    await fails(
      { action: "message.post", target: { channel: "C0WATCH01" }, content: 7 },
      "invalid",
      "/content",
    );
    await fails(
      {
        action: "message.post",
        target: { channel: "C0WATCH01" },
        content: "x".repeat(65537),
      },
      "invalid",
      "/content",
    );
    await fails(
      { action: "message.post", target: "C0WATCH01", content: "x" },
      "invalid",
      "/target",
    );
    assert.equal(requests.length, before, "shape errors make no request");

    assert.ok(requests.length > 0);
    for (const r of requests) {
      assert.equal(r.method, "GET");
      assert.equal(r.headers.authorization, `Bearer ${TOKEN}`);
    }
  });

  test("plan:IS-1-7 poll replays the recorded fixtures: no history first, then new messages and mentions", async (t) => {
    const { rootDir } = await createTempFolders(t);
    const recorded = JSON.parse(
      await fs.readFile(path.join(FIXTURES, "http.json"), "utf8"),
    );
    // The kit's P7 delay is not part of this behaviour.
    for (const i of recorded.interactions) i.delay_ms = 0;
    await fs.writeFile(
      path.join(rootDir, "http.json"),
      `${JSON.stringify(recorded)}\n`,
    );
    const ctx = createContext(
      {
        config: CONFIG,
        secrets: { slack_token: "xoxp-fake-token-5521" },
        test: { replay_dir: rootDir },
      },
      { stderr: /** @type {any} */ ({ write() {} }) },
    );
    const plugin = createPlugin({
      now: () => Date.parse("2030-01-01T00:00:00Z"),
    });
    assert.deepEqual(
      await plugin.init(
        { config: CONFIG, secrets: { slack_token: "xoxp-fake-token-5521" } },
        ctx,
      ),
      { ok: true },
    );

    const first = await plugin.poll(
      { config: CONFIG, cursor: null, jobs: [] },
      ctx,
    );
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.deepEqual(first.items, []);
    assert.equal(first.sets, undefined);
    assert.equal(first.more, undefined);
    assert.deepEqual(JSON.parse(first.cursor), {
      C0WATCH01: "1764400000.000100",
      C0WATCH02: "1764400200.000000",
      mentions: "1764399000.000200",
    });

    const second = await plugin.poll(
      { config: CONFIG, cursor: first.cursor, jobs: [] },
      ctx,
    );
    assert.equal(second.ok, true, JSON.stringify(second));
    assert.deepEqual(second.items, [
      {
        key: "C0WATCH01:1764400300.000300",
        kind: "message",
        title: "Deploy is done",
        body: "Deploy is done\nAll services green.",
        url: `${TEAM}archives/C0WATCH01/p1764400300000300`,
        updated: "2025-11-29T07:11:40.000Z",
      },
      {
        key: "C0WATCH02:1764400400.000400",
        kind: "message",
        title: "<@U0MEMBER1> can you review the rollout plan?",
        body: "<@U0MEMBER1> can you review the rollout plan?",
        url: `${TEAM}archives/C0WATCH02/p1764400400000400`,
        updated: "2025-11-29T07:13:20.000Z",
      },
      {
        key: "C0OTHER99:1764400500.000500",
        kind: "message",
        title: "<@U0MEMBER1> ping on the release notes",
        body: "<@U0MEMBER1> ping on the release notes",
        url: `${TEAM}archives/C0OTHER99/p1764400500000500`,
        updated: "2025-11-29T07:15:00.000Z",
      },
    ]);
    assert.equal(second.sets, undefined);
    assert.deepEqual(JSON.parse(second.cursor), {
      C0WATCH01: "1764400300.000300",
      C0WATCH02: "1764400400.000400",
      mentions: "1764400500.000500",
    });

    // Every recorded request was used, and nothing else was asked for.
    const leftover = await plugin.poll(
      { config: CONFIG, cursor: second.cursor, jobs: [] },
      ctx,
    );
    assert.equal(leftover.ok, false);
    assert.equal(leftover.code, "unavailable");
  });

  test("plan:IS-1-8 poll titles, own messages, a channel added later, and the 500-item limit", async () => {
    const cursor = JSON.stringify({
      C0WATCH01: "1764400000.000100",
      mentions: "1764400000.000100",
    });
    const long = `${"word ".repeat(40)}end`;
    const messages = [
      {
        user: "U0OTHER01",
        text: `  ${long}\nsecond line`,
        ts: "1764400600.000600",
      },
      { user: "U0OTHER01", text: "", ts: "1764400550.000550" },
      {
        user: "U0OTHER01",
        subtype: "thread_broadcast",
        text: "Also here",
        ts: "1764400500.000500",
      },
      { user: "U0MEMBER1", text: "My own note", ts: "1764400400.000400" },
    ];
    const { plugin, ctx } = await started({
      [`GET ${url("conversations.history", [
        ["channel", "C0WATCH01"],
        ["oldest", "1764400000.000100"],
        ["limit", "200"],
      ])}`]: { status: 200, body: { ok: true, messages, has_more: false } },
      [`GET ${url("conversations.history", [
        ["channel", "C0WATCH02"],
        ["limit", "1"],
      ])}`]: {
        status: 200,
        body: {
          ok: true,
          messages: [
            { user: "U0OTHER01", text: "old", ts: "1764300000.000001" },
          ],
        },
      },
      [`GET ${url("search.messages", [
        ["query", "<@U0MEMBER1>"],
        ["sort", "timestamp"],
        ["sort_dir", "desc"],
        ["count", "100"],
        ["page", "1"],
      ])}`]: {
        status: 200,
        body: {
          ok: true,
          messages: { matches: [], paging: { page: 1, pages: 1 } },
        },
      },
    });
    const r = await plugin.poll({ config: CONFIG, cursor, jobs: [] }, ctx);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(
      r.items.map((/** @type {any} */ i) => [i.key, i.title]),
      [
        ["C0WATCH01:1764400500.000500", "Also here"],
        ["C0WATCH01:1764400600.000600", long.slice(0, 120)],
      ],
    );
    // A channel new to the cursor starts at its latest message: no history.
    assert.deepEqual(JSON.parse(r.cursor), {
      C0WATCH01: "1764400600.000600",
      C0WATCH02: "1764300000.000001",
      mentions: "1764400000.000100",
    });

    const many = Array.from({ length: 501 }, (_, i) => ({
      user: "U0OTHER01",
      text: `message ${i}`,
      ts: `${1764401000 + i}.000000`,
    })).reverse();
    const big = await started({
      [`GET ${url("conversations.history", [
        ["channel", "C0WATCH01"],
        ["oldest", "1764400000.000100"],
        ["limit", "200"],
      ])}`]: {
        status: 200,
        body: { ok: true, messages: many, has_more: false },
      },
      [`GET ${url("search.messages", [
        ["query", "<@U0MEMBER1>"],
        ["sort", "timestamp"],
        ["sort_dir", "desc"],
        ["count", "100"],
        ["page", "1"],
      ])}`]: {
        status: 200,
        body: {
          ok: true,
          messages: { matches: [], paging: { page: 1, pages: 1 } },
        },
      },
    });
    const capped = await big.plugin.poll(
      { config: { ...CONFIG, channels: ["C0WATCH01"] }, cursor, jobs: [] },
      big.ctx,
    );
    assert.equal(capped.ok, true, JSON.stringify(capped));
    assert.equal(capped.items.length, 500);
    assert.equal(capped.more, true);
    assert.equal(capped.items[0].key, "C0WATCH01:1764401000.000000");
    assert.equal(JSON.parse(capped.cursor).C0WATCH01, "1764401499.000000");
  });

  test("plan:IS-1-9 poll refuses bad params and keeps the cursor when Slack refuses", async () => {
    const { plugin, ctx, requests } = await started({
      [`GET ${url("conversations.history", [
        ["channel", "C0WATCH01"],
        ["limit", "1"],
      ])}`]: {
        status: 429,
        headers: { "retry-after": "45" },
        body: { ok: false, error: "ratelimited" },
      },
      [`GET ${url("conversations.history", [
        ["channel", "C0BROKEN1"],
        ["limit", "1"],
      ])}`]: { status: 200, body: { ok: false, error: "invalid_auth" } },
      [`GET ${url("conversations.history", [
        ["channel", "C0GONE001"],
        ["limit", "1"],
      ])}`]: { status: 200, body: { ok: false, error: "channel_not_found" } },
    });
    /** @param {any} params @param {string} code @param {string} [field] */
    const fails = async (params, code, field) => {
      const r = await plugin.poll(params, ctx);
      assert.equal(r.ok, false, JSON.stringify(r));
      assert.equal(r.code, code, JSON.stringify(r));
      assert.equal(r.field, field, JSON.stringify(r));
      assert.equal(r.cursor, undefined);
      return r;
    };
    await fails({ config: "x", cursor: null, jobs: [] }, "invalid", "/config");
    await fails({ config: CONFIG, cursor: 7, jobs: [] }, "invalid", "/cursor");
    await fails(
      { config: CONFIG, cursor: "not json", jobs: [] },
      "invalid",
      "/cursor",
    );
    await fails(
      { config: CONFIG, cursor: '{"C0WATCH01": 5}', jobs: [] },
      "invalid",
      "/cursor",
    );
    await fails({ config: CONFIG, cursor: null, jobs: {} }, "invalid", "/jobs");
    await fails(
      { config: { member_id: "nobody", channels: [] }, cursor: null, jobs: [] },
      "invalid",
      "/config/member_id",
    );
    await fails(
      {
        config: { member_id: "U0MEMBER1", channels: ["general"] },
        cursor: null,
        jobs: [],
      },
      "invalid",
      "/config/channels/0",
    );
    assert.equal(requests.length, 0, "bad params make no request");

    const limited = await fails(
      { config: CONFIG, cursor: null, jobs: [] },
      "rate_limited",
    );
    assert.equal(limited.retry_after_s, 45);
    await fails(
      {
        config: { ...CONFIG, channels: ["C0BROKEN1"] },
        cursor: null,
        jobs: [],
      },
      "unauthorized",
    );
    await fails(
      {
        config: { ...CONFIG, channels: ["C0GONE001"] },
        cursor: null,
        jobs: [],
      },
      "invalid",
      "/config/channels/0",
    );
  });

  test("plan:IS-1-10 init checks the token with auth.test and stays up when Slack is unreachable", async () => {
    const plugin = createPlugin({ now: () => 0 });
    for (const error of [
      "invalid_auth",
      "not_authed",
      "token_revoked",
      "account_inactive",
    ]) {
      const { ctx, requests } = fakeCtx({
        [`GET ${API}auth.test`]: { status: 200, body: { ok: false, error } },
      });
      const r = await plugin.init({ config: CONFIG, secrets: SECRETS }, ctx);
      assert.equal(r.ok, false);
      assert.equal(r.code, "unauthorized");
      assert.ok(!r.reason.includes(TOKEN));
      assert.equal(requests[0].headers.authorization, `Bearer ${TOKEN}`);
    }
    const refused = fakeCtx({
      [`GET ${API}auth.test`]: { status: 401, body: {} },
    });
    assert.equal(
      (await plugin.init({ config: CONFIG, secrets: SECRETS }, refused.ctx))
        .code,
      "unauthorized",
    );

    const missing = fakeCtx({});
    const r = await plugin.init({ config: CONFIG, secrets: {} }, missing.ctx);
    assert.equal(r.code, "unauthorized");
    assert.equal(missing.requests.length, 0);

    for (const reply of [
      new Error("getaddrinfo ENOTFOUND slack.com"),
      { status: 503, body: "down" },
    ]) {
      const { ctx } = fakeCtx({ [`GET ${API}auth.test`]: reply });
      assert.deepEqual(
        await plugin.init({ config: CONFIG, secrets: SECRETS }, ctx),
        { ok: true },
      );
    }
  });

  test("plan:IS-1-11 the skeleton answers refs.get, actions.preview and actions.send with unsupported", async () => {
    const { plugin, ctx, requests } = await started({});
    assert.deepEqual(plugin.describe.capabilities, {
      refs: true,
      poll: true,
      actions: true,
      ref_kinds: ["message"],
    });
    const draft = {
      action: "message.post",
      target: { channel: "C0WATCH01" },
      content: "Hello",
    };
    for (const r of [
      await plugin.refs.get(
        { refs: [msgRef("C0WATCH01:1764400300.000300")] },
        ctx,
      ),
      await plugin.actions.preview(draft, ctx),
      await plugin.actions.send({ id: "a1", ...draft }, ctx),
    ]) {
      assert.equal(r.ok, false);
      assert.equal(r.code, "unsupported");
    }
    assert.equal(requests.length, 0);
  });
});

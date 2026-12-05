// SL-1: the mentions scan that replaces search.messages for a token without
// `search:read` (an OAuth sign-in token), and the member id default.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createPlugin } from "../../../plugins/integration-slack/src/plugin.js";

const API = "https://slack.com/api/";
const ME = "U0MEMBER1";
const MENTION = `<@${ME}> can you look?`;

/** @param {string} method @param {[string, string][]} [query] */
function url(method, query = []) {
  const u = new URL(API + method);
  for (const [k, v] of query) u.searchParams.append(k, v);
  return `GET ${u.toString()}`;
}

const SEARCH = url("search.messages", [
  ["query", `<@${ME}>`],
  ["sort", "timestamp"],
  ["sort_dir", "desc"],
  ["count", "1"],
]);
const CONVERSATIONS = url("users.conversations", [
  ["types", "im,mpim"],
  ["exclude_archived", "true"],
  ["limit", "200"],
]);
const latest = (/** @type {string} */ c) =>
  url("conversations.history", [
    ["channel", c],
    ["limit", "1"],
  ]);
const since = (/** @type {string} */ c, /** @type {string} */ ts) =>
  url("conversations.history", [
    ["channel", c],
    ["oldest", ts],
    ["limit", "200"],
  ]);

/** @param {Record<string, any>} routes */
function fakeCtx(routes) {
  /** @type {string[]} */
  const requests = [];
  return {
    requests,
    ctx: /** @type {any} */ ({
      log: { info() {}, warn() {}, error() {} },
      async http(/** @type {string} */ u, options = {}) {
        const key = `${(options.method ?? "GET").toUpperCase()} ${u}`;
        requests.push(key);
        const r = routes[key];
        if (!r) throw new Error(`unexpected ${key}`);
        const reply = Array.isArray(r) ? (r.length > 1 ? r.shift() : r[0]) : r;
        return {
          status: reply.status ?? 200,
          ok: (reply.status ?? 200) < 300,
          headers: new Headers(),
          async json() {
            return structuredClone(reply.body);
          },
        };
      },
    }),
  };
}

const ok = (/** @type {any} */ body) => ({ body: { ok: true, ...body } });
const noSearch = { body: { ok: false, error: "missing_scope" } };
const AUTH = ok({ url: "https://example-team.slack.com/", user_id: ME });
const msg = (
  /** @type {string} */ ts,
  /** @type {string} */ text,
  user = "U0OTHER01",
) => ({ type: "message", ts, user, text });

const clock = { ms: 1764400000000 };

/** @param {Record<string, any>} routes @param {any} [secrets] */
async function started(routes, secrets = { slack_token: "xoxp-fake" }) {
  clock.ms = 1764400000000;
  const { ctx, requests } = fakeCtx({ [url("auth.test")]: AUTH, ...routes });
  const plugin = createPlugin({ now: () => clock.ms });
  assert.deepEqual(await plugin.init({ config: {}, secrets }, ctx), {
    ok: true,
  });
  requests.length = 0;
  return { plugin, ctx, requests };
}

test("behaviour:SL1-20 without search:read the scan reads watched channels and direct conversations for mentions", async () => {
  const { plugin, ctx, requests } = await started({
    [latest("C0WATCH01")]: ok({ messages: [msg("1764400000.000100", "hi")] }),
    [SEARCH]: noSearch,
    [CONVERSATIONS]: ok({
      channels: [{ id: "D0DIRECT1" }, { id: "G0GROUP01" }, { id: "C0WATCH01" }],
    }),
    [since("C0WATCH01", "1764400000.000100")]: ok({
      messages: [
        msg("1764400300.000100", `${MENTION} watched`),
        msg("1764400200.000100", "plain watched message"),
      ],
    }),
    [since("D0DIRECT1", "1764400000.000000")]: ok({
      messages: [
        msg("1764400500.000100", "no mention here"),
        msg("1764400400.000100", `${MENTION} direct`),
        msg("1764400350.000100", `<@${ME}> mine`, ME),
      ],
    }),
    [since("G0GROUP01", "1764400000.000000")]: ok({
      messages: [msg("1764400600.000100", `hello <@${ME}|me>`)],
    }),
  });
  const config = { member_id: ME, channels: ["C0WATCH01"] };

  const first = await plugin.poll({ config, cursor: null, jobs: [] }, ctx);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.deepEqual(first.items, []);
  const cursor = JSON.parse(first.cursor);
  assert.deepEqual(Object.keys(cursor).sort(), [
    "C0WATCH01",
    "_dm_floor",
    "_dm_listed",
  ]);
  assert.equal(cursor._dm_floor, "1764400000.000000");
  assert.equal(
    requests.some((r) => r.includes("D0DIRECT1") || r.includes("G0GROUP01")),
    false,
    "a baseline poll reads no direct conversation",
  );

  // The next full pass (an hour on) reads each conversation from the floor.
  clock.ms += 3600001;
  const second = await plugin.poll(
    { config, cursor: first.cursor, jobs: [] },
    ctx,
  );
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.deepEqual(
    second.items.map((/** @type {any} */ i) => i.key),
    [
      "C0WATCH01:1764400200.000100",
      "C0WATCH01:1764400300.000100",
      "D0DIRECT1:1764400400.000100",
      "G0GROUP01:1764400600.000100",
    ],
  );
  const next = JSON.parse(second.cursor);
  assert.equal(next.D0DIRECT1, "1764400500.000100");
  assert.equal(next.G0GROUP01, "1764400600.000100");
  assert.equal(
    requests.filter((r) => r === SEARCH).length,
    1,
    "search is tried once, then the scan is used",
  );
  assert.equal(
    requests.filter((r) => r === since("C0WATCH01", "1764400000.000100"))
      .length,
    1,
    "a watched channel is read once",
  );
});

test("behaviour:SL1-21 with search:read the mentions search is used and no conversation is scanned", async () => {
  const { plugin, ctx, requests } = await started({
    [SEARCH]: ok({ messages: { matches: [], paging: { pages: 1 } } }),
  });
  const r = await plugin.poll(
    { config: { member_id: ME, channels: [] }, cursor: null, jobs: [] },
    ctx,
  );
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(
    requests.some((q) => q.includes("users.conversations")),
    false,
  );
  assert.ok(JSON.parse(r.cursor).mentions);
});

test("behaviour:SL1-22 member_id defaults to the token's own member id", async () => {
  const { plugin, ctx } = await started({
    [SEARCH]: ok({ messages: { matches: [], paging: { pages: 1 } } }),
  });
  const r = await plugin.poll(
    { config: { channels: [] }, cursor: null, jobs: [] },
    ctx,
  );
  assert.equal(r.ok, true, JSON.stringify(r));

  const bare = createPlugin({ now: () => 0 });
  const failing = fakeCtx({
    [url("auth.test")]: { body: { ok: false, error: "x" } },
  });
  await bare.init({ config: {}, secrets: { slack_token: "t" } }, failing.ctx);
  const none = await bare.poll(
    { config: { channels: [] }, cursor: null, jobs: [] },
    failing.ctx,
  );
  assert.equal(none.code, "invalid");
  assert.equal(none.field, "/config/member_id");
});

test("behaviour:SL1-23 an expired or revoked token surfaces as unauthorized from the scan", async () => {
  const { plugin, ctx } = await started({
    [SEARCH]: noSearch,
    [CONVERSATIONS]: { body: { ok: false, error: "token_expired" } },
  });
  const r = await plugin.poll(
    { config: { member_id: ME, channels: [] }, cursor: null, jobs: [] },
    ctx,
  );
  assert.equal(r.ok, false);
  assert.equal(r.code, "unauthorized");
  assert.equal(r.cursor, undefined);
});

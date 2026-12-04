// SL-2: `backfill_hours`: a first poll reads history since then instead of
// starting at the latest message (the clock is injected: 1764400000000).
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
const AUTH = ok({ url: "https://example-team.slack.com/", user_id: ME });
const msg = (
  /** @type {string} */ ts,
  /** @type {string} */ text,
  user = "U0OTHER01",
) => ({ type: "message", ts, user, text });
const FLOOR = "1764313600.000000"; // now minus 24 hours
const MENTIONS_URL = url("search.messages", [
  ["query", `<@${ME}>`],
  ["sort", "timestamp"],
  ["sort_dir", "desc"],
  ["count", "100"],
  ["page", "1"],
]);
const mentions = (/** @type {any[]} */ matches) => ({
  [MENTIONS_URL]: ok({ messages: { matches, paging: { pages: 1 } } }),
});

/** @param {Record<string, any>} routes */
async function started(routes) {
  const { ctx } = fakeCtx({ [url("auth.test")]: AUTH, ...routes });
  const plugin = createPlugin({ now: () => 1764400000000 });
  assert.deepEqual(
    await plugin.init(
      { config: {}, secrets: { slack_token: "xoxp-fake" } },
      ctx,
    ),
    { ok: true },
  );
  return { plugin, ctx };
}

test("behaviour:SL2-01 backfill_hours 0 is unchanged: the first poll returns no history", async () => {
  const { plugin, ctx } = await started({
    [latest("C0WATCH01")]: ok({ messages: [msg("1764399000.000100", "old")] }),
    [SEARCH]: ok({
      messages: { matches: [{ ts: "1764398000.000100" }] },
    }),
  });
  const config = { member_id: ME, channels: ["C0WATCH01"], backfill_hours: 0 };
  const r = await plugin.poll({ config, cursor: null, jobs: [] }, ctx);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.items, []);
  assert.deepEqual(JSON.parse(r.cursor), {
    C0WATCH01: "1764399000.000100",
    mentions: "1764398000.000100",
  });
});

test("behaviour:SL2-02 backfill_hours 24 reads the last 24 hours on the first poll and ends the cursor at the newest read", async () => {
  const hit = {
    ts: "1764350000.000100",
    user: "U0OTHER01",
    text: `${MENTION} elsewhere`,
    channel: { id: "C0OTHER01" },
  };
  const { plugin, ctx } = await started({
    [since("C0WATCH01", FLOOR)]: ok({
      messages: [
        msg("1764330000.000100", `${MENTION} in watched`),
        msg("1764320000.000100", "plain watched"),
      ],
    }),
    ...mentions([
      hit,
      {
        ts: "1764330000.000100",
        user: "U0OTHER01",
        text: `${MENTION} in watched`,
        channel: { id: "C0WATCH01" },
      },
    ]),
    [since("C0WATCH01", "1764330000.000100")]: ok({ messages: [] }),
  });
  const config = {
    member_id: ME,
    channels: ["C0WATCH01"],
    backfill_hours: 24,
  };
  const first = await plugin.poll({ config, cursor: null, jobs: [] }, ctx);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.deepEqual(
    first.items.map((/** @type {any} */ i) => [i.key, i.event.type]),
    [
      ["C0WATCH01:1764320000.000100", "posted"],
      ["C0WATCH01:1764330000.000100", "mentioned"],
      ["C0OTHER01:1764350000.000100", "mentioned"],
    ],
  );
  assert.deepEqual(JSON.parse(first.cursor), {
    C0WATCH01: "1764330000.000100",
    mentions: "1764350000.000100",
  });

  // Only a first poll backfills: the next one continues from the cursor.
  const again = await plugin.poll(
    { config, cursor: first.cursor, jobs: [] },
    ctx,
  );
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.deepEqual(again.items, []);
});

test("behaviour:SL2-03 backfill_hours outside 0..168 is invalid", async () => {
  const { plugin, ctx } = await started({});
  for (const bad of [-1, 169, "24"]) {
    const r = await plugin.poll(
      {
        config: { member_id: ME, backfill_hours: bad },
        cursor: null,
        jobs: [],
      },
      ctx,
    );
    assert.equal(r.ok, false);
    assert.equal(r.code, "invalid");
  }
});

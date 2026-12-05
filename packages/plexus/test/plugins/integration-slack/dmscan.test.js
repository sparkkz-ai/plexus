// SL-3: the direct-conversation scan stays cheap: no per-conversation read on
// a baseline poll, only recently active conversations between hourly full
// passes, bounded concurrency, Retry-After honoured, and a time budget.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createPlugin } from "../../../plugins/integration-slack/src/plugin.js";

const ME = "U0MEMBER1";
const T0 = 1764400000000;
const HOUR = 3600000;
const CONFIG = { member_id: ME, channels: [] };

/**
 * A fake Slack: `history(channel, oldest)` answers conversations.history,
 * every call advances the clock by `callMs`.
 * @param {{ids: string[], history?: (c: string, o: string | null) => any, callMs?: number}} o
 */
function fake(o) {
  const clock = { ms: T0 };
  /** @type {string[]} */
  const requests = [];
  /** @type {number[]} */
  const sleeps = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const ctx = /** @type {any} */ ({
    log: { info() {}, warn() {}, error() {} },
    async http(/** @type {string} */ u) {
      const url = new URL(u);
      const method = url.pathname.split("/").pop();
      requests.push(`${method} ${url.searchParams.get("channel") ?? ""}`);
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 1));
      clock.ms += o.callMs ?? 0;
      inFlight--;
      /** @type {any} */
      let reply = { status: 200, body: { ok: true } };
      if (method === "auth.test") reply.body = { ok: true, user_id: ME };
      else if (method === "search.messages")
        reply.body = { ok: false, error: "missing_scope" };
      else if (method === "users.conversations")
        reply.body = { ok: true, channels: o.ids.map((id) => ({ id })) };
      else if (method === "conversations.history")
        reply = o.history?.(
          /** @type {string} */ (url.searchParams.get("channel")),
          url.searchParams.get("oldest"),
        ) ?? { status: 200, body: { ok: true, messages: [] } };
      return {
        status: reply.status,
        ok: reply.status < 300,
        headers: new Headers(reply.headers ?? {}),
        async json() {
          return structuredClone(reply.body);
        },
      };
    },
  });
  const plugin = createPlugin({
    now: () => clock.ms,
    sleep: async (/** @type {number} */ ms) => {
      sleeps.push(ms);
      clock.ms += ms;
    },
  });
  return { clock, requests, sleeps, ctx, plugin, max: () => maxInFlight };
}

/** @param {string} ts */
const hit = (ts) => ({
  status: 200,
  body: {
    ok: true,
    messages: [{ type: "message", ts, user: "U0OTHER01", text: `<@${ME}> hi` }],
  },
});

/** @param {any} f */
async function start(f) {
  await f.plugin.init(
    { config: {}, secrets: { slack_token: "xoxp-fake" } },
    f.ctx,
  );
  f.requests.length = 0;
}

const ids = Array.from(
  { length: 10 },
  (_, i) => `D0CONV${String(i).padStart(3, "0")}`,
);

test("behaviour:SL3-01 a baseline poll lists conversations and reads none", async () => {
  const f = fake({ ids });
  await start(f);
  const r = await f.plugin.poll(
    { config: CONFIG, cursor: null, jobs: [] },
    f.ctx,
  );
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(
    f.requests.filter((q) => q.startsWith("conversations.history")).length,
    0,
  );
  const cursor = JSON.parse(r.cursor);
  assert.equal(cursor._dm_floor, "1764400000.000000");
  assert.ok(cursor._dm_listed);
});

test("behaviour:SL3-02 between full passes only recently active conversations are read", async () => {
  const f = fake({ ids });
  await start(f);
  const cursor = JSON.stringify({
    _dm_floor: "1764400000.000000",
    _dm_listed: "1764400000.000000",
    [ids[0]]: "1764399900.000000",
    [ids[1]]: "1763000000.000000",
  });
  f.clock.ms += 600000;
  const r = await f.plugin.poll({ config: CONFIG, cursor, jobs: [] }, f.ctx);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(
    f.requests.filter((q) => q.startsWith("conversations.history")),
    [`conversations.history ${ids[0]}`],
  );
  assert.equal(
    f.requests.some((q) => q.startsWith("users.conversations")),
    false,
  );
  assert.equal(
    JSON.parse(r.cursor)[ids[1]],
    "1763000000.000000",
    "a dropped cursor is kept",
  );
});

test("behaviour:SL3-03 a conversation dropped from the active set loses nothing when it wakes", async () => {
  const dropped = ids[1];
  const f = fake({
    ids,
    history: (c, oldest) =>
      c === dropped && oldest === "1763000000.000000"
        ? hit("1764403000.000100")
        : undefined,
  });
  await start(f);
  const cursor = JSON.stringify({
    _dm_floor: "1764400000.000000",
    _dm_listed: "1764400000.000000",
    [dropped]: "1763000000.000000",
  });
  f.clock.ms += HOUR + 1000;
  const r = await f.plugin.poll({ config: CONFIG, cursor, jobs: [] }, f.ctx);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(
    r.items.map((/** @type {any} */ i) => i.key),
    [`${dropped}:1764403000.000100`],
  );
  assert.equal(JSON.parse(r.cursor)[dropped], "1764403000.000100");
  assert.equal(JSON.parse(r.cursor)._dm_listed, "1764403601.000000");
});

test("behaviour:SL3-04 reads run at most four at a time", async () => {
  const f = fake({ ids });
  await start(f);
  const cursor = JSON.stringify({
    _dm_floor: "1764400000.000000",
    _dm_listed: "1764300000.000000",
  });
  const r = await f.plugin.poll({ config: CONFIG, cursor, jobs: [] }, f.ctx);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(
    f.requests.filter((q) => q.startsWith("conversations.history")).length,
    10,
  );
  assert.ok(f.max() <= 4, `concurrency ${f.max()}`);
});

test("behaviour:SL3-05 a time budget stops the poll; unread conversations keep their cursor and it is repeated", async () => {
  const f = fake({ ids, callMs: 30000 });
  await start(f);
  const cursor = JSON.stringify({
    _dm_floor: "1764400000.000000",
    _dm_listed: "1764300000.000000",
    [ids[9]]: "1764399000.000000",
  });
  const r = await f.plugin.poll({ config: CONFIG, cursor, jobs: [] }, f.ctx);
  assert.equal(r.ok, true, JSON.stringify(r));
  const reads = f.requests.filter((q) => q.startsWith("conversations.history"));
  assert.ok(reads.length < 10, `${reads.length} reads`);
  assert.equal(r.more, true);
  const next = JSON.parse(r.cursor);
  assert.equal(
    next._dm_listed,
    "1764300000.000000",
    "the pass is not marked complete",
  );
  assert.equal(next[ids[9]], "1764399000.000000");
});

test("behaviour:SL3-06 a 429 is waited out by Retry-After inside the budget", async () => {
  let n = 0;
  const f = fake({
    ids: [ids[0]],
    history: (c) => {
      if (n++ === 0) {
        return {
          status: 429,
          headers: { "retry-after": "7" },
          body: { ok: false },
        };
      }
      return hit("1764400900.000100");
    },
  });
  await start(f);
  const cursor = JSON.stringify({
    _dm_floor: "1764400000.000000",
    _dm_listed: "1764300000.000000",
  });
  const r = await f.plugin.poll({ config: CONFIG, cursor, jobs: [] }, f.ctx);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(f.sleeps, [7000]);
  assert.equal(r.items.length, 1);
});

test("behaviour:SL3-07 a 429 that would outlast the budget fails as rate_limited with the cursor untouched", async () => {
  const f = fake({
    ids: [ids[0]],
    history: () => ({
      status: 429,
      headers: { "retry-after": "900" },
      body: { ok: false },
    }),
  });
  await start(f);
  const cursor = JSON.stringify({
    _dm_floor: "1764400000.000000",
    _dm_listed: "1764300000.000000",
  });
  const r = await f.plugin.poll({ config: CONFIG, cursor, jobs: [] }, f.ctx);
  assert.equal(r.ok, false);
  assert.equal(r.code, "rate_limited");
  assert.equal(r.retry_after_s, 900);
  assert.deepEqual(f.sleeps, []);
});

test("behaviour:SL3-08 describe declares the poll and send timeouts", () => {
  const plugin = createPlugin({ now: () => T0 });
  const d = /** @type {any} */ (plugin).describe;
  const described = typeof d === "function" ? d() : d;
  assert.equal(described.timeouts.poll, 120000);
  assert.equal(described.timeouts["actions.send"], 300000);
});

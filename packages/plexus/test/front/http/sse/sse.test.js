// The event stream (spec/api/http.md section 4; ux/README.md section 9):
// `GET /api/events` with `hello`, `change` and `reset` frames that carry only
// the revision, replay after `Last-Event-ID`, and `: ping` on quiet. The
// front end runs on 127.0.0.1 port 0 over a real state database; keep-alive
// uses injected timers.

import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { describe, test } from "node:test";
import { appendEvents } from "../../../../src/core/events/index.js";
import {
  createTestCredentialSource,
  loadRegistry,
} from "../../../../src/core/registry/index.js";
import { openStateDb } from "../../../../src/core/store/state/index.js";
import { createHttpHandler } from "../../../../src/front/http/index.js";
import {
  createEventStream,
  trackCommits,
} from "../../../../src/front/http/sse/index.js";
import {
  openServerHarness,
  TEST_TIMEOUT_MS,
  USER_TOKEN,
} from "../../../core/server/harness.js";
import {
  createClock,
  createIdGenerator,
  createTempFolders,
  startTestServer,
} from "../../../helpers/index.js";

const TOKEN = "pxu_user";
const COOKIE = "cookie-user";
const WAIT_MS = 10000;

/** Timers that fire only when the test advances them. */
function createFakeTimers() {
  let now = 0;
  /** @type {{ at: number, fn: () => void, live: boolean }[]} */
  const pending = [];
  return {
    /**
     * @param {() => void} fn
     * @param {number} ms
     */
    setTimeout(fn, ms) {
      const handle = { at: now + ms, fn, live: true };
      pending.push(handle);
      return handle;
    },
    /** @param {any} handle */
    clearTimeout(handle) {
      if (handle) handle.live = false;
    },
    /** @param {number} ms */
    advance(ms) {
      now += ms;
      for (const h of [...pending]) {
        if (h.live && h.at <= now) {
          h.live = false;
          h.fn();
        }
      }
    },
    live() {
      return pending.filter((h) => h.live).length;
    },
  };
}

/**
 * @typedef {object} Frame
 * @property {string} [id]
 * @property {string} [event]
 * @property {any} [data]
 * @property {string} [comment]
 * @property {number} [retry]
 */

/**
 * Parses the complete SSE blocks in `text`.
 * @param {string} text
 * @returns {Frame[]}
 */
function parseFrames(text) {
  /** @type {Frame[]} */
  const frames = [];
  const blocks = text.split("\n\n");
  blocks.pop();
  for (const block of blocks) {
    /** @type {any} */
    const frame = {};
    for (const line of block.split("\n")) {
      if (line.startsWith(":")) {
        frame.comment = line.slice(1).trim();
        continue;
      }
      const at = line.indexOf(":");
      const field = line.slice(0, at);
      const value = line.slice(at + 1).replace(/^ /, "");
      if (field === "data") frame.data = JSON.parse(value);
      else if (field === "retry") frame.retry = Number(value);
      else if (field === "id" || field === "event") frame[field] = value;
    }
    frames.push(frame);
  }
  return frames;
}

/**
 * Opens `/api/events`; resolves once the response headers arrive.
 * @param {number} port
 * @param {Record<string, string>} headers
 * @returns {Promise<any>}
 */
function connect(port, headers) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      {
        host: "127.0.0.1",
        port,
        path: "/api/events",
        headers: {
          host: `127.0.0.1:${port}`,
          accept: "text/event-stream",
          ...headers,
        },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          text += chunk;
        });
        const ended = new Promise((r) => res.on("close", () => r(undefined)));
        resolve({
          status: res.statusCode,
          headers: res.headers,
          text: () => text,
          frames: () => parseFrames(text),
          ended,
          close: () => req.destroy(),
          /**
           * Resolves with the frames once `cond` holds for them.
           * @param {(frames: Frame[]) => boolean} cond
           */
          async until(cond) {
            for (let waited = 0; waited < WAIT_MS; waited += 10) {
              const frames = parseFrames(text);
              if (cond(frames)) return frames;
              await new Promise((r) => setTimeout(r, 10));
            }
            throw new Error(`timed out; the stream holds:\n${text}`);
          },
        });
      },
    );
    req.on("error", reject);
  });
}

/** @param {Frame[]} frames */
const changes = (frames) => frames.filter((x) => x.event === "change");

/**
 * Starts the front end with the event stream over a fresh state database.
 * @param {import("node:test").TestContext} t
 */
async function openHarness(t) {
  const folders = await createTempFolders();
  const clock = createClock("2027-03-03T10:02:00.000Z");
  const ids = createIdGenerator({ clock });
  const state = openStateDb({
    dbPath: path.join(folders.dataDir, ".plexus", "state.db"),
    clock,
    idGenerator: ids,
  });
  const timers = createFakeTimers();
  const credentials = createTestCredentialSource({
    tokens: new Map([[TOKEN, { credential: "user" }]]),
    cookies: new Map([[COOKIE, { credential: "user" }]]),
  });
  const events = createEventStream({ state, api: 1, timers, credentials });
  trackCommits(state, events.committed);
  const handler = createHttpHandler({
    invoke: async () => ({ ok: false, status: 500 }),
    registry: loadRegistry(),
    credentials,
    ids: () => ids.next(),
    rev: () => state.storeRev(),
    health: { version: "1.0.0", api: 1, pid: 1, started: "x" },
    events,
  });
  const server = await startTestServer(handler);
  t.after(async () => {
    events.close();
    await server.close();
    await state.close();
    await folders.cleanup();
  });

  /**
   * Commits one transaction holding `count` `job.log` events.
   * @param {number} [count]
   */
  function commit(count = 1) {
    const inputs = [];
    for (let i = 0; i < count; i += 1) {
      inputs.push({
        type: "job.log",
        actor: "user",
        job: "node22",
        data: { text: `secret log text ${i}` },
      });
    }
    return state.writeTransaction((tx) => appendEvents(tx, inputs));
  }

  return {
    state,
    timers,
    commit,
    /** @param {Record<string, string>} [headers] */
    connect: (headers = { authorization: `Bearer ${TOKEN}` }) =>
      connect(server.port, headers),
  };
}

describe("event stream", () => {
  test("api:E1", async (t) => {
    const h = await openHarness(t);
    await h.commit();
    const s = await h.connect();
    assert.equal(s.status, 200);
    assert.match(String(s.headers["content-type"]), /^text\/event-stream/);
    assert.equal(s.headers["cache-control"], "no-store");
    let frames = await s.until((f) => f.some((x) => x.event === "hello"));
    assert.equal(frames[0].retry, 3000);
    const hello = frames.find((x) => x.event === "hello");
    assert.deepEqual(hello?.data, { rev: 1, api: 1 });

    const [record] = await h.commit();
    assert.equal(record.seq, 2);
    frames = await s.until((f) => changes(f).length >= 1);
    const [change] = changes(frames);
    assert.equal(change.id, "2");
    assert.deepEqual(change.data, {
      rev: 2,
      events: [
        {
          type: "job.log",
          job: "node22",
          run: null,
          session: null,
          id: record.id,
        },
      ],
    });
    assert.doesNotMatch(s.text(), /secret log text/);
    s.close();
  });

  test("plan:SV-5-1 one change frame per transaction", async (t) => {
    const h = await openHarness(t);
    const s = await h.connect();
    await s.until((f) => f.length >= 2);
    await h.commit(2);
    await h.commit(1);
    const frames = await s.until((f) => changes(f).length >= 2);
    assert.deepEqual(
      changes(frames).map((x) => [x.id, x.data.rev, x.data.events.length]),
      [
        ["2", 2, 2],
        ["3", 3, 1],
      ],
    );
    s.close();
  });

  test("api:E2", async (t) => {
    const h = await openHarness(t);
    await h.commit(1); // rev 1
    await h.commit(2); // rev 3
    await h.commit(1); // rev 4
    const s = await h.connect({
      authorization: `Bearer ${TOKEN}`,
      "last-event-id": "1",
    });
    let frames = await s.until((f) => changes(f).length >= 2);
    assert.equal(
      frames.some((x) => x.event === "hello"),
      false,
    );
    assert.deepEqual(
      changes(frames).map((x) => [x.id, x.data.events.length]),
      [
        ["3", 2],
        ["4", 1],
      ],
    );
    await h.commit(1); // rev 5, live
    frames = await s.until((f) => changes(f).length >= 3);
    assert.deepEqual(
      changes(frames).map((x) => x.id),
      ["3", "4", "5"],
    );
    s.close();
  });

  test("api:E3", async (t) => {
    const h = await openHarness(t);
    await h.commit(1);
    await h.commit(1);
    await h.commit(1);
    await h.state.writeTransaction((tx) => {
      tx.db.prepare("DELETE FROM events WHERE seq <= 2").run();
    });
    const s = await h.connect({
      authorization: `Bearer ${TOKEN}`,
      "last-event-id": "1",
    });
    const frames = await s.until((f) => f.some((x) => x.event === "reset"));
    const reset = frames.find((x) => x.event === "reset");
    assert.deepEqual(reset?.data, { rev: 3 });
    assert.equal(changes(frames).length, 0);
    s.close();
  });

  test("api:E4", async (t) => {
    const h = await openHarness(t);
    const s = await h.connect();
    await s.until((f) => f.length >= 2);
    h.timers.advance(19999);
    await h.commit(1);
    await s.until((f) => changes(f).length >= 1);
    // The change starts the quiet period again.
    h.timers.advance(19999);
    assert.equal(
      s.frames().some((/** @type {Frame} */ x) => x.comment === "ping"),
      false,
    );
    h.timers.advance(1);
    await s.until((f) => f.some((x) => x.comment === "ping"));
    s.close();
  });

  test("plan:SV-5-2 request checks", async (t) => {
    const h = await openHarness(t);
    /** @param {Record<string, string>} headers */
    const statusOf = async (headers) => {
      const s = await h.connect(headers);
      s.close();
      return s.status;
    };
    assert.equal(await statusOf({}), 401);
    assert.equal(await statusOf({ authorization: "Bearer nope" }), 401);
    assert.equal(
      await statusOf({
        authorization: `Bearer ${TOKEN}`,
        host: "evil.example:80",
      }),
      403,
    );
    assert.equal(
      await statusOf({
        authorization: `Bearer ${TOKEN}`,
        origin: "http://evil.example",
      }),
      403,
    );
    // The cookie works, and X-Plexus-Client is not needed.
    assert.equal(await statusOf({ cookie: `plexus_session=${COOKIE}` }), 200);
  });

  test("plan:SV-5-3 a closed connection stops its ping timer", async (t) => {
    const h = await openHarness(t);
    const s = await h.connect();
    await s.until((f) => f.length >= 2);
    assert.equal(h.timers.live(), 1);
    s.close();
    await s.ended;
    for (let i = 0; i < 100 && h.timers.live() > 0; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(h.timers.live(), 0);
  });
});

test("plan:SV-5-4 the server streams command changes and ends streams on shutdown", {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const h = await openServerHarness(t);
  const server = await h.start({
    handlers: {
      "job.log": (/** @type {any} */ args, /** @type {any} */ ctx) =>
        ctx.write({
          job: args.id,
          rows: () => ({
            result: {},
            events: [
              {
                type: "job.log",
                actor: ctx.actor,
                job: args.id,
                data: { text: args.text },
              },
            ],
          }),
        }),
    },
  });
  const s = await connect(server.port, {
    authorization: `Bearer ${USER_TOKEN}`,
  });
  assert.equal(s.status, 200);
  await s.until((/** @type {Frame[]} */ f) =>
    f.some((x) => x.event === "hello"),
  );
  const res = await fetch(`${server.url}/api/cmd/job.log`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${USER_TOKEN}`,
      "x-plexus-client": "cli",
      "content-type": "application/json",
    },
    body: JSON.stringify({ id: "node22", text: "hello there" }),
  });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  const frames = await s.until(
    (/** @type {Frame[]} */ f) => changes(f).length >= 1,
  );
  const [change] = changes(frames);
  assert.equal(change.data.rev, body.rev);
  assert.equal(change.id, String(body.rev));
  assert.equal(change.data.events[0].type, "job.log");
  assert.equal(await server.close(), 0);
  await s.ended;
});

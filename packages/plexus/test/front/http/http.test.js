// The HTTP front end (spec/api/http.md sections 1 to 3 and 7): routes, the
// envelope, statuses, the H1 to H4 request checks, `/health` and static
// files. The server runs on 127.0.0.1 port 0 over RG-1a's `invoke` and its
// test credential source.

import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  CommandError,
  createInvoke,
  createTestCredentialSource,
  exitCode,
  loadRegistry,
} from "../../../src/core/registry/index.js";
import { createHttpHandler } from "../../../src/front/http/index.js";
import {
  createClock,
  createIdGenerator,
  startTestServer,
} from "../../helpers/index.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATIC_DIR = path.join(HERE, "fixtures", "static");
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const REV = 813;
const LOADED = loadRegistry();
const FIVE_MB = 5000000;

const USER = "pxu_user";
const AGENT = "pxa_agent";
const REVIEWER = "pxr_reviewer";
const COOKIE = "cookie-user";

const HEALTH_INFO = Object.freeze({
  version: "1.0.0",
  api: 1,
  pid: 48211,
  started: "2027-03-03T08:59:58+00:00",
});

const JOBS = [
  { id: "a1", status: "active" },
  { id: "b1", status: "backlog" },
  { id: "a2", status: "active" },
  { id: "a3", status: "active" },
];

/**
 * @typedef {object} Harness
 * @property {number} port
 * @property {{ name: string, input: unknown, request: any }[]} calls
 * @property {Record<string, (input: any, ctx: any) => unknown>} handlers
 * @property {{ stopping: boolean, problems: string[] }} flags
 * @property {(opts?: Req) => Promise<Res>} request
 *
 * @typedef {object} Req
 * @property {string} [method]
 * @property {string} [path]
 * @property {Record<string, string>} [headers] Added to the defaults.
 * @property {string[]} [omit] Default headers to leave out.
 * @property {string | Buffer} [body]
 *
 * @typedef {object} Res
 * @property {number} status
 * @property {http.IncomingHttpHeaders} headers
 * @property {string} text
 * @property {any} json
 */

/**
 * Starts the front end on 127.0.0.1 port 0.
 * @param {import("node:test").TestContext} t
 * @param {object} [options]
 * @param {Record<string, (input: any, ctx: any) => unknown>} [options.handlers]
 * @param {(name: string, input: unknown, request: any) => Promise<any>} [options.invoke]
 * @returns {Promise<Harness>}
 */
async function open(t, options = {}) {
  const clock = createClock("2027-03-03T10:02:00.000Z");
  const idGen = createIdGenerator({ clock });
  const credentials = createTestCredentialSource({
    tokens: new Map([
      [USER, { credential: "user" }],
      [AGENT, { credential: "agent" }],
      [
        REVIEWER,
        {
          credential: "reviewer",
          session: "01JQ9D00000000000000000001",
          role: "reviewer",
        },
      ],
    ]),
    cookies: new Map([[COOKIE, { credential: "user" }]]),
    sessions: new Map([
      ["01JQ9D00000000000000000001", { state: "live", source: null }],
    ]),
  });
  /** @type {Record<string, (input: any, ctx: any) => unknown>} */
  const handlers = {
    "job.list": (input) => {
      const want = input.status ?? null;
      const items = JOBS.filter((j) => !want || want.includes(j.status));
      return { items: items.slice(0, input.limit ?? 50), next_cursor: null };
    },
    "job.log": (input) => ({ id: input.id, text: input.text }),
    "job.move": () => ({}),
    ...options.handlers,
  };
  const realInvoke = createInvoke({
    registry: LOADED,
    credentials,
    handlers,
    state: { storeRev: () => REV },
    ids: () => idGen.next(),
    log: () => {},
  });
  /** @type {Harness["calls"]} */
  const calls = [];
  const inner = options.invoke ?? realInvoke;
  /** @type {(name: string, input: unknown, request: any) => Promise<any>} */
  const invoke = async (name, input, request) => {
    calls.push({ name, input, request });
    return inner(name, input, request);
  };
  const flags = { stopping: false, problems: /** @type {string[]} */ ([]) };
  const handler = createHttpHandler({
    invoke,
    registry: LOADED,
    credentials,
    ids: () => idGen.next(),
    rev: () => REV,
    staticDir: STATIC_DIR,
    health: HEALTH_INFO,
    healthDetails: async () => ({
      migrations: { format_version: 1, pending: [] },
      plugins: [],
      schedules: [],
      deliveries: { failed: 0, unacked: 0, overdue: 0 },
      backup: { last: null, warn: false },
      storage: { total: 1, warn: false },
      problems: [...flags.problems],
    }),
    stopping: () => flags.stopping,
    log: () => {},
  });
  const srv = await startTestServer(handler, t);
  const port = srv.port;

  /** @param {Req} [opts] @returns {Promise<Res>} */
  function request(opts = {}) {
    const method = opts.method ?? "GET";
    /** @type {Record<string, string>} */
    const defaults = { host: `127.0.0.1:${port}` };
    for (const k of opts.omit ?? []) delete defaults[k];
    const headers = { ...defaults, ...(opts.headers ?? {}) };
    const body =
      opts.body === undefined
        ? undefined
        : Buffer.isBuffer(opts.body)
          ? opts.body
          : Buffer.from(opts.body, "utf8");
    if (body) headers["content-length"] = String(body.length);
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          method,
          path: opts.path ?? "/",
          headers,
          agent: false,
          setHost: false,
        },
        (res) => {
          /** @type {Buffer[]} */
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            let json;
            try {
              json = JSON.parse(text);
            } catch {
              json = undefined;
            }
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              text,
              json,
            });
          });
          res.on("error", reject);
        },
      );
      req.setTimeout(30000, () => req.destroy(new Error("request timed out")));
      req.on("error", reject);
      if (body) req.end(body);
      else req.end();
    });
  }

  return { port, calls, handlers, flags, request };
}

/** Headers of a user-cookie request from the dashboard page. */
function cookieHeaders(/** @type {number} */ port) {
  return {
    cookie: `plexus_session=${COOKIE}`,
    origin: `http://127.0.0.1:${port}`,
    "x-plexus-client": "dashboard",
  };
}

/** Headers of a bearer request. */
function bearer(/** @type {string} */ token, client = "tray") {
  return { authorization: `Bearer ${token}`, "x-plexus-client": client };
}

const JSON_TYPE = { "content-type": "application/json" };

describe("HTTP front end", { timeout: 120000 }, () => {
  test("api:H1", async (t) => {
    const h = await open(t);
    const res = await h.request({
      path: "/api/q/job.list",
      headers: { ...bearer(USER), host: "evil.example:7420" },
    });
    assert.equal(res.status, 403);
    assert.equal(res.json.ok, false);
    assert.equal(res.json.error.code, "forbidden");
    assert.equal(res.json.error.message, "bad Host");
    assert.equal(h.calls.length, 0);

    // H1 applies to every route, not only `/api`.
    for (const p of ["/", "/health", "/assets/app.js"]) {
      const r = await h.request({ path: p, headers: { host: "evil.example" } });
      assert.equal(r.status, 403, p);
    }
    // The right name on another port is foreign too.
    const other = await h.request({
      path: "/api/q/job.list",
      headers: { ...bearer(USER), host: `127.0.0.1:${h.port + 1}` },
    });
    assert.equal(other.status, 403);
  });

  test("api:H2", async (t) => {
    const h = await open(t);
    const res = await h.request({
      method: "POST",
      path: "/api/cmd/job.log",
      headers: {
        ...cookieHeaders(h.port),
        origin: "http://evil.example",
        ...JSON_TYPE,
      },
      body: JSON.stringify({ id: "a1", text: "hello" }),
    });
    assert.equal(res.status, 403);
    assert.equal(res.json.error.code, "forbidden");
    assert.equal(res.json.error.message, "bad Origin");
    assert.equal(h.calls.length, 0);

    // A foreign Origin on a bearer GET is refused as well.
    const get = await h.request({
      path: "/api/q/job.list",
      headers: { ...bearer(USER), origin: `http://localhost:${h.port + 1}` },
    });
    assert.equal(get.status, 403);
    assert.equal(get.json.error.message, "bad Origin");
  });

  test("api:H3", async (t) => {
    const h = await open(t);
    const headers = /** @type {Record<string, string>} */ ({
      ...cookieHeaders(h.port),
      ...JSON_TYPE,
    });
    delete headers["x-plexus-client"];
    const res = await h.request({
      method: "POST",
      path: "/api/cmd/job.log",
      headers,
      body: JSON.stringify({ id: "a1", text: "hello" }),
    });
    assert.equal(res.status, 403);
    assert.equal(res.json.error.code, "forbidden");
    assert.equal(res.json.error.message, "missing client header");
    assert.equal(h.calls.length, 0);
  });

  test("api:H4", async (t) => {
    const h = await open(t);
    const headers = /** @type {Record<string, string>} */ ({
      ...cookieHeaders(h.port),
      ...JSON_TYPE,
    });
    delete headers.origin;
    const res = await h.request({
      method: "POST",
      path: "/api/cmd/job.log",
      headers,
      body: JSON.stringify({ id: "a1", text: "hello" }),
    });
    assert.equal(res.status, 403);
    assert.equal(res.json.error.code, "forbidden");
    assert.equal(h.calls.length, 0);

    // A cookie GET needs no Origin; a bearer POST needs none either.
    const get = await h.request({
      path: "/api/q/job.list",
      headers: {
        cookie: `plexus_session=${COOKIE}`,
        "x-plexus-client": "dashboard",
      },
    });
    assert.equal(get.status, 200);
    const post = await h.request({
      method: "POST",
      path: "/api/cmd/job.log",
      headers: { ...bearer(USER), ...JSON_TYPE },
      body: JSON.stringify({ id: "a1", text: "hello" }),
    });
    assert.equal(post.status, 200);
  });

  test("api:H5", async (t) => {
    const h = await open(t);
    const responses = [
      await h.request({ path: "/api/q/job.list", headers: bearer(USER) }),
      await h.request({
        path: "/api/q/job.list",
        headers: bearer("pxu_nothing"),
      }),
      await h.request({
        path: "/api/q/job.list",
        headers: { host: "evil.example" },
      }),
      await h.request({ path: "/api/q/nope.nope", headers: bearer(USER) }),
      await h.request({ path: "/api/other" }),
      await h.request({ path: "/health" }),
      await h.request({ path: "/" }),
      await h.request({ path: "/assets/app.js" }),
      await h.request({ path: "/no/such/page" }),
    ];
    for (const r of responses) {
      assert.equal(r.headers["access-control-allow-origin"], undefined);
      for (const name of Object.keys(r.headers)) {
        assert.ok(!name.startsWith("access-control-"), name);
      }
      assert.equal(r.headers["cache-control"], "no-store");
      assert.match(String(r.headers["x-plexus-request-id"]), ULID);
    }
    // Each request gets its own id.
    const ids = new Set(responses.map((r) => r.headers["x-plexus-request-id"]));
    assert.equal(ids.size, responses.length);
  });

  test("api:H6", async (t) => {
    const h = await open(t);
    const res = await h.request({
      path: "/api/q/job.list?status=%5B%22active%22%5D&limit=2",
      headers: bearer(AGENT, "cli"),
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.ok(res.json.result.items.length <= 2);
    assert.ok(res.json.result.items.length > 0);
    for (const item of res.json.result.items)
      assert.equal(item.status, "active");
    assert.deepEqual(h.calls[0].input, { status: ["active"], limit: 2 });
    assert.equal(h.calls[0].request.transport, "http");
    assert.equal(h.calls[0].request.client, "cli");
  });

  test("api:H7", async (t) => {
    const h = await open(t);
    const res = await h.request({
      method: "POST",
      path: "/api/q/job.move",
      headers: { ...bearer(USER), ...JSON_TYPE },
      body: JSON.stringify({ id: "a1", status: "done" }),
    });
    assert.equal(res.status, 404);
    assert.equal(res.json.ok, false);
    assert.equal(res.json.error.code, "not_found");
    assert.equal(res.json.error.command, "job.move");
    const get = await h.request({
      path: "/api/q/job.move?id=a1",
      headers: bearer(USER),
    });
    assert.equal(get.status, 404);
    assert.equal(get.json.error.code, "not_found");
  });

  test("api:H8", async (t) => {
    const h = await open(t);
    const over = Buffer.alloc(FIVE_MB + 1, 0x20);
    const res = await h.request({
      method: "POST",
      path: "/api/cmd/job.log",
      headers: { ...bearer(USER), ...JSON_TYPE },
      body: over,
    });
    assert.equal(res.status, 413);
    assert.equal(res.json.error.code, "usage");
    assert.equal(h.calls.length, 0);

    // Exactly 5 MB is accepted and reaches `invoke`.
    const prefix = '{"id":"a1","text":"';
    const suffix = '"}';
    const text = "a".repeat(FIVE_MB - prefix.length - suffix.length);
    const at = await h.request({
      method: "POST",
      path: "/api/cmd/job.log",
      headers: { ...bearer(USER), ...JSON_TYPE },
      body: `${prefix}${text}${suffix}`,
    });
    assert.equal(at.status, 400);
    assert.equal(at.json.error.code, "usage");
    assert.equal(h.calls.length, 1);
  });

  test("api:H9", async (t) => {
    /** README 1.3: code, HTTP status, CLI exit. */
    const TABLE = {
      usage: [400, 2],
      not_found: [404, 3],
      conflict: [409, 4],
      invalid: [422, 5],
      forbidden: [403, 6],
      unsupported: [501, 7],
      unavailable: [503, 8],
      internal: [500, 1],
    };
    const COMMON = new Set(["unavailable", "internal"]);
    /** @type {Record<string, any>} */
    const chosen = {};
    for (const code of Object.keys(TABLE)) {
      const entry = LOADED.list().find(
        (c) =>
          c.transport.includes("http") &&
          LOADED.callers(c).includes("user") &&
          c.example &&
          LOADED.validateArgs(c, c.example.input).length === 0 &&
          !Object.values(chosen).includes(c) &&
          (COMMON.has(code) || c.errors.some((e) => e.code === code)),
      );
      assert.ok(entry, `a command that returns ${code}`);
      chosen[code] = entry;
    }
    /** @type {Record<string, (input: any, ctx: any) => unknown>} */
    const handlers = {};
    for (const [code, entry] of Object.entries(chosen)) {
      handlers[entry.name] = () => {
        if (code === "internal") throw new Error("a bug");
        throw new CommandError(/** @type {any} */ (code), `fails with ${code}`);
      };
    }
    const h = await open(t, { handlers });
    for (const [code, [status, exit]] of Object.entries(TABLE)) {
      const entry = chosen[code];
      const res = await h.request({
        method: "POST",
        path: `/api/cmd/${entry.name}`,
        headers: { ...bearer(USER), ...JSON_TYPE },
        body: JSON.stringify(entry.example.input),
      });
      assert.equal(res.status, status, `${code} via ${entry.name}`);
      assert.equal(res.json.error.code, code);
      assert.equal(exitCode(/** @type {any} */ (code)), exit);
      assert.equal(res.json.error.command, entry.name);
      assert.equal(
        res.json.error.request_id,
        res.headers["x-plexus-request-id"],
      );
    }

    // Steps 1 to 5 produce their codes too.
    const unknown = await h.request({
      path: "/api/q/nope.nope",
      headers: bearer(USER),
    });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.json.error.code, "not_found");
    const noCred = await h.request({
      path: "/api/q/job.list",
      headers: { "x-plexus-client": "cli" },
    });
    assert.equal(noCred.status, 401);
    assert.equal(noCred.json.error.code, "forbidden");
    const badCred = await h.request({
      path: "/api/q/job.list",
      headers: bearer("pxa_nothing"),
    });
    assert.equal(badCred.status, 401);
    const notAllowed = await h.request({
      method: "POST",
      path: "/api/cmd/job.log",
      headers: { ...bearer(REVIEWER), ...JSON_TYPE },
      body: JSON.stringify({ id: "a1", text: "x" }),
    });
    assert.equal(notAllowed.status, 403);
    assert.equal(notAllowed.json.error.code, "forbidden");
    const usage = await h.request({
      method: "POST",
      path: "/api/cmd/job.log",
      headers: { ...bearer(USER), ...JSON_TYPE },
      body: "{}",
    });
    assert.equal(usage.status, 400);
    assert.equal(usage.json.error.code, "usage");
  });

  test("plan:RG-4-1", async (t) => {
    // Host and Origin may name 127.0.0.1 or localhost on the server's port;
    // a missing Host is refused.
    const h = await open(t);
    for (const name of ["127.0.0.1", "localhost"]) {
      const res = await h.request({
        method: "POST",
        path: "/api/cmd/job.log",
        headers: {
          ...cookieHeaders(h.port),
          host: `${name}:${h.port}`,
          origin: `http://${name}:${h.port}`,
          ...JSON_TYPE,
        },
        body: JSON.stringify({ id: "a1", text: "hi" }),
      });
      assert.equal(res.status, 200, name);
    }
    for (const host of [
      `127.0.0.1`,
      `localhost.evil:${h.port}`,
      `[::1]:${h.port}`,
    ]) {
      const res = await h.request({ path: "/health", headers: { host } });
      assert.equal(res.status, 403, host);
    }
    // Node itself answers 400 to an HTTP/1.1 request without Host.
    const noHost = await h.request({ path: "/health", omit: ["host"] });
    assert.ok(
      noHost.status === 400 || noHost.status === 403,
      String(noHost.status),
    );
    for (const origin of [
      `https://127.0.0.1:${h.port}`,
      `http://127.0.0.1:${h.port}/`,
      "null",
    ]) {
      const res = await h.request({
        path: "/api/q/job.list",
        headers: { ...bearer(USER), origin },
      });
      assert.equal(res.status, 403, origin);
    }
  });

  test("plan:RG-4-2", async (t) => {
    // H5: the bearer token is used when both credentials are present.
    const h = await open(t);
    const res = await h.request({
      path: "/api/q/job.list",
      headers: {
        ...bearer("pxu_nothing", "dashboard"),
        cookie: `plexus_session=${COOKIE}`,
      },
    });
    assert.equal(res.status, 401);
    assert.equal(h.calls[0].request.token, "pxu_nothing");
    assert.equal(h.calls[0].request.cookie, undefined);

    const cookieOnly = await h.request({
      path: "/api/q/job.list",
      headers: {
        cookie: `other=1; plexus_session=${COOKIE}; x=2`,
        "x-plexus-client": "dashboard",
      },
    });
    assert.equal(cookieOnly.status, 200);
    assert.equal(h.calls[1].request.cookie, COOKIE);
    assert.equal(h.calls[1].request.token, undefined);
  });

  test("plan:RG-4-3", async (t) => {
    // Query-string args: string args stay strings, others parse as JSON, a
    // repeated parameter is `usage`.
    const h = await open(t);
    const res = await h.request({
      path: "/api/q/job.list?type=123&archived=true&label=project%3Abuild",
      headers: bearer(USER),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(h.calls[0].input, {
      type: "123",
      archived: true,
      label: "project:build",
    });
    const repeated = await h.request({
      path: "/api/q/job.list?limit=1&limit=2",
      headers: bearer(USER),
    });
    assert.equal(repeated.status, 400);
    assert.equal(repeated.json.error.code, "usage");
    assert.equal(h.calls.length, 1);
    const badJson = await h.request({
      path: "/api/q/job.list?limit=x",
      headers: bearer(USER),
    });
    assert.equal(badJson.status, 400);
    assert.equal(badJson.json.error.code, "usage");
  });

  test("plan:RG-4-4", async (t) => {
    // Bodies: JSON only, empty means {}, malformed JSON is `usage`, a read
    // may be POSTed to /api/q and /api/cmd.
    const h = await open(t);
    const wrongType = await h.request({
      method: "POST",
      path: "/api/cmd/job.log",
      headers: { ...bearer(USER), "content-type": "text/plain" },
      body: "id=a1",
    });
    assert.equal(wrongType.status, 415);
    assert.equal(wrongType.json.error.code, "usage");
    const empty = await h.request({
      method: "POST",
      path: "/api/q/job.list",
      headers: bearer(USER),
    });
    assert.equal(empty.status, 200);
    assert.deepEqual(h.calls[0].input, {});
    const charset = await h.request({
      method: "POST",
      path: "/api/cmd/job.list",
      headers: {
        ...bearer(USER),
        "content-type": "application/json; charset=utf-8",
      },
      body: JSON.stringify({ limit: 1 }),
    });
    assert.equal(charset.status, 200);
    assert.deepEqual(h.calls[1].input, { limit: 1 });
    const malformed = await h.request({
      method: "POST",
      path: "/api/cmd/job.log",
      headers: { ...bearer(USER), ...JSON_TYPE },
      body: "{not json",
    });
    assert.equal(malformed.status, 400);
    assert.equal(malformed.json.error.code, "usage");
    const getCmd = await h.request({
      path: "/api/cmd/job.list",
      headers: bearer(USER),
    });
    assert.equal(getCmd.status, 404);
    assert.equal(getCmd.json.error.code, "not_found");
  });

  test("plan:RG-4-5", async (t) => {
    // A plugin timeout's 503 carries Retry-After: 30.
    const h = await open(t, {
      handlers: {
        "job.list": () => {
          throw new CommandError("unavailable", "The plugin timed out.", {
            plugin_code: "timeout",
            reason: "no answer in 30 s",
          });
        },
      },
    });
    const res = await h.request({
      path: "/api/q/job.list",
      headers: bearer(USER),
    });
    assert.equal(res.status, 503);
    assert.equal(res.json.error.code, "unavailable");
    assert.equal(res.headers["retry-after"], "30");
  });

  test("plan:FU-4-4", async (t) => {
    // SCR-057: a rate_limited plugin result sets no Retry-After; a plugin
    // timeout keeps Retry-After: 30.
    const h = await open(t, {
      handlers: {
        "job.list": () => {
          throw new CommandError("unavailable", "The plugin is rate limited.", {
            plugin_code: "rate_limited",
            reason: "slow down",
          });
        },
        "job.show": () => {
          throw new CommandError("unavailable", "The plugin timed out.", {
            plugin_code: "timeout",
            reason: "no answer in 30 s",
          });
        },
      },
    });
    const limited = await h.request({
      path: "/api/q/job.list",
      headers: bearer(USER),
    });
    assert.equal(limited.status, 503);
    assert.equal(limited.json.error.details.plugin_code, "rate_limited");
    assert.equal(limited.headers["retry-after"], undefined);
    const timedOut = await h.request({
      path: "/api/q/job.show?id=node22",
      headers: bearer(USER),
    });
    assert.equal(timedOut.status, 503);
    assert.equal(timedOut.headers["retry-after"], "30");
  });

  test("plan:RG-4-6", async (t) => {
    // /health: short form without a credential, long form with one, no
    // client header needed, `degraded` with problems, 503 while stopping.
    const h = await open(t);
    const short = await h.request({ path: "/health" });
    assert.equal(short.status, 200);
    assert.equal(
      short.headers["content-type"],
      "application/json; charset=utf-8",
    );
    assert.deepEqual(short.json, {
      ok: true,
      status: "ok",
      ...HEALTH_INFO,
      rev: REV,
    });
    const wrong = await h.request({
      path: "/health",
      headers: { authorization: "Bearer pxu_nothing" },
    });
    assert.deepEqual(
      Object.keys(wrong.json).sort(),
      Object.keys(short.json).sort(),
    );

    h.flags.problems = ["No backup yet"];
    for (const headers of [
      { authorization: `Bearer ${AGENT}` },
      { cookie: `plexus_session=${COOKIE}` },
    ]) {
      const long = await h.request({ path: "/health", headers });
      assert.equal(long.status, 200);
      assert.equal(long.json.status, "degraded");
      assert.deepEqual(Object.keys(long.json).sort(), [
        "api",
        "backup",
        "deliveries",
        "migrations",
        "ok",
        "pid",
        "plugins",
        "problems",
        "rev",
        "schedules",
        "started",
        "status",
        "storage",
        "version",
      ]);
      assert.deepEqual(long.json.problems, ["No backup yet"]);
    }
    h.flags.problems = [];
    const ok = await h.request({
      path: "/health",
      headers: { authorization: `Bearer ${USER}` },
    });
    assert.equal(ok.json.status, "ok");

    h.flags.stopping = true;
    const stopping = await h.request({ path: "/health" });
    assert.equal(stopping.status, 503);
    assert.deepEqual(stopping.json, { ok: false, status: "stopping" });
    assert.equal(h.calls.length, 0);
  });

  test("plan:RG-4-7", async (t) => {
    // Static files for `/` and `/assets/`; nothing outside the folder;
    // unknown paths are a plain page, or the envelope under /api.
    const h = await open(t);
    const page = await h.request({ path: "/" });
    assert.equal(page.status, 200);
    assert.match(String(page.headers["content-type"]), /^text\/html/);
    assert.match(page.text, /fixture page/);
    const js = await h.request({ path: "/assets/app.js" });
    assert.equal(js.status, 200);
    assert.match(String(js.headers["content-type"]), /^text\/javascript/);
    assert.equal(js.text, "export const fixture = 1;\n");
    for (const p of [
      "/assets/../../secret.txt",
      "/assets/%2e%2e/%2e%2e/secret.txt",
      "/assets/..%2f..%2fsecret.txt",
      "/assets/..%5c..%5csecret.txt",
      "/assets/missing.js",
      "/assets/",
      "/index.html/x",
    ]) {
      const r = await h.request({ path: p });
      assert.equal(r.status, 404, p);
      assert.ok(!r.text.includes("secret"), p);
    }
    const plain = await h.request({ path: "/no/such/page" });
    assert.equal(plain.status, 404);
    assert.match(String(plain.headers["content-type"]), /^text\/html/);
    const api = await h.request({ path: "/api/nothing/here" });
    assert.equal(api.status, 404);
    assert.equal(api.json.ok, false);
    assert.equal(api.json.error.code, "not_found");
    assert.match(api.json.error.request_id, ULID);
  });

  test("plan:RG-4-8", async (t) => {
    // The success envelope and headers; the request id reaches `invoke`.
    const h = await open(t);
    const res = await h.request({
      path: "/api/q/job.list?limit=1",
      headers: bearer(USER),
    });
    assert.equal(res.status, 200);
    assert.equal(
      res.headers["content-type"],
      "application/json; charset=utf-8",
    );
    assert.equal(res.headers["x-plexus-rev"], String(REV));
    assert.deepEqual(res.json, {
      ok: true,
      result: { items: [JOBS[0]], next_cursor: null },
      rev: REV,
    });
    assert.equal(
      h.calls[0].request.request_id,
      res.headers["x-plexus-request-id"],
    );

    const fail = await h.request({
      path: "/api/q/job.list?limit=0",
      headers: bearer(USER),
    });
    assert.equal(fail.status, 400);
    assert.equal(fail.headers["x-plexus-rev"], String(REV));
    assert.equal(
      fail.headers["content-type"],
      "application/json; charset=utf-8",
    );
    assert.deepEqual(Object.keys(fail.json).sort(), ["error", "ok"]);
    assert.deepEqual(Object.keys(fail.json.error).sort(), [
      "code",
      "command",
      "details",
      "message",
      "request_id",
    ]);
    assert.equal(
      fail.json.error.request_id,
      fail.headers["x-plexus-request-id"],
    );
  });

  test("plan:RG-4-9", async (t) => {
    // X-Plexus-Client takes only the five values.
    const h = await open(t);
    for (const client of ["dashboard", "tray", "cli", "mcp", "other"]) {
      const res = await h.request({
        path: "/api/q/job.list",
        headers: bearer(USER, client),
      });
      assert.equal(res.status, 200, client);
      assert.equal(h.calls.at(-1)?.request.client, client);
    }
    for (const client of ["", "Dashboard", "browser"]) {
      const res = await h.request({
        path: "/api/q/job.list",
        headers: bearer(USER, client),
      });
      assert.equal(res.status, 403, client);
      assert.equal(res.json.error.message, "missing client header");
    }
  });

  test("plan:RG-4-10", async (t) => {
    // A throw from `invoke` is a 500 `internal` envelope, not a dropped
    // connection.
    const h = await open(t, {
      invoke: async () => {
        throw new Error("boom");
      },
    });
    const res = await h.request({
      path: "/api/q/job.list",
      headers: bearer(USER),
    });
    assert.equal(res.status, 500);
    assert.equal(res.json.error.code, "internal");
    assert.ok(!res.text.includes("boom"));
  });
});

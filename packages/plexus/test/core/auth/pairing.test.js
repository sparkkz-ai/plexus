// Browser pairing (SV-4): `auth.pairingLink`, `GET /pair`, the
// `plexus_session` cookie and the sliding expiry of `browser_sessions`.
// `api:P1` follows SCR-070: a valid code answers 200 with a page that sets
// the cookie and navigates to `/`, not 303.

import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { createAuth, readAgentToken } from "../../../src/core/auth/index.js";
import { sha256Hex } from "../../../src/core/auth/tokens.js";
import { createInvoke } from "../../../src/core/registry/index.js";
import { USER_TOKEN } from "../../../src/core/secrets/index.js";
import { createHandlers } from "../../../src/core/server/handlers.js";
import { createHttpHandler } from "../../../src/front/http/index.js";
import { createIdGenerator, startTestServer } from "../../helpers/index.js";
import { fakePackages, fakeSupervisor, LOADED } from "../registry/harness.js";
import { openServerHarness } from "../server/harness.js";
import { openWriteHarness } from "../store/write/harness.js";
import { countingBytes, memorySecrets, OPTS } from "./harness.js";

const USER = `pxu_${"U".repeat(43)}`;
const DAY = 86400000;
const COOKIE_SET =
  /^plexus_session=([A-Za-z0-9_-]{43}); HttpOnly; SameSite=Strict; Path=\/; Max-Age=2592000$/;
const EXPIRED_TEXT =
  "This sign-in link has expired or was already used. Open a new one from the tray menu or with";

/**
 * A raw request; no redirects followed, every header as sent.
 * @param {number} port
 * @param {string} path
 * @param {{ method?: string, headers?: Record<string, string>, body?: string }} [opts]
 * @returns {Promise<{ status: number, headers: http.IncomingHttpHeaders, text: string, json: any }>}
 */
function request(port, path, opts = {}) {
  /** @type {Record<string, string>} */
  const headers = { host: `127.0.0.1:${port}`, ...opts.headers };
  if (opts.body !== undefined) {
    headers["content-type"] = "application/json";
    headers["content-length"] = String(Buffer.byteLength(opts.body));
  }
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: opts.method ?? "GET",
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
    req.end(opts.body);
  });
}

/**
 * Opens a state database, then serves it like the server: the real
 * credential source, handlers, `invoke` and HTTP front end on port 0.
 * `restart()` starts a new server over the same database.
 * @param {import("node:test").TestContext} t
 */
async function openPairing(t) {
  const w = await openWriteHarness(t);
  const secrets = memorySecrets();
  secrets.items.set(USER_TOKEN, USER);
  const idGen = createIdGenerator({ clock: w.clock, seed: 9100000 });
  const bytes = countingBytes();
  /** @type {{ message: string, error: unknown }[]} */
  const logged = [];
  const log = (/** @type {string} */ message, /** @type {unknown} */ error) =>
    logged.push({ message, error });

  async function serve() {
    /** @type {{ port: number }} */
    const at = { port: 0 };
    const auth = createAuth({
      dataDir: w.dataDir,
      state: w.state,
      secrets,
      clock: w.clock,
      randomBytes: bytes,
      port: () => at.port,
    });
    await auth.ensureAgentToken();
    const handlers = createHandlers({
      registry: LOADED,
      supervisor: fakeSupervisor({}),
      packages: fakePackages(),
      auth: auth.commands,
    });
    const invoke = createInvoke({
      registry: LOADED,
      credentials: auth.credentials,
      handlers,
      state: w.state,
      writePath: w.wp,
      ids: () => idGen.next(),
      log,
    });
    const handler = createHttpHandler({
      invoke,
      registry: LOADED,
      credentials: auth.credentials,
      ids: () => idGen.next(),
      rev: () => 0,
      health: { version: "1.0.0", api: 1, pid: 1, started: "x" },
      pairing: auth.pairing,
      log,
    });
    const srv = await startTestServer(handler, t);
    at.port = srv.port;
    return srv;
  }

  let srv = await serve();
  const h = {
    w,
    logged,
    get port() {
      return srv.port;
    },
    async restart() {
      await srv.close();
      srv = await serve();
    },
    /** A pairing link from `auth.pairingLink` called with the user token. */
    async link() {
      const res = await request(srv.port, "/api/cmd/auth.pairingLink", {
        method: "POST",
        headers: { authorization: `Bearer ${USER}`, "x-plexus-client": "tray" },
        body: "{}",
      });
      assert.equal(res.status, 200, res.text);
      return /** @type {{ url: string, expires_at: string }} */ (
        res.json.result
      );
    },
    /** @param {string} url */
    open(url) {
      const u = new URL(url);
      return request(srv.port, `${u.pathname}${u.search}`);
    },
    /** Opens a fresh link and returns the cookie value it sets. */
    async pair() {
      const res = await h.open((await h.link()).url);
      assert.equal(res.status, 200, res.text);
      const m = COOKIE_SET.exec(String(res.headers["set-cookie"]?.[0]));
      assert.ok(m, String(res.headers["set-cookie"]));
      return m[1];
    },
    /** `auth.whoami` signed in by cookie. @param {string} cookie */
    whoami(cookie) {
      return request(srv.port, "/api/q/auth.whoami", {
        headers: {
          cookie: `plexus_session=${cookie}`,
          "x-plexus-client": "dashboard",
        },
      });
    },
    /** Waits for writes queued so far (the sliding update). */
    flush: () => w.state.writeTransaction(() => {}),
  };
  return h;
}

/** @param {{ status: number, json: any }} res */
function signedIn(res) {
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.result.credential, "user");
}

/** @param {{ status: number, json: any }} res */
function refused401(res) {
  assert.equal(res.status, 401, JSON.stringify(res.json));
  assert.equal(res.json.error.code, "forbidden");
}

/** @param {{ status: number, headers: http.IncomingHttpHeaders, text: string }} res */
function expiredPage(res) {
  assert.equal(res.status, 403);
  assert.equal(res.headers["set-cookie"], undefined);
  assert.match(String(res.headers["content-type"]), /^text\/html/);
  assert.equal(res.headers["cache-control"], "no-store");
  assert.ok(res.text.includes(EXPIRED_TEXT), res.text);
  assert.ok(res.text.includes("plexus open"), res.text);
}

test(
  "api:P1 a pairing link answers 200 with the session cookie and a page that goes to /",
  OPTS,
  async (t) => {
    const h = await openPairing(t);
    const link = await h.link();
    const res = await h.open(link.url);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.headers.location, undefined);
    assert.equal(res.headers["cache-control"], "no-store");
    assert.match(String(res.headers["content-type"]), /^text\/html/);
    const cookies = res.headers["set-cookie"] ?? [];
    assert.equal(cookies.length, 1);
    const m = COOKIE_SET.exec(cookies[0]);
    assert.ok(m, cookies[0]);
    assert.match(res.text, /location\.replace\(["']\/["']\)/);
    assert.match(res.text, /<meta http-equiv="refresh" content="0;url=\/">/);
    signedIn(await h.whoami(m[1]));
    // The row holds the cookie's SHA-256, never the cookie.
    const rows = h.w.all("SELECT * FROM browser_sessions");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id_sha256, sha256Hex(m[1]));
    assert.ok(!JSON.stringify(rows).includes(m[1]));
  },
);

test(
  "api:P2 a used pairing link answers 403 with no cookie",
  OPTS,
  async (t) => {
    const h = await openPairing(t);
    const link = await h.link();
    assert.equal((await h.open(link.url)).status, 200);
    expiredPage(await h.open(link.url));
    assert.equal(h.w.all("SELECT * FROM browser_sessions").length, 1);
  },
);

test(
  "api:P3 a pairing link opened 61 s after issue answers 403",
  OPTS,
  async (t) => {
    const h = await openPairing(t);
    const late = await h.link();
    const inTime = await h.link();
    h.w.clock.advance(59000);
    assert.equal((await h.open(inTime.url)).status, 200);
    h.w.clock.advance(2000);
    expiredPage(await h.open(late.url));
    assert.equal(h.w.all("SELECT * FROM browser_sessions").length, 1);
  },
);

test(
  "api:P4 after auth.signOut a request with the old cookie answers 401",
  OPTS,
  async (t) => {
    const h = await openPairing(t);
    const cookie = await h.pair();
    const other = await h.pair();
    signedIn(await h.whoami(cookie));
    const out = await request(h.port, "/api/cmd/auth.signOut", {
      method: "POST",
      headers: {
        cookie: `plexus_session=${cookie}`,
        origin: `http://127.0.0.1:${h.port}`,
        "x-plexus-client": "dashboard",
      },
      body: "{}",
    });
    assert.equal(out.status, 200, out.text);
    assert.deepEqual(out.headers["set-cookie"], [
      "plexus_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0",
    ]);
    refused401(await h.whoami(cookie));
    signedIn(await h.whoami(other));
    // SCR-070: a cookie the server does not know is no credential.
    refused401(await h.whoami("A".repeat(43)));
  },
);

test(
  "behaviour:AUTH-08 a pairing link issued before a server restart answers 403",
  OPTS,
  async (t) => {
    const h = await openPairing(t);
    const link = await h.link();
    await h.restart();
    const u = new URL(link.url);
    expiredPage(await request(h.port, `${u.pathname}${u.search}`));
    assert.equal(h.w.all("SELECT * FROM browser_sessions").length, 0);
  },
);

test(
  "behaviour:AUTH-09 a signed-in browser is still user after a server restart",
  OPTS,
  async (t) => {
    const h = await openPairing(t);
    const cookie = await h.pair();
    await h.restart();
    signedIn(await h.whoami(cookie));
  },
);

test(
  "behaviour:AUTH-11 a browser cookie last used 31 days ago is refused",
  OPTS,
  async (t) => {
    const h = await openPairing(t);
    const cookie = await h.pair();
    h.w.clock.advance(31 * DAY);
    refused401(await h.whoami(cookie));
  },
);

test(
  "plan:SV-4-1 each request with the cookie moves its expiry to 30 days from then",
  OPTS,
  async (t) => {
    const h = await openPairing(t);
    const cookie = await h.pair();
    const paired = h.w.clock.nowMs();
    h.w.clock.advance(20 * DAY);
    signedIn(await h.whoami(cookie));
    await h.flush();
    const row = h.w.all("SELECT * FROM browser_sessions")[0];
    assert.equal(row.last_seen_at, paired + 20 * DAY);
    assert.equal(row.expires_at, paired + 50 * DAY);
    h.w.clock.advance(25 * DAY);
    signedIn(await h.whoami(cookie));
    await h.flush();
    h.w.clock.advance(30 * DAY + 1000);
    refused401(await h.whoami(cookie));
  },
);

test(
  "plan:SV-4-2 auth.pairingLink returns a one-time 127.0.0.1 link valid 60 s; codes and cookies are never logged or recorded",
  OPTS,
  async (t) => {
    const h = await openPairing(t);
    const a = await h.link();
    const b = await h.link();
    const m =
      /^http:\/\/127\.0\.0\.1:(\d+)\/pair\?code=([A-Za-z0-9_-]{43})$/.exec(
        a.url,
      );
    assert.ok(m, a.url);
    assert.equal(Number(m[1]), h.port);
    assert.notEqual(a.url, b.url);
    assert.equal(
      a.expires_at,
      `${new Date(h.w.clock.nowMs() + 60000).toISOString().slice(0, 19)}+00:00`,
    );
    // A user command: the agent file token may not ask for one.
    const agent = await request(h.port, "/api/cmd/auth.pairingLink", {
      method: "POST",
      headers: {
        authorization: `Bearer ${await readAgentToken(h.w.dataDir)}`,
        "x-plexus-client": "cli",
      },
      body: "{}",
    });
    assert.equal(agent.status, 403, agent.text);
    assert.equal(agent.json.error.code, "forbidden");

    const cookie = await h.pair();
    // `localhost` passes H1 as well.
    const viaLocalhost = new URL(b.url);
    const local = await request(
      h.port,
      `${viaLocalhost.pathname}${viaLocalhost.search}`,
      {
        headers: { host: `localhost:${h.port}` },
      },
    );
    assert.equal(local.status, 200);
    const secrets = [
      m[2],
      new URL(b.url).searchParams.get("code") ?? "",
      cookie,
    ];
    const text = JSON.stringify([
      h.w.all("SELECT * FROM events"),
      h.w.all("SELECT * FROM browser_sessions"),
      h.logged.map((l) => [l.message, String(l.error)]),
    ]);
    for (const s of secrets) assert.ok(!text.includes(s), "a secret leaked");
  },
);

test(
  "plan:SV-4-3 /pair with a bad Host is refused before the code is used; /pair without a code is the 403 page",
  OPTS,
  async (t) => {
    const h = await openPairing(t);
    const link = await h.link();
    const u = new URL(link.url);
    const bad = await request(h.port, `${u.pathname}${u.search}`, {
      headers: { host: "evil.example" },
    });
    assert.equal(bad.status, 403);
    assert.equal(bad.headers["set-cookie"], undefined);
    assert.equal((await h.open(link.url)).status, 200);
    expiredPage(await request(h.port, "/pair"));
    expiredPage(await request(h.port, "/pair?code="));
  },
);

test(
  "plan:SV-4-4 GET /signin is the sign-in screen with a paste field for /pair links",
  OPTS,
  async (t) => {
    const h = await openPairing(t);
    const res = await request(h.port, "/signin");
    assert.equal(res.status, 200);
    assert.match(String(res.headers["content-type"]), /^text\/html/);
    assert.equal(res.headers["cache-control"], "no-store");
    assert.equal(res.headers["set-cookie"], undefined);
    for (const text of [
      "This browser is not signed in.",
      "Open dashboard",
      "Copy sign-in link",
      "plexus open",
      "Paste a sign-in link",
    ]) {
      assert.ok(res.text.includes(text), text);
    }
    assert.match(res.text, /<input[^>]*>/);
    assert.match(res.text, /\/pair/);
  },
);

test(
  "plan:SV-4-5 the server wires pairing: a link from the running server signs a browser in, across a restart",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    const secrets = memorySecrets();
    secrets.items.set(USER_TOKEN, USER);
    const extra = { credentials: undefined, secrets };
    let server = await h.start(extra);
    const link = await request(server.port, "/api/cmd/auth.pairingLink", {
      method: "POST",
      headers: { authorization: `Bearer ${USER}`, "x-plexus-client": "tray" },
      body: "{}",
    });
    assert.equal(link.status, 200, link.text);
    const u = new URL(link.json.result.url);
    assert.equal(u.origin, `http://127.0.0.1:${server.port}`);
    const page = await request(server.port, `${u.pathname}${u.search}`);
    assert.equal(page.status, 200, page.text);
    const m = COOKIE_SET.exec(String(page.headers["set-cookie"]?.[0]));
    assert.ok(m);
    const cookie = m[1];
    const whoami = () =>
      request(server.port, "/api/q/auth.whoami", {
        headers: {
          cookie: `plexus_session=${cookie}`,
          "x-plexus-client": "dashboard",
        },
      });
    signedIn(await whoami());
    await server.close();
    server = await h.start(extra);
    signedIn(await whoami());
    const logs = JSON.stringify(
      h.logged.map((l) => [l.message, String(l.error)]),
    );
    assert.ok(!logs.includes(cookie));
    assert.ok(!logs.includes(u.searchParams.get("code") ?? "\u0000"));
  },
);

test(
  "plan:SV-4-6 a request the cookie authenticates sends the cookie again with a fresh Max-Age",
  OPTS,
  async (t) => {
    const h = await openPairing(t);
    const cookie = await h.pair();
    const ok = await h.whoami(cookie);
    signedIn(ok);
    const cookies = ok.headers["set-cookie"] ?? [];
    assert.equal(cookies.length, 1);
    const m = COOKIE_SET.exec(cookies[0]);
    assert.ok(m, cookies[0]);
    assert.equal(m[1], cookie);
    const bearer = await request(h.port, "/api/q/auth.whoami", {
      headers: { authorization: `Bearer ${USER}`, "x-plexus-client": "tray" },
    });
    assert.equal(bearer.status, 200, bearer.text);
    assert.equal(bearer.headers["set-cookie"], undefined);
    const unknown = await h.whoami("A".repeat(43));
    refused401(unknown);
    assert.equal(unknown.headers["set-cookie"], undefined);
    const out = await request(h.port, "/api/cmd/auth.signOut", {
      method: "POST",
      headers: {
        cookie: `plexus_session=${cookie}`,
        origin: `http://127.0.0.1:${h.port}`,
        "x-plexus-client": "dashboard",
      },
      body: "{}",
    });
    assert.equal(out.status, 200, out.text);
    assert.deepEqual(out.headers["set-cookie"], [
      "plexus_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0",
    ]);
  },
);

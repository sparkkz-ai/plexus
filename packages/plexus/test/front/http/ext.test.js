// FU-25: `GET /ext/<package>/<file>` (spec/api/http.md section 1) serves a
// file of an installed package through the `ext` option, with no credential.

import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import {
  createInvoke,
  createTestCredentialSource,
  loadRegistry,
} from "../../../src/core/registry/index.js";
import { createHttpHandler } from "../../../src/front/http/index.js";
import {
  createClock,
  createIdGenerator,
  startTestServer,
} from "../../helpers/index.js";

const LOADED = loadRegistry();
const MODULE = "export function tile() { return null; }\n";

/**
 * Starts the front end with an `ext` source that knows one module and one
 * token sheet of `alpha`, and records what it was asked for.
 * @param {import("node:test").TestContext} t
 */
async function open(t) {
  const clock = createClock("2027-03-03T10:02:00.000Z");
  const idGen = createIdGenerator({ clock });
  const credentials = createTestCredentialSource({
    tokens: new Map(),
    cookies: new Map([["cookie-user", { credential: "user" }]]),
  });
  /** @type {[string, string][]} */
  const asked = [];
  const handler = createHttpHandler({
    invoke: createInvoke({
      registry: LOADED,
      credentials,
      handlers: {},
      state: { storeRev: () => 1 },
      ids: () => idGen.next(),
      log: () => {},
    }),
    registry: LOADED,
    credentials,
    ids: () => idGen.next(),
    rev: () => 1,
    health: { version: "1.0.0", api: 1, pid: 1, started: "x" },
    log: () => {},
    ext: async (pkg, file) => {
      asked.push([pkg, file]);
      if (pkg === "alpha" && file === "ui/review card.js") {
        return {
          body: Buffer.from(MODULE),
          type: "text/javascript; charset=utf-8",
        };
      }
      if (pkg === "alpha" && file === "ui/tokens.css") {
        return {
          body: Buffer.from(":root{}"),
          type: "text/css; charset=utf-8",
        };
      }
      return null;
    },
  });
  const { port } = await startTestServer(handler, t);
  /**
   * @param {string} pathname
   * @param {Record<string, string>} [headers]
   * @returns {Promise<{status: number, headers: http.IncomingHttpHeaders, text: string}>}
   */
  const get = (pathname, headers = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          method: "GET",
          path: pathname,
          headers: { host: `127.0.0.1:${port}`, ...headers },
          agent: false,
          setHost: false,
        },
        (res) => {
          /** @type {Buffer[]} */
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              text: Buffer.concat(chunks).toString("utf8"),
            }),
          );
          res.on("error", reject);
        },
      );
      req.setTimeout(30000, () => req.destroy(new Error("request timed out")));
      req.on("error", reject);
      req.end();
    });
  return { get, asked };
}

test("plan:FU-25-8 /ext serves a module of an installed package without a credential", async (t) => {
  const h = await open(t);
  const res = await h.get("/ext/alpha/ui/review%20card.js");
  assert.equal(res.status, 200);
  assert.equal(res.text, MODULE);
  assert.match(String(res.headers["content-type"]), /^text\/javascript/);
  assert.equal(res.headers["cache-control"], "no-cache");
  assert.deepEqual(h.asked, [["alpha", "ui/review card.js"]]);
  const withCookie = await h.get("/ext/alpha/ui/review%20card.js", {
    cookie: "plexus_session=cookie-user",
  });
  assert.equal(withCookie.status, 200);
  const css = await h.get("/ext/alpha/ui/tokens.css");
  assert.equal(css.status, 200);
  assert.match(String(css.headers["content-type"]), /^text\/css/);
});

test("plan:FU-25-9 /ext refuses an unknown package or module", async (t) => {
  const h = await open(t);
  for (const p of [
    "/ext/gamma/ui/review%20card.js",
    "/ext/alpha/ui/other.js",
    "/ext/alpha",
    "/ext/alpha/",
  ]) {
    const res = await h.get(p);
    assert.equal(res.status, 404, p);
    assert.match(String(res.headers["content-type"]), /^text\/html/, p);
  }
});

test("plan:FU-25-10 /ext refuses a path outside the package", async (t) => {
  const h = await open(t);
  for (const p of [
    "/ext/alpha/ui/../plexus-extension.yaml",
    "/ext/alpha/ui/%2e%2e/plexus-extension.yaml",
    "/ext/alpha/..%2fbeta/ui/tile.mjs",
    "/ext/alpha/ui%5c..%5cplexus-extension.yaml",
    "/ext/../alpha/ui/review%20card.js",
    "/ext/%2e%2e/alpha/ui/review%20card.js",
    "/ext/alpha/ui//review%20card.js",
    "/ext/alpha/./ui/review%20card.js",
  ]) {
    const res = await h.get(p);
    assert.equal(res.status, 404, p);
  }
  assert.deepEqual(h.asked, []);
});

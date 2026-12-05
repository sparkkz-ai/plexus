import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import http from "node:http";
import test from "node:test";
import { createOAuth, readDecl } from "../../../src/core/oauth/index.js";
import { createClock } from "../../helpers/index.js";

const OPTS = { timeout: 20000 };
const DECLARED = ["slack_token", "slack_refresh_token", "slack_client_secret"];

/** A fake authorization server: only the token endpoint is called. */
async function fakeIdp() {
  /** @type {Record<string, string>[]} */
  const requests = [];
  let n = 0;
  const idp = {
    requests,
    /** @type {null | ((form: Record<string, string>) => unknown)} */
    answer: null,
    url: "",
    server: http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => {
        raw += c;
      });
      req.on("end", () => {
        const form = Object.fromEntries(new URLSearchParams(raw));
        requests.push(form);
        n += 1;
        const body = idp.answer?.(form) ?? {
          ok: true,
          access_token: `xoxp-access-${n}`,
          refresh_token: `xoxe-refresh-${n}`,
          expires_in: 43200,
          user_id: "U0USER",
        };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      });
    }),
  };
  await new Promise((r) => idp.server.listen(0, "127.0.0.1", () => r(0)));
  idp.url = `http://127.0.0.1:${/** @type {any} */ (idp.server.address()).port}`;
  return idp;
}

/** @param {string} url @returns {Promise<{status: number, text: string}>} */
function browse(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let text = "";
        res.on("data", (c) => {
          text += c;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
      })
      .on("error", reject);
  });
}

async function setup(extra = {}) {
  const idp = await fakeIdp();
  const clock = createClock("2026-12-05T00:00:00.000Z");
  /** @type {Map<string, string>} */
  const secrets = new Map();
  const store = {
    backend: /** @type {any} */ ("env"),
    get: async (/** @type {string} */ a) => secrets.get(a) ?? null,
    set: async (/** @type {string} */ a, /** @type {string} */ v) => {
      secrets.set(a, v);
    },
    delete: async (/** @type {string} */ a) => {
      secrets.delete(a);
    },
    has: async (/** @type {string} */ a) => secrets.has(a),
    status: async (/** @type {string} */ a) => ({
      present: secrets.has(a),
      backend: /** @type {any} */ ("env"),
    }),
  };
  /** @type {Map<string, any>} */
  const metas = new Map();
  /** @type {{fn: () => void, ms: number, cleared: boolean}[]} */
  const timers = [];
  /** @type {string[]} */
  const changed = [];
  const decl = readDecl(
    {
      authorize_url: `${idp.url}/authorize`,
      token_url: `${idp.url}/token`,
      scopes_default: ["a:read", "b:read"],
      client_id_config: "oauth_client_id",
      scopes_config: "oauth_scopes",
      secret: "slack_token",
      refresh_secret: "slack_refresh_token",
      client_secret: "slack_client_secret",
      config_from_token: { member_id: "user_id" },
    },
    DECLARED,
  );
  assert.ok(decl);
  const settings = {
    plugins: { "integration-slack": { oauth_client_id: "client-1" } },
  };
  const oauth = createOAuth({
    plugins: {
      has: (id) => id === "integration-slack" || id === "integration-plain",
      def: (id) => (id === "integration-slack" ? { oauth: decl } : {}),
      ids: () => ["integration-slack", "integration-plain"],
    },
    settings: () => settings,
    store,
    meta: {
      get: (id) => metas.get(id) ?? null,
      set: (id, m) => {
        metas.set(id, m);
      },
      delete: (id) => {
        metas.delete(id);
      },
      ids: () => [...metas.keys()],
    },
    clock,
    timers: {
      setTimeout: (fn, ms) => {
        const t = { fn, ms, cleared: false };
        timers.push(t);
        return t;
      },
      clearTimeout: (t) => {
        t.cleared = true;
      },
    },
    secretChanged: (name) => {
      changed.push(name);
    },
    ...extra,
  });
  return { idp, clock, secrets, metas, timers, changed, oauth, settings };
}

/** Runs the whole flow, answering as the browser would. */
async function signIn(/** @type {Awaited<ReturnType<typeof setup>>} */ t) {
  const { url } = await t.oauth.commands["plugin.oauthStart"]({
    id: "integration-slack",
  });
  const u = new URL(url);
  const back = new URL(u.searchParams.get("redirect_uri") ?? "");
  back.searchParams.set("code", "code-1");
  back.searchParams.set("state", u.searchParams.get("state") ?? "");
  return { u, answer: await browse(back.toString()) };
}

test(
  "behaviour:SL1-01 the loopback flow signs in and stores both tokens",
  OPTS,
  async () => {
    const t = await setup();
    try {
      const { u, answer } = await signIn(t);
      assert.equal(answer.status, 200);
      assert.equal(u.origin + u.pathname, `${t.idp.url}/authorize`);
      assert.equal(u.searchParams.get("client_id"), "client-1");
      assert.equal(u.searchParams.get("response_type"), "code");
      assert.equal(u.searchParams.get("scope"), "a:read b:read");
      assert.equal(u.searchParams.get("user_scope"), null);
      assert.equal(u.searchParams.get("code_challenge_method"), "S256");
      assert.match(
        u.searchParams.get("redirect_uri") ?? "",
        /^http:\/\/127\.0\.0\.1:\d+\/$/,
      );

      const [req] = t.idp.requests;
      assert.equal(req.grant_type, "authorization_code");
      assert.equal(req.code, "code-1");
      assert.equal(req.redirect_uri, u.searchParams.get("redirect_uri"));
      assert.equal(
        createHash("sha256").update(req.code_verifier).digest("base64url"),
        u.searchParams.get("code_challenge"),
      );
      assert.equal(req.client_secret, undefined);

      assert.equal(t.secrets.get("secret:slack_token"), "xoxp-access-1");
      assert.equal(
        t.secrets.get("secret:slack_refresh_token"),
        "xoxe-refresh-1",
      );
      assert.deepEqual(t.changed, ["slack_token"]);
      const status = t.oauth.commands["plugin.oauthStatus"]({
        id: "integration-slack",
      });
      assert.equal(status.state, "signed_in");
      assert.equal(status.user_id, "U0USER");
      assert.equal(status.expires_at, "2026-12-05T12:00:00.000Z");
      assert.equal(JSON.stringify(status).includes("xoxp"), false);
      assert.deepEqual(
        t.oauth.configFor("integration-slack", { channels: [] }),
        { channels: [], member_id: "U0USER" },
      );
      assert.deepEqual(
        t.oauth.configFor("integration-slack", { member_id: "UOWN" }),
        { member_id: "UOWN" },
      );
    } finally {
      t.oauth.close();
      t.idp.server.close();
    }
  },
);

test(
  "behaviour:SL1-02 a request with another state is refused and the flow keeps waiting",
  OPTS,
  async () => {
    const t = await setup();
    try {
      const { url } = await t.oauth.commands["plugin.oauthStart"]({
        id: "integration-slack",
      });
      const u = new URL(url);
      const back = new URL(u.searchParams.get("redirect_uri") ?? "");
      back.searchParams.set("code", "stolen");
      back.searchParams.set("state", "wrong");
      assert.equal((await browse(back.toString())).status, 400);
      assert.equal(t.idp.requests.length, 0);
      assert.equal(t.secrets.size, 0);
      assert.equal(
        t.oauth.commands["plugin.oauthStatus"]({ id: "integration-slack" })
          .state,
        "pending",
      );
      back.searchParams.set("state", u.searchParams.get("state") ?? "");
      back.searchParams.set("code", "right");
      assert.equal((await browse(back.toString())).status, 200);
      assert.equal(t.idp.requests[0].code, "right");
    } finally {
      t.oauth.close();
      t.idp.server.close();
    }
  },
);

test(
  "behaviour:SL1-03 the listener closes after the timeout",
  OPTS,
  async () => {
    const t = await setup();
    try {
      const { url } = await t.oauth.commands["plugin.oauthStart"]({
        id: "integration-slack",
      });
      const redirect = new URL(url).searchParams.get("redirect_uri") ?? "";
      const wait = t.timers.find((x) => x.ms === 5 * 60 * 1000);
      assert.ok(wait, "a 5 minute timer was set");
      wait.fn();
      const status = t.oauth.commands["plugin.oauthStatus"]({
        id: "integration-slack",
      });
      assert.equal(status.state, "signed_out");
      assert.equal(status.error, "timeout");
      await assert.rejects(browse(redirect));
    } finally {
      t.oauth.close();
      t.idp.server.close();
    }
  },
);

test(
  "behaviour:SL1-04 a plugin without sign-in or without a client id is refused",
  OPTS,
  async () => {
    const t = await setup();
    try {
      await assert.rejects(
        t.oauth.commands["plugin.oauthStart"]({ id: "integration-plain" }),
        { code: "unsupported" },
      );
      await assert.rejects(
        t.oauth.commands["plugin.oauthStart"]({ id: "integration-nope" }),
        { code: "not_found" },
      );
      delete (
        /** @type {any} */ (t.settings.plugins["integration-slack"])
          .oauth_client_id
      );
      await assert.rejects(
        t.oauth.commands["plugin.oauthStart"]({ id: "integration-slack" }),
        { code: "invalid" },
      );
    } finally {
      t.oauth.close();
      t.idp.server.close();
    }
  },
);

test(
  "behaviour:SL1-05 a refresh rotates the refresh token and stores both",
  OPTS,
  async () => {
    const t = await setup();
    try {
      await signIn(t);
      t.changed.length = 0;
      // Not near expiry: no request.
      await t.oauth.fresh("slack_token");
      assert.equal(t.idp.requests.length, 1);

      t.clock.advance(11.9 * 3600 * 1000);
      await t.oauth.fresh("slack_token");
      const refreshReq = t.idp.requests[1];
      assert.equal(refreshReq.grant_type, "refresh_token");
      assert.equal(refreshReq.refresh_token, "xoxe-refresh-1");
      assert.equal(refreshReq.client_id, "client-1");
      assert.equal(t.secrets.get("secret:slack_token"), "xoxp-access-2");
      assert.equal(
        t.secrets.get("secret:slack_refresh_token"),
        "xoxe-refresh-2",
      );
      assert.equal(
        t.metas.get("integration-slack").expires_at,
        t.clock.nowMs() + 43200 * 1000,
      );
      assert.equal(t.metas.get("integration-slack").user_id, "U0USER");

      t.clock.advance(12 * 3600 * 1000);
      await t.oauth.fresh("slack_token");
      assert.equal(t.idp.requests[2].refresh_token, "xoxe-refresh-2");
    } finally {
      t.oauth.close();
      t.idp.server.close();
    }
  },
);

test(
  "behaviour:SL1-06 the proactive timer refreshes and restarts the plugin",
  OPTS,
  async () => {
    const t = await setup();
    try {
      await signIn(t);
      t.changed.length = 0;
      const timer = t.timers.find(
        (x) => x.ms === 43200 * 1000 - 10 * 60 * 1000 && !x.cleared,
      );
      assert.ok(timer, "refresh timer set ten minutes before expiry");
      t.clock.advance(timer.ms);
      timer.fn();
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(t.secrets.get("secret:slack_token"), "xoxp-access-2");
      assert.deepEqual(t.changed, ["slack_token"]);
    } finally {
      t.oauth.close();
      t.idp.server.close();
    }
  },
);

test(
  "behaviour:SL1-07 a failed refresh keeps the old token for the plugin to meet and says why",
  OPTS,
  async () => {
    const t = await setup();
    try {
      await signIn(t);
      t.clock.advance(12 * 3600 * 1000);
      t.idp.answer = () => ({ ok: false, error: "invalid_refresh_token" });
      await t.oauth.fresh("slack_token");
      assert.equal(t.secrets.get("secret:slack_token"), "xoxp-access-1");
      assert.equal(
        t.secrets.get("secret:slack_refresh_token"),
        "xoxe-refresh-1",
      );
      const status = t.oauth.commands["plugin.oauthStatus"]({
        id: "integration-slack",
      });
      assert.equal(status.state, "signed_in");
      assert.equal(status.error, "invalid_refresh_token");

      // A transient failure is retried later; a good answer clears the error.
      t.idp.answer = null;
      t.idp.requests.length = 0;
      await t.oauth.refresh("integration-slack", { force: true });
      assert.equal(
        t.oauth.commands["plugin.oauthStatus"]({ id: "integration-slack" })
          .error,
        null,
      );
    } finally {
      t.oauth.close();
      t.idp.server.close();
    }
  },
);

test(
  "behaviour:SL1-08 sign-out deletes the tokens; a hand-set token ends the managed sign-in",
  OPTS,
  async () => {
    const t = await setup();
    try {
      await signIn(t);
      await t.oauth.changed("slack_token");
      assert.equal(t.metas.size, 0);
      assert.equal(t.secrets.has("secret:slack_refresh_token"), false);

      await signIn(t);
      const out = await t.oauth.commands["plugin.oauthSignOut"]({
        id: "integration-slack",
      });
      assert.equal(out.state, "signed_out");
      assert.equal(t.secrets.has("secret:slack_token"), false);
      assert.equal(t.secrets.has("secret:slack_refresh_token"), false);
    } finally {
      t.oauth.close();
      t.idp.server.close();
    }
  },
);

test("behaviour:SL1-09 the manifest declaration must be https or loopback and name declared secrets", () => {
  const good = {
    authorize_url: "https://idp.example/authorize",
    token_url: "https://idp.example/token",
    scopes_default: ["a"],
    client_id_config: "oauth_client_id",
    secret: "slack_token",
    refresh_secret: "slack_refresh_token",
  };
  assert.ok(readDecl(good, DECLARED));
  assert.equal(
    readDecl({ ...good, token_url: "http://idp.example/t" }, DECLARED),
    null,
  );
  assert.equal(readDecl({ ...good, secret: "other_secret" }, DECLARED), null);
  assert.equal(readDecl({ ...good, scopes_default: "a" }, DECLARED), null);
  assert.equal(readDecl(undefined, DECLARED), null);
});

test(
  "behaviour:SL3-11 a completed sign-in tells the server so it can poll the plugin",
  OPTS,
  async () => {
    /** @type {string[]} */
    const signed = [];
    const t = await setup({
      signedIn: (/** @type {string} */ id) => signed.push(id),
    });
    try {
      const { answer } = await signIn(t);
      assert.equal(answer.status, 200);
      assert.deepEqual(signed, ["integration-slack"]);
    } finally {
      t.oauth.close();
      t.idp.server.close();
    }
  },
);

// SL-1: the browser sign-in through a running server: the commands, the
// secrets reaching the plugin in `init`, the refresh before a restart.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import { createMemorySecretStore } from "../../helpers/index.js";
import {
  FIXTURES,
  openServerHarness,
  TEST_TIMEOUT_MS,
  USER_TOKEN,
  waitFor,
} from "./harness.js";

const OPTS = { timeout: TEST_TIMEOUT_MS };
const ID = "integration-oauthfake";

/** @param {number} port @param {string} name @param {Record<string, unknown>} args */
async function call(port, name, args) {
  const res = await fetch(`http://127.0.0.1:${port}/api/cmd/${name}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${USER_TOKEN}`,
      "X-Plexus-Client": "other",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
  });
  return /** @type {any} */ (await res.json());
}

async function idp() {
  let n = 0;
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      n += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          access_token: `access-${n}`,
          refresh_token: `refresh-${n}`,
          expires_in: 43200,
          user_id: "U0SIGNED",
        }),
      );
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", () => r(0)));
  return {
    server,
    url: `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`,
  };
}

test(
  "behaviour:SL1-10 sign in through the commands: the plugin starts with the token and the user id",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    const fake = await idp();
    t.after(() => fake.server.close());
    const def = {
      id: ID,
      interface: "integration",
      dir: FIXTURES,
      entry: { node: "oauth-plugin.js" },
      secrets: [{ name: "slack_token", required: true }],
      oauth: {
        authorize_url: `${fake.url}/authorize`,
        token_url: `${fake.url}/token`,
        scopes_default: ["a"],
        client_id_config: "oauth_client_id",
        secret: "slack_token",
        refresh_secret: "slack_refresh_token",
        config_from_token: { member_id: "user_id" },
      },
    };
    const secrets = createMemorySecretStore();
    const { port, supervisor } = await h.start({
      secrets: undefined,
      plugins: [def],
      settings: { plugins: { [ID]: { oauth_client_id: "client-9" } } },
      resolveSecret: undefined,
    });
    void secrets;
    assert.equal(supervisor.state(ID).reason, "missing_secret:slack_token");

    const list = await call(port, "plugin.list", {});
    const entry = list.result.plugins.find(
      (/** @type {any} */ p) => p.id === ID,
    );
    assert.deepEqual(entry.oauth, { client_id_config: "oauth_client_id" });

    const started = await call(port, "plugin.oauthStart", { id: ID });
    assert.equal(started.ok, true, JSON.stringify(started));
    const u = new URL(started.result.url);
    const back = new URL(u.searchParams.get("redirect_uri") ?? "");
    back.searchParams.set("code", "c");
    back.searchParams.set("state", u.searchParams.get("state") ?? "");
    const back200 = await fetch(back);
    assert.equal(
      back200.status,
      200,
      `${await back200.text()} ${JSON.stringify(h.logged.map((l) => l.message))}`,
    );

    await waitFor(
      () => supervisor.state(ID).state === "ready",
      "the plugin to be ready",
    );
    const status = await call(port, "plugin.oauthStatus", { id: ID });
    assert.equal(status.result.state, "signed_in");
    assert.equal(status.result.user_id, "U0SIGNED");
    assert.equal(JSON.stringify(status).includes("access-1"), false);

    const inits = (
      await fs.readFile(
        path.join(h.rootDir, "cache", "plexus", "plugins", ID, "inits.jsonl"),
        "utf8",
      )
    )
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    const last = inits[inits.length - 1];
    assert.equal(last.secrets.slack_token, "access-1");
    assert.equal(last.config.member_id, "U0SIGNED");

    const out = await call(port, "plugin.oauthSignOut", { id: ID });
    assert.equal(out.result.state, "signed_out");
    await waitFor(
      () => supervisor.state(ID).reason === "missing_secret:slack_token",
      "the plugin to lose its token",
    );
  },
);

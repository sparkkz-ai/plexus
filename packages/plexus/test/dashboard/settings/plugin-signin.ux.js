// Settings > Plugins: the browser sign-in of a plugin whose manifest declares
// one (SL-1). The server side is faked; the schema is the real one of
// integration-slack.

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { CommandError } from "../../../src/core/registry/errors.js";
import { waitFor } from "../../core/server/harness.js";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

const schema = JSON.parse(
  fs.readFileSync(
    new URL(
      "../../../plugins/integration-slack/config.schema.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const ID = "integration-slack";
const URL_TO_OPEN = "http://127.0.0.1:9/authorize?client_id=c";

function server({ clientId = true } = {}) {
  /** @type {any} */
  const status = {
    id: ID,
    state: "signed_out",
    client_id_set: clientId,
    user_id: null,
    expires_at: null,
    url: null,
    error: null,
  };
  /** @type {string[]} */
  const calls = [];
  const handlers = {
    "plugin.list": async () => ({
      plugins: [
        {
          id: ID,
          interface: "integration",
          package: ID,
          version: "0.1.0",
          protocol: 1,
          state: "failed",
          crashes_10m: 0,
          last_error: "missing_secret:slack_token",
          config_schema: schema,
          secrets: [{ name: "slack_token", required: true }],
          oauth: { client_id_config: "oauth_client_id" },
        },
      ],
    }),
    "config.show": async (/** @type {any} */ args) => {
      throw new CommandError("not_found", `Key ${args.key} does not exist.`);
    },
    "secret.list": async () => ({ secrets: [] }),
    "plugin.oauthStatus": async () => ({ ...status }),
    "plugin.oauthStart": async () => {
      calls.push("start");
      if (!status.client_id_set) {
        throw new CommandError(
          "invalid",
          "Set plugins.integration-slack.oauth_client_id first.",
        );
      }
      status.state = "pending";
      status.url = URL_TO_OPEN;
      return { url: URL_TO_OPEN, expires_at: "2026-12-05T10:00:00.000Z" };
    },
    "plugin.oauthSignOut": async () => {
      calls.push("signout");
      Object.assign(status, {
        state: "signed_out",
        user_id: null,
        expires_at: null,
      });
      return { ...status };
    },
  };
  return { handlers, status, calls };
}

/** @param {import("node:test").TestContext} t @param {ReturnType<typeof server>} s */
async function open(t, s) {
  const ux = await openPairedPage(t, { server: { handlers: s.handlers } });
  if (!ux) return null;
  await ux.page.goto(`${ux.baseUrl}/#/settings/plugins`);
  await ux.page.getByRole("button", { name: `Settings of ${ID}` }).click();
  return ux;
}

test("ux:UX-settings-plugin-05 Sign in starts the flow, shows the address as a link, follows the status and offers Sign out", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const s = server();
  const ux = await open(t, s);
  if (!ux) return;
  const { page } = ux;
  const status = page.getByTestId(`oauth-status-${ID}`);
  await status.getByText("Not signed in.").waitFor();
  assert.equal(
    await page.getByRole("button", { name: `Sign out ${ID}` }).isVisible(),
    false,
  );

  const popup = page.waitForEvent("popup").catch(() => null);
  await page.getByRole("button", { name: `Sign in ${ID}` }).click();
  await popup;
  await status.getByText("Waiting for you to finish in the browser").waitFor();
  const link = page.getByTestId(`oauth-link-${ID}`);
  await link.waitFor();
  assert.equal(await link.getAttribute("href"), URL_TO_OPEN);

  Object.assign(s.status, {
    state: "signed_in",
    user_id: "U0TEST01",
    url: null,
    expires_at: "2026-12-05T21:00:00.000Z",
  });
  await status.getByText("Signed in as U0TEST01.").waitFor();
  assert.match((await status.textContent()) ?? "", /refreshes automatically/);
  assert.equal(await link.isVisible(), false);

  await page.getByRole("button", { name: `Sign out ${ID}` }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Sign out" })
    .click();
  await status.getByText("Not signed in.").waitFor();
  assert.deepEqual(s.calls, ["start", "signout"]);
});

test("ux:UX-settings-plugin-06 without a client id the status says to set it and the server's refusal shows", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const s = server({ clientId: false });
  const ux = await open(t, s);
  if (!ux) return;
  const { page } = ux;
  await page
    .getByTestId(`oauth-status-${ID}`)
    .getByText("Set oauth_client_id in Settings first.")
    .waitFor();
  await page.getByRole("button", { name: `Sign in ${ID}` }).click();
  await waitFor(() => s.calls.length === 1, "the start call");
  await page
    .getByText("Set plugins.integration-slack.oauth_client_id first.")
    .first()
    .waitFor();
});

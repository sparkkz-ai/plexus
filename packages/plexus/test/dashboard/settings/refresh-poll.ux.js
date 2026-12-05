// SL-3 / SL-4: the plugin form reloads its config after a disable, and the
// header Refresh button runs the enabled integrations' polls. The server side
// is faked.

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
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

/** @param {string} id @param {string} state */
const plugin = (id, state) => ({
  id,
  interface: "integration",
  package: id,
  version: "0.1.0",
  protocol: 1,
  state,
  crashes_10m: 0,
  last_error: null,
  config_schema: id === ID ? schema : null,
  secrets: [],
});

test("ux:UX-settings-plugin-08 after Disable the form shows the server's reset backfill_hours without a page refresh", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  let state = "ready";
  let hours = 24;
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "plugin.list": async () => ({ plugins: [plugin(ID, state)] }),
        "config.show": async () => ({
          values: {
            [`plugins.${ID}.backfill_hours`]: { value: hours, layer: "local" },
          },
        }),
        "secret.list": async () => ({ secrets: [] }),
        "plugin.disable": async () => {
          state = "disabled";
          hours = 0;
          return { id: ID, state };
        },
      },
    },
  });
  if (!ux) return;
  const { page } = ux;
  await page.goto(`${ux.baseUrl}/#/settings/plugins`);
  await page.getByRole("button", { name: `Settings of ${ID}` }).click();
  const field = page.getByLabel("backfill_hours");
  await field.waitFor();
  assert.equal(await field.inputValue(), "24");
  await page.getByRole("button", { name: `Disable ${ID}` }).click();
  await waitFor(
    async () => (await field.inputValue()) === "0",
    "the form to reload",
  );
});

test("ux:UX-shell-refresh-01 Refresh shows Polling…, runs each enabled idle poll once and toasts a failed poll's error", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {string[]} */
  const runs = [];
  /** @type {Set<string>} */
  const running = new Set();
  /** @type {Record<string, any>} */
  const rows = {
    "poll:integration-slack": {
      last_exit: "ok",
      last_reason: null,
      last_error: null,
    },
    "poll:integration-busy": {
      last_exit: "ok",
      last_reason: null,
      last_error: null,
    },
    "poll:integration-off": {
      last_exit: "ok",
      last_reason: null,
      last_error: null,
    },
  };
  running.add("poll:integration-busy");
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "plugin.list": async () => ({
          plugins: [
            plugin("integration-slack", "ready"),
            plugin("integration-busy", "ready"),
            plugin("integration-off", "disabled"),
          ],
        }),
        "schedule.list": async () => ({
          schedules: Object.entries(rows).map(([id, r]) => ({
            id,
            every: "15m",
            cron: null,
            working_hours: false,
            running: running.has(id),
            last_run: "2026-12-05T01:00:00.000Z",
            last_duration_ms: 1,
            next_run: null,
            ...r,
          })),
        }),
        "schedule.run": async (/** @type {any} */ args) => {
          runs.push(args.id);
          running.add(args.id);
          setTimeout(() => {
            running.delete(args.id);
            rows[args.id] = {
              last_exit: "failed",
              last_reason: null,
              last_error: "timeout: poll did not answer in time",
            };
          }, 1500);
          return { id: args.id, started: "2026-12-05T01:00:00.000Z" };
        },
      },
    },
  });
  if (!ux) return;
  const { page } = ux;
  await page.goto(`${ux.baseUrl}/#/board`);
  const button = page.getByRole("button", { name: /^(Refresh|Polling…)$/ });
  await button.waitFor();
  await button.click();
  await page.getByRole("button", { name: "Polling…" }).waitFor();
  await page
    .locator('[data-testid="toasts"]')
    .getByText("poll:integration-slack: timeout: poll did not answer in time")
    .first()
    .waitFor();
  await page.getByRole("button", { name: "Refresh" }).waitFor();
  assert.deepEqual(runs, ["poll:integration-slack"]);
});

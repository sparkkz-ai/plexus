// Asking a question from a card, a project row and the card popup. Run by
// `npm run test:ux`.

import assert from "node:assert/strict";
import test from "node:test";
import { waitFor } from "../../core/server/harness.js";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

/**
 * A board with job `a` and project `p`, whose `session.ask` is recorded.
 * @param {import("node:test").TestContext} t
 * @param {{ failOnce?: boolean, link?: string }} [options]
 */
async function askPage(t, options = {}) {
  /** @type {any[]} */
  const calls = [];
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "session.ask": async (/** @type {any} */ args) => {
          calls.push(args);
          if (options.failOnce && calls.length === 1) {
            throw Object.assign(new Error("Orca is not running."), {
              code: "unavailable",
            });
          }
          return {
            session: { id: "01JQ8M4RXT2M8B5K7Q3W1Z6Y0D" },
            host_call: null,
            instructions: null,
            ...(options.link ? { link: options.link } : {}),
          };
        },
        "host.status": async () => ({
          host: "host-orca",
          name: "Orca",
          state: "ready",
          capabilities: {
            spawn: "cli",
            wake: "live",
            completion_push: true,
            focus: "workspace",
            whoami_env: [],
          },
          start_options: [],
        }),
      },
    },
  });
  if (!ux) return null;
  for (const args of [
    { id: "p", title: "Project p", type: "project" },
    { id: "a", title: "Job a" },
  ]) {
    const { body } = await ux.call("job.create", args);
    assert.equal(body?.ok, true, JSON.stringify(body));
  }
  await ux.page.setViewportSize({ width: 2200, height: 900 });
  await ux.page.goto(`${ux.baseUrl}/#/board`);
  await ux.page.reload();
  return { ...ux, calls };
}

test("ux:UX-question-01 a card's ? opens the box ready to type; Enter asks, and the question stays when it fails", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await askPage(t, { failOnce: true });
  if (!ux) return;
  const { page, calls } = ux;
  await page.getByRole("button", { name: "Ask about a", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Ask about Job a" });
  await dialog.waitFor();
  await page.keyboard.type("Why Node 22?");
  await page.keyboard.press("Enter");
  await waitFor(() => calls.length === 1, "the first try");
  await dialog.getByRole("button", { name: "Ask", exact: true }).waitFor();
  const box = dialog.getByRole("textbox");
  assert.equal(await box.inputValue(), "Why Node 22?");
  await box.press("Enter");
  await dialog.waitFor({ state: "detached" });
  assert.deepEqual(calls[1], { job: "a", question: "Why Node 22?" });
  await page
    .locator("[data-toast-text]", { hasText: "The answer is in Orca" })
    .waitFor();
});

test("ux:UX-question-02 a project row and the card popup ask too; an empty box asks nothing", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await askPage(t);
  if (!ux) return;
  const { page, calls } = ux;
  await page.getByRole("button", { name: "Ask about Project p" }).click();
  const dialog = page.getByRole("dialog", { name: "Ask about Project p" });
  await dialog.getByRole("textbox").press("Enter");
  await dialog.getByRole("textbox").fill("What is left?");
  await dialog.getByRole("button", { name: "Ask", exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  assert.deepEqual(calls, [{ job: "p", question: "What is left?" }]);

  await page.goto(`${ux.baseUrl}/#/card/job:a`);
  const box = page.getByRole("textbox", { name: "Question about a" });
  await box.fill("And here?");
  await box.press("Enter");
  await waitFor(() => calls.length === 2, "the popup's question");
  assert.deepEqual(calls[1], { job: "a", question: "And here?" });
  await waitFor(async () => (await box.inputValue()) === "", "the box empty");
});

test("ux:UX-question-03 once a question is asked, the host's own link is opened so the host can come to the front", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await askPage(t, { link: "orca://", failOnce: true });
  if (!ux) return;
  const { page, calls } = ux;
  // Recorded, not followed: the test must open nothing on this computer.
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.opened = [];
    HTMLAnchorElement.prototype.click = function () {
      w.opened.push(this.href);
    };
  });
  const opened = () => page.evaluate(() => /** @type {any} */ (window).opened);
  await page.getByRole("button", { name: "Ask about a", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Ask about Job a" });
  await dialog.getByRole("textbox").fill("Why?");
  await dialog.getByRole("textbox").press("Enter");
  await waitFor(() => calls.length === 1, "the first try");
  await dialog.getByRole("button", { name: "Ask", exact: true }).waitFor();
  assert.deepEqual(await opened(), []);
  await dialog.getByRole("textbox").press("Enter");
  await dialog.waitFor({ state: "detached" });
  assert.deepEqual(await opened(), ["orca://"]);
});

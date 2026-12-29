// Asking about a job: the box at the bottom of its popup, which a card's and
// a project row's Ask open. Run by `npm run test:ux`.

import assert from "node:assert/strict";
import test from "node:test";
import { waitFor } from "../../core/server/harness.js";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

const WORKER = "01JQ8M4RXT2M8B5K7Q3W1Z6Y0D";
const AT = "2027-03-03T10:00:00+00:00";

/**
 * A board with job `a` and project `p`, and a stand-in for their
 * conversation: `calls` are the questions, `items` what it shows.
 * @param {import("node:test").TestContext} t
 * @param {{ failOnce?: boolean, live?: boolean }} [options]
 */
async function askPage(t, options = {}) {
  /** @type {any[]} */
  const calls = [];
  /** @type {any[]} */
  const items = [];
  /** @type {string[]} */
  const focused = [];
  const session = options.live ? WORKER : null;
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "job.conversation": async () => ({
          targets: [
            ...(session ? [{ to: "worker", session, name: "a-1" }] : []),
            { to: "orchestrator", session: null, name: null },
            { to: "quick", session: null, name: null },
          ],
          items,
        }),
        "job.ask": async (/** @type {any} */ args) => {
          calls.push(args);
          if (options.failOnce && calls.length === 1) {
            throw Object.assign(new Error("Orca is not running."), {
              code: "unavailable",
            });
          }
          items.push({
            id: `q${calls.length}`,
            question: null,
            to: args.to,
            session,
            body: args.question,
            created: AT,
            state: "waiting",
          });
          return {
            message: `q${calls.length}`,
            to: args.to,
            session,
            started: false,
            instructions: null,
          };
        },
        "session.focus": async (/** @type {any} */ args) => {
          focused.push(args.session);
          return {
            session: args.session,
            focused: "workspace",
            host: "Orca",
            hint: null,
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
  await ux.page.setViewportSize({ width: 1300, height: 900 });
  await ux.page.goto(`${ux.baseUrl}/#/board`);
  await ux.page.reload();
  const popup = ux.page.getByTestId("popup");
  return { ...ux, calls, items, focused, popup };
}

test("ux:UX-question-01 a card's Ask opens its popup ready to type; Enter asks, and the question stays when it fails", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await askPage(t, { failOnce: true });
  if (!ux) return;
  const { page, calls, popup } = ux;
  await page.getByRole("button", { name: "Ask about a", exact: true }).click();
  const box = popup.getByRole("textbox", { name: "Question about a" });
  await page.waitForFunction(
    () => document.activeElement?.tagName === "TEXTAREA",
  );
  await popup.getByRole("button", { name: /^Plexus orchestrator/ }).waitFor();
  await page.keyboard.type("Why Node 22?");
  await page.keyboard.press("Enter");
  await waitFor(() => calls.length === 1, "the first try");
  await popup
    .getByRole("button", { name: "Ask", exact: true, disabled: false })
    .waitFor();
  assert.equal(await box.inputValue(), "Why Node 22?");
  await box.press("Enter");
  await popup
    .locator(".px-ask-message[data-mine]", { hasText: "Why Node 22?" })
    .waitFor();
  assert.deepEqual(calls[1], {
    id: "a",
    question: "Why Node 22?",
    to: "orchestrator",
  });
  assert.equal(await box.inputValue(), "");
});

test("ux:UX-question-02 a project row asks too, the user can pick who answers, and an empty box asks nothing", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await askPage(t);
  if (!ux) return;
  const { page, calls, popup } = ux;
  await page.getByRole("button", { name: "Ask about Project p" }).click();
  const box = popup.getByRole("textbox", { name: "Question about p" });
  await popup.getByRole("button", { name: /^Plexus orchestrator/ }).click();
  await page.getByRole("menuitem", { name: "New read-only session" }).click();
  await box.press("Enter");
  await box.fill("What is left?");
  await popup.getByRole("button", { name: "Ask", exact: true }).click();
  await waitFor(() => calls.length > 0, "the question");
  assert.deepEqual(calls, [
    { id: "p", question: "What is left?", to: "quick" },
  ]);
});

test("ux:UX-question-03 the conversation folds away when the user clicks elsewhere, keeps what is typed, marks a new answer, and opens the session in its host", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await askPage(t, { live: true });
  if (!ux) return;
  const { page, baseUrl, popup, items, focused } = ux;
  items.push({
    id: "q0",
    question: null,
    to: "worker",
    session: WORKER,
    body: "Where is this up to?",
    created: AT,
    state: "waiting",
  });
  await page.goto(`${baseUrl}/#/card/job:a`);
  const box = popup.getByRole("textbox", { name: "Question about a" });
  const thread = popup.locator(".px-ask-thread");
  const last = popup.getByRole("button", { name: "Show the conversation" });
  await last.waitFor();
  assert.equal(await thread.isVisible(), false);

  await box.click();
  await thread.waitFor();
  await popup.getByRole("button", { name: "Open in Orca" }).click();
  await waitFor(() => focused[0] === WORKER, "the session opened");
  await box.fill("half a thought");
  await popup.getByRole("heading", { level: 2 }).click();
  await thread.waitFor({ state: "hidden" });
  assert.equal(await box.inputValue(), "half a thought");
  assert.equal(await popup.getByText("New answer").isVisible(), false);

  items.push({
    id: "a0",
    question: "q0",
    to: "worker",
    session: WORKER,
    body: "Tests **pass**.",
    created: AT,
    state: null,
  });
  // Any message event reads the conversation again.
  const { body } = await ux.call("mail.send", {
    to: "role:orchestrator",
    kind: "request",
    subject: "x",
    body: "x",
  });
  assert.equal(body?.ok, true, JSON.stringify(body));
  await popup.getByText("New answer").waitFor();
  await last.click();
  await thread.locator("strong", { hasText: "pass" }).waitFor();
  await popup
    .getByRole("button", { name: "Minimise the conversation" })
    .click();
  await thread.waitFor({ state: "hidden" });
  assert.equal(await popup.getByText("New answer").isVisible(), false);
});

test("ux:UX-question-04 dragging the box's top edge makes it taller, with room left in the popup, and it stays so after asking", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await askPage(t);
  if (!ux) return;
  const { page, baseUrl, calls, popup } = ux;
  // The popup fills a narrow window, so the box is at the window's bottom.
  await page.setViewportSize({ width: 600, height: 800 });
  await page.goto(`${baseUrl}/#/card/job:a`);
  const box = popup.getByRole("textbox", { name: "Question about a" });
  const ask = popup.getByRole("button", { name: "Ask", exact: true });
  const edge = popup.getByRole("separator", { name: "Question height" });
  const rect = async (/** @type {import("@playwright/test").Locator} */ of) => {
    const at = await of.boundingBox();
    assert.ok(at);
    return at;
  };
  const is = (/** @type {number} */ n) =>
    waitFor(
      async () => Math.round((await rect(box)).height) === n,
      `a height of ${n}`,
    );
  const drag = async (/** @type {number} */ by) => {
    const at = await rect(edge);
    const y = at.y + at.height / 2;
    await page.mouse.move(200, y);
    await page.mouse.down();
    await page.mouse.move(200, y + by / 2);
    await page.mouse.move(200, y + by);
    await page.mouse.up();
  };
  await box.click();
  await is(44);
  await drag(-100);
  await is(144);
  const [boxAt, askAt] = [await rect(box), await rect(ask)];
  assert.equal(askAt.y + askAt.height, boxAt.y + boxAt.height);

  await box.fill("What is left?");
  await ask.click();
  await popup
    .locator(".px-ask-message[data-mine]", { hasText: "What is left?" })
    .waitFor();
  assert.equal(calls.length, 1);
  await is(144);

  await drag(-500);
  await is(320);
  assert.ok((await rect(popup.locator(".px-popup-body"))).height >= 180);
  await drag(600);
  await is(44);
});

test("ux:UX-card-open-01 a click anywhere on a card opens it, its foot included", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await askPage(t);
  if (!ux) return;
  const { page, popup } = ux;
  const pill = page.locator('[data-card="job:a"] .px-ref');
  assert.equal(await pill.textContent(), "Task");
  await pill.click();
  await popup.getByRole("heading", { level: 2, name: "Job a" }).waitFor();
});

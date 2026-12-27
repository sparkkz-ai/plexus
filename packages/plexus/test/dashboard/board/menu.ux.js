// The card menu (UI-2): the `⋯` button and a right-click open one dropdown
// with the moves, the order steps, Labels and Chat about this. Run by
// `npm run test:ux`.

import assert from "node:assert/strict";
import test from "node:test";
import { waitFor } from "../../core/server/harness.js";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

/**
 * @param {import("../harness/index.js").PairedPage} ux
 * @param {string} name
 * @param {Record<string, any>} [args]
 */
async function ok(ux, name, args = {}) {
  const { status, body } = await ux.call(name, args);
  assert.equal(body?.ok, true, `${name}: ${status} ${JSON.stringify(body)}`);
  return body.result;
}

test("ux:UX-board-menu-01 right-click and ⋯ open the same menu; arrows, Enter and Escape work and focus returns", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page } = ux;
  await ok(ux, "job.create", { id: "a", title: "Job a" });
  await ok(ux, "job.create", { id: "b", title: "Job b" });
  await page.setViewportSize({ width: 2200, height: 900 });
  await page.goto(`${ux.baseUrl}/#/board`);
  await page.reload();
  const tile = page.locator('[data-card="job:a"]');
  await tile.waitFor();

  const menu = page.getByRole("menu", { name: "Actions for a" });
  await tile.getByRole("button", { name: "Actions for a" }).click();
  await menu.waitFor();
  const viaButton = await menu.getByRole("menuitem").allTextContents();
  assert.equal(viaButton[0], "Move…");
  assert.ok(!viaButton.some((l) => l.startsWith("Move to")));
  assert.deepEqual(viaButton.slice(-2), ["Labels…", "Chat about this"]);
  assert.ok((await menu.getByRole("separator").count()) >= 2);

  // Escape closes it and focus goes back to the button.
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  assert.equal(
    await page.evaluate(() =>
      document.activeElement?.getAttribute("aria-label"),
    ),
    "Actions for a",
  );

  // Right-click opens the same items at the pointer.
  await tile.getByRole("button").first().click({ button: "right" });
  await menu.waitFor();
  assert.deepEqual(
    await menu.getByRole("menuitem").allTextContents(),
    viaButton,
  );

  // The first item has focus; ArrowDown moves on; a click outside closes.
  const focused = (/** @type {number} */ n) =>
    menu
      .getByRole("menuitem")
      .nth(n)
      .evaluate((el) => el === document.activeElement);
  assert.equal(await focused(0), true);
  await page.keyboard.press("ArrowDown");
  assert.equal(await focused(1), true);
  await page.mouse.click(5, 5);
  await menu.waitFor({ state: "detached" });

  // Enter on Move… opens the submenu; Enter on Move to Tasks moves the job.
  await tile.getByRole("button", { name: "Actions for a" }).click();
  await menu.getByRole("menuitem", { name: "Move…" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Move to Tasks" }).focus();
  await page.keyboard.press("Enter");
  await waitFor(
    async () => (await ok(ux, "job.show", { id: "a" })).status === "active",
    "a active",
  );
});

test("ux:UX-board-menu-08 Move… opens a submenu with the moves by keyboard and pointer; Left and Escape close it and focus returns", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page } = ux;
  await ok(ux, "job.create", { id: "a", title: "Job a" });
  await ok(ux, "job.create", { id: "b", title: "Job b" });
  await page.setViewportSize({ width: 2200, height: 900 });
  await page.goto(`${ux.baseUrl}/#/board`);
  await page.reload();
  const tile = page.locator('[data-card="job:a"]');
  await tile.waitFor();
  const menu = page.getByRole("menu", { name: "Actions for a" });
  const sub = page.getByRole("menu", { name: "Move…" });
  const trigger = menu.getByRole("menuitem", { name: "Move…" });
  const activeLabel = () =>
    page.evaluate(() => document.activeElement?.textContent ?? "");

  await tile.getByRole("button", { name: "Actions for a" }).click();
  await menu.waitFor();
  // The submenu is closed and its items are not reachable.
  assert.equal(await trigger.getAttribute("aria-haspopup"), "menu");
  assert.equal(await trigger.getAttribute("aria-expanded"), "false");
  assert.equal(await sub.count(), 0);

  // Right opens it, focus goes to its first item; groups keep their order
  // with a separator, and the opening card's own section is not offered.
  await trigger.focus();
  await page.keyboard.press("ArrowRight");
  await sub.waitFor();
  assert.equal(await trigger.getAttribute("aria-expanded"), "true");
  assert.match(await activeLabel(), /^Move to /);
  const labels = await sub.getByRole("menuitem").allTextContents();
  assert.ok(labels.includes("Move to Tasks"));
  assert.ok(!labels.includes("Move to To do"));
  const firstOrder = labels.findIndex((l) =>
    /^Move (to top|up|down|to bottom)$/.test(l),
  );
  assert.ok(firstOrder > 0);
  assert.ok(labels.slice(0, firstOrder).every((l) => l.startsWith("Move to ")));
  assert.equal(await sub.getByRole("separator").count(), 1);
  // Items inside are disabled-state aware: the first card has no Move up.
  assert.ok(!labels.includes("Move up"));

  // ArrowDown stays inside the submenu; Left closes it and focus returns.
  await page.keyboard.press("ArrowDown");
  assert.match(await activeLabel(), /^Move /);
  await page.keyboard.press("ArrowLeft");
  await sub.waitFor({ state: "hidden" });
  assert.equal(await activeLabel(), "Move…");
  assert.equal(await trigger.getAttribute("aria-expanded"), "false");
  await menu.waitFor();

  // Escape closes the submenu first, then the menu.
  await page.keyboard.press("Enter");
  await sub.waitFor();
  await page.keyboard.press("Escape");
  await sub.waitFor({ state: "hidden" });
  assert.equal(await activeLabel(), "Move…");
  await menu.waitFor();
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  assert.equal(
    await page.evaluate(() =>
      document.activeElement?.getAttribute("aria-label"),
    ),
    "Actions for a",
  );

  // A click opens it and a click on an item moves the job.
  await tile.getByRole("button", { name: "Actions for a" }).click();
  await trigger.click();
  await sub.waitFor();
  await sub.getByRole("menuitem", { name: "Move to Tasks" }).click();
  await menu.waitFor({ state: "detached" });
  await waitFor(
    async () => (await ok(ux, "job.show", { id: "a" })).status === "active",
    "a active",
  );
});

test("ux:UX-board-menu-02 Labels… edits the labels and Chat about this puts the card in the chat box", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page } = ux;
  await ok(ux, "job.create", { id: "a", title: "Job a" });
  await page.goto(`${ux.baseUrl}/#/board`);
  await page.reload();
  const tile = page.locator('[data-card="job:a"]');
  await tile.waitFor();

  await tile.getByRole("button", { name: "Actions for a" }).click();
  await page.getByRole("menuitem", { name: "Labels…" }).click();
  const dialog = page.getByRole("dialog", { name: "Labels of a" });
  // A write that meets a newer revision redraws the editor: add again.
  await waitFor(async () => {
    if ((await ok(ux, "job.show", { id: "a" })).labels.includes("urgent")) {
      return true;
    }
    const add = dialog.getByRole("combobox", { name: "Add label" });
    await add.fill("urgent");
    await add.press("Enter");
    return false;
  }, "the label saved");
  await dialog.getByRole("button", { name: "Remove label urgent" }).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });

  await tile.getByRole("button", { name: "Actions for a" }).click();
  await page.getByRole("menuitem", { name: "Chat about this" }).click();
  const box = page.getByRole("textbox", { name: "Message the orchestrator" });
  await box.waitFor();
  assert.match(await box.inputValue(), /^About job:a \(Job a\): $/);
});

/**
 * Opens the card menu of job `a` and starts a run of `mode` through its item;
 * the handlers record the calls. Returns the page and the calls.
 * @param {import("node:test").TestContext} t
 * @param {{ failSession?: boolean, failOnce?: boolean, sessions?: any[], handlers?: Record<string, any> }} [options]
 */
async function menuRunPage(t, options = {}) {
  /** @type {{ name: string, args: any }[]} */
  const calls = [];
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "run.create": async (/** @type {any} */ args) => {
          calls.push({ name: "run.create", args });
          return {
            job: args.job,
            run: "7",
            status: "planned",
            tier: "default",
            mode: args.mode,
            session: null,
            parent: null,
            created: "2026-01-01T08:00:00Z",
            started: null,
            ended: null,
          };
        },
        "session.list": async () => ({
          items: options.sessions ?? [],
          next: null,
        }),
        ...options.handlers,
        "session.start": async (/** @type {any} */ args) => {
          calls.push({ name: "session.start", args });
          if (options.failSession) throw new Error("host is down");
          if (
            options.failOnce &&
            calls.filter((c) => c.name === "session.start").length === 1
          ) {
            throw Object.assign(
              new Error("The placement is the orchestrator's folder."),
              { code: "invalid" },
            );
          }
          return { session: { id: "01JQ8M4RXT2M8B5K7Q3W1Z6Y0D" } };
        },
      },
    },
  });
  if (!ux) return null;
  await ok(ux, "job.create", { id: "a", title: "Job a" });
  await ux.page.setViewportSize({ width: 2200, height: 900 });
  await ux.page.goto(`${ux.baseUrl}/#/board`);
  await ux.page.reload();
  const tile = ux.page.locator('[data-card="job:a"]');
  await tile.waitFor();
  await tile.getByRole("button", { name: "Actions for a" }).click();
  return { ux, calls };
}

test("ux:UX-board-menu-03 Start interactive run… needs a brief, then calls run.create with mode interactive and session.start", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const made = await menuRunPage(t);
  if (!made) return;
  const { ux, calls } = made;
  const { page } = ux;
  await page
    .getByRole("menu", { name: "Actions for a" })
    .getByRole("menuitem", { name: "Start interactive run…" })
    .click();
  const dialog = page.getByRole("dialog", { name: /Start interactive run/ });
  const start = dialog.getByRole("button", { name: "Start run" });
  await start.waitFor();
  assert.equal(await start.isDisabled(), true);
  await dialog.getByRole("textbox").fill("Look at the extra requirements");
  assert.equal(await start.isDisabled(), false);
  await start.click();
  await waitFor(() => calls.length === 2, "run.create and session.start");
  assert.deepEqual(calls, [
    {
      name: "run.create",
      args: {
        job: "a",
        mode: "interactive",
        brief: "Look at the extra requirements",
      },
    },
    { name: "session.start", args: { role: "worker", job: "a", run: "7" } },
  ]);
  await dialog.waitFor({ state: "detached" });
});

test("ux:UX-board-menu-04 Start yolo session… warns about the outbox, allows an empty brief and sends none", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const made = await menuRunPage(t);
  if (!made) return;
  const { ux, calls } = made;
  const { page } = ux;
  await page
    .getByRole("menu", { name: "Actions for a" })
    .getByRole("menuitem", { name: "Start yolo session…" })
    .click();
  const dialog = page.getByRole("dialog", { name: /Start yolo session/ });
  await dialog.getByText(/bypasses the outbox/).waitFor();
  await dialog.getByRole("button", { name: "Start session" }).click();
  await waitFor(() => calls.length === 2, "run.create and session.start");
  assert.deepEqual(calls, [
    { name: "run.create", args: { job: "a", mode: "yolo" } },
    { name: "session.start", args: { role: "worker", job: "a", run: "7" } },
  ]);
});

test("ux:UX-board-menu-05 a failed session.start keeps the dialog open and shows the failure", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const made = await menuRunPage(t, { failSession: true });
  if (!made) return;
  const { ux, calls } = made;
  const { page } = ux;
  await page
    .getByRole("menu", { name: "Actions for a" })
    .getByRole("menuitem", { name: "Start yolo session…" })
    .click();
  const dialog = page.getByRole("dialog", { name: /Start yolo session/ });
  await dialog.getByRole("button", { name: "Start session" }).click();
  await waitFor(() => calls.length === 2, "run.create and session.start");
  await page.getByTestId("toasts").getByText(/./).first().waitFor();
  assert.equal(await dialog.count(), 1);
  assert.equal(
    await dialog.getByRole("button", { name: "Start session" }).isEnabled(),
    true,
  );
});

test("ux:UX-board-menu-06 Where sends the chosen placement and lists the job's worktrees", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const made = await menuRunPage(t, {
    sessions: [
      { id: "1", host_ref: { worktree: "/w/one" } },
      { id: "2", host_ref: { worktree: "/w/two" } },
    ],
  });
  if (!made) return;
  const { ux, calls } = made;
  const { page } = ux;
  await page
    .getByRole("menu", { name: "Actions for a" })
    .getByRole("menuitem", { name: "Start yolo session…" })
    .click();
  const dialog = page.getByRole("dialog", { name: /Start yolo session/ });
  const start = dialog.getByRole("button", { name: "Start session" });
  assert.equal(await dialog.getByRole("radio").count(), 4);
  assert.equal(
    await dialog.getByRole("radio", { name: "Default folder" }).isChecked(),
    true,
  );

  await dialog.getByRole("radio", { name: "Existing worktree" }).check();
  const known = dialog.getByRole("combobox", { name: "Worktree" });
  await waitFor(
    async () => (await known.locator("option").count()) === 3,
    "worktrees listed",
  );
  assert.deepEqual(await known.locator("option").allTextContents(), [
    "/w/one",
    "/w/two",
    "Other path…",
  ]);

  await dialog.getByRole("radio", { name: "New worktree" }).check();
  assert.equal(await start.isDisabled(), true);
  await dialog
    .getByRole("textbox", { name: "Repository path" })
    .fill("/src/app");
  assert.equal(
    await dialog.getByRole("textbox", { name: "Branch" }).inputValue(),
    "iter/a-yolo",
  );
  assert.equal(
    await dialog.getByRole("textbox", { name: "Base" }).inputValue(),
    "origin/main",
  );
  assert.equal(await start.isDisabled(), false);
  await start.click();
  await waitFor(() => calls.length === 2, "run.create and session.start");
  assert.deepEqual(calls[1], {
    name: "session.start",
    args: {
      role: "worker",
      job: "a",
      run: "7",
      placement: {
        kind: "new_worktree",
        repo: "/src/app",
        branch: "iter/a-yolo",
        base: "origin/main",
      },
    },
  });
});

test("ux:UX-board-menu-07 a refused placement shows in the dialog and Start retries without a second run", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const made = await menuRunPage(t, { failOnce: true });
  if (!made) return;
  const { ux, calls } = made;
  const { page } = ux;
  await page
    .getByRole("menu", { name: "Actions for a" })
    .getByRole("menuitem", { name: "Start yolo session…" })
    .click();
  const dialog = page.getByRole("dialog", { name: /Start yolo session/ });
  const start = dialog.getByRole("button", { name: "Start session" });
  await dialog.getByRole("radio", { name: "Folder", exact: true }).check();
  await dialog.getByRole("textbox", { name: "Folder path" }).fill("/orch");
  await start.click();
  await dialog
    .getByRole("alert")
    .getByText(/orchestrator's folder/)
    .waitFor();
  await dialog.getByRole("textbox", { name: "Folder path" }).fill("/other");
  await start.click();
  await dialog.waitFor({ state: "detached" });
  assert.deepEqual(
    calls.map((c) => c.name),
    ["run.create", "session.start", "session.start"],
  );
  assert.equal(calls[2].args.placement.path, "/other");
});

test("iter:HOST-OPTIONS-8 the start dialog offers the host's own options and passes the choice on", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const made = await menuRunPage(t, {
    handlers: {
      "host.status": async () => ({
        host: "host-fake",
        name: "Fake",
        state: "ready",
        capabilities: {
          spawn: "cli",
          wake: "none",
          completion_push: false,
          focus: "none",
          whoami_env: [],
        },
        start_options: [
          {
            id: "planet",
            label: "Open on",
            choices: [
              { id: "mars", label: "Mars" },
              { id: "venus", label: "Venus" },
            ],
            default: "mars",
            value: "mars",
            from: "host",
          },
        ],
      }),
    },
  });
  if (!made) return;
  const { page } = made.ux;
  await page
    .getByRole("menu", { name: "Actions for a" })
    .getByRole("menuitem", { name: "Start yolo session…" })
    .click();
  const dialog = page.getByRole("dialog", { name: /Start yolo session/ });
  await dialog.getByText("In Fake").click();
  await dialog.getByLabel("Open on").selectOption("venus");
  await dialog.getByRole("button", { name: "Start session" }).click();
  await waitFor(() => made.calls.length === 2, "run.create, session.start");
  assert.deepEqual(made.calls[1].args.options, { planet: "venus" });
});

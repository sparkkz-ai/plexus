// The contribution acceptance scenarios (ux/contributions.md section 4,
// UX-contributions-01 to 07, plan DB-10), run by `npm run test:ux` through
// the DB-0 harness. `board.show` is a test handler that lists the
// contributions, and the test serves each `/ext/` module itself.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { validateManifest } from "../../../src/core/packages/index.js";
import {
  PLEXUS_VERSION,
  setup,
  writeFiles,
} from "../../core/packages/helpers.js";
import { waitFor } from "../../core/server/harness.js";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

const require = createRequire(import.meta.url);
/** @type {{ commands: { name: string, effect: string }[] }} */
const REGISTRY = require("../../../src/core/registry/registry.json");

const UPDATED = "2027-03-03T10:00:00+00:00";
const PKG = "team-pack";
const ACTION_ID = "01JQ9D0000000000000000000A";

/**
 * A card model.
 * @param {string} id
 * @param {Record<string, any>} [extra]
 */
const card = (id, extra = {}) => ({
  kind: "job:task",
  id: `job:${id}`,
  title: `Job ${id}`,
  tile: "",
  status: "todo",
  outcome: null,
  waiting_on: null,
  labels: [],
  refs: [],
  pending: false,
  attention: null,
  rank: null,
  ext: {},
  updated: UPDATED,
  ...extra,
});

/**
 * A `cardRenderer` entry as `board.show` lists it.
 * @param {string} kind
 * @param {string} module
 */
const renderer = (kind, module) => ({
  type: "cardRenderer",
  kind,
  module,
  package: PKG,
  url: `/ext/${PKG}/${module}`,
});

/**
 * An `action` entry as `board.show` lists it.
 * @param {Record<string, any>} fields
 */
const action = (fields) => ({ type: "action", package: PKG, ...fields });

/** The Re-review example of section 3.1. */
const REREVIEW = action({
  kind: "review",
  label: "Re-review",
  command: "run.create",
  params: {
    job: { $from: "/id" },
    brief: { $ask: "What should the reviewer look at?", multiline: true },
  },
  confirm: false,
});

/**
 * A `job.show` result for a job of `type`.
 * @param {string} id
 * @param {string} type
 * @param {any[]} [runs]
 */
const jobShow = (id, type, runs = []) => ({
  id,
  type,
  status: "todo",
  outcome: null,
  title: `Job ${id}`,
  labels: [],
  refs: [],
  waiting_on: null,
  rank: "a0V",
  created: UPDATED,
  updated: UPDATED,
  pending: 0,
  archived: false,
  rev: "7",
  fields: {},
  ext: {},
  sections: {
    Summary: "Core summary text.",
    "Where I am": "",
    "Next steps": "",
  },
  charter: null,
  notes: [],
  runs,
  sessions: [],
});

/**
 * Opens the board with these cards and contributions; `modules` maps a
 * module path under `ui/` to its source, served at `/ext/<package>/<path>`.
 * @param {import("node:test").TestContext} t
 * @param {{ cards: any[], contributions: any[], modules?: Record<string, string>, handlers?: Record<string, any> }} o
 */
async function openBoard(t, o) {
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "board.show": async () => ({
          rev: 1,
          columns: [
            { id: "todo", title: "To do", kind: "status", cards: o.cards },
          ],
          needs_you: [],
          backup: { last: null, warn: false },
          storage: { total: 0, warn: false },
          contributions: o.contributions,
        }),
        ...o.handlers,
      },
    },
  });
  if (!ux) return null;
  const { page, baseUrl } = ux;
  /** @type {string[]} */
  const errors = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.route(`${baseUrl}/ext/**`, (route) => {
    const rel = new URL(route.request().url()).pathname.slice(
      `/ext/${PKG}/`.length,
    );
    const body = o.modules?.[rel];
    return body === undefined
      ? route.fulfill({ status: 404, body: "Not found" })
      : route.fulfill({ contentType: "text/javascript", body });
  });
  // A fresh document, so the modules load through the route.
  await page.goto("about:blank");
  await page.goto(`${baseUrl}/#/board`);
  return { ...ux, errors };
}

/**
 * Collects the bodies of the page's calls to one command.
 * @param {import("@playwright/test").Page} page
 * @param {string} name
 */
function calls(page, name) {
  /** @type {any[]} */
  const seen = [];
  page.on("request", (req) => {
    if (req.url().endsWith(`/api/cmd/${name}`)) {
      seen.push(JSON.parse(req.postData() ?? "{}"));
    }
  });
  return seen;
}

test("ux:UX-contributions-01 a renderer module that fails to import leaves core tiles, and Settings > Plugins names the module, package and message", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openBoard(t, {
    cards: [card("pr-418", { kind: "job:review" }), card("other")],
    contributions: [
      renderer("review", "ui/broken.js"),
      renderer("task", "ui/missing.js"),
    ],
    modules: { "ui/broken.js": "export function tile( {" },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  const tile = page.locator('[data-card="job:pr-418"]');
  await tile.locator(".px-tile-title").waitFor();
  assert.equal(
    await tile.locator(".px-tile-title").textContent(),
    "Job pr-418",
  );
  assert.equal(await tile.locator(".px-tile-error").count(), 0);
  await page.locator('[data-card="job:other"] .px-tile-title').waitFor();

  await page.goto(`${baseUrl}/#/settings/plugins`);
  const lines = page.locator("[data-renderer-error]");
  await waitFor(async () => (await lines.count()) === 2, "both failures");
  const texts = await lines.allTextContents();
  assert.ok(
    texts.some((x) =>
      /^Renderer ui\/broken\.js from team-pack failed to load: .+/.test(x),
    ),
    texts.join("\n"),
  );
  assert.ok(
    texts.some((x) =>
      /^Renderer ui\/missing\.js from team-pack failed to load: .+/.test(x),
    ),
    texts.join("\n"),
  );
  assert.ok(ux.errors.some((e) => e.includes("ui/broken.js")));
});

test("ux:UX-contributions-02 a tile that throws, returns a non-Node or takes over 50 ms gets the core tile with the ⚠ marker", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openBoard(t, {
    cards: [
      card("throws", { kind: "job:a" }),
      card("string", { kind: "job:b" }),
      card("slow", { kind: "job:c" }),
      card("fine", { kind: "job:d" }),
    ],
    contributions: [
      renderer("a", "ui/a.js"),
      renderer("b", "ui/b.js"),
      renderer("c", "ui/c.js"),
      renderer("d", "ui/d.js"),
    ],
    modules: {
      "ui/a.js": 'export function tile() { throw new Error("boom"); }',
      "ui/b.js": 'export function tile() { return "<b>text</b>"; }',
      "ui/c.js": [
        "export function tile(model, ui) {",
        "  const end = performance.now() + 120;",
        "  while (performance.now() < end) {}",
        '  return ui.h("span", { class: "pkg-slow" }, model.title);',
        "}",
      ].join("\n"),
      "ui/d.js":
        'export function tile(model, ui) { return ui.h("span", { class: "pkg-fine" }, model.title); }',
    },
  });
  if (!ux) return;
  const { page } = ux;
  await page.locator('[data-card="job:fine"] .pkg-fine').waitFor();
  for (const id of ["throws", "string", "slow"]) {
    const tile = page.locator(`[data-card="job:${id}"]`);
    const marker = tile.locator(".px-tile-error");
    await marker.waitFor();
    assert.equal(await marker.textContent(), "⚠");
    assert.match(
      String(await marker.getAttribute("title")),
      /^Renderer error: .+/,
    );
    assert.equal(
      await tile.locator(".px-tile-title").textContent(),
      `Job ${id}`,
    );
  }
  assert.equal(
    await page.locator('[data-card="job:slow"] .pkg-slow').count(),
    0,
  );
  assert.equal(
    await page.locator('[data-card="job:fine"] .px-tile-error').count(),
    0,
  );
});

test("ux:UX-contributions-03 the ui argument has only h, token and link, and ui.h refuses attributes starting with on", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openBoard(t, {
    cards: [card("pr-418", { kind: "job:review" })],
    contributions: [renderer("review", "ui/review.js")],
    modules: {
      "ui/review.js": [
        "export function tile(model, ui) {",
        '  return ui.h("div", {',
        '    class: "pkg-tile",',
        '    "data-keys": Object.keys(ui).sort().join(","),',
        '    "data-token": ui.token("info"),',
        '    onclick: "window.pwned = 1",',
        '    ONMOUSEOVER: "window.pwned = 2",',
        '    title: "kept",',
        '  }, "<b>not bold</b>", ui.link({ system: "github", kind: "pr", id: "example-org/app#418" }));',
        "}",
      ].join("\n"),
    },
  });
  if (!ux) return;
  const { page } = ux;
  const el = page.locator('[data-card="job:pr-418"] .pkg-tile');
  await el.waitFor();
  assert.equal(await el.getAttribute("data-keys"), "h,link,token");
  assert.equal(await el.getAttribute("data-token"), "var(--px-info)");
  assert.equal(await el.getAttribute("onclick"), null);
  assert.equal(await el.getAttribute("onmouseover"), null);
  assert.equal(await el.getAttribute("title"), "kept");
  assert.equal(await el.locator("b").count(), 0);
  assert.match(
    String(await el.textContent()),
    /^<b>not bold<\/b>example-org\/app#418$/,
  );
  await el.hover();
  await el.click();
  assert.equal(
    await page.evaluate(() => /** @type {any} */ (window).pwned),
    undefined,
  );
});

test("ux:UX-contributions-04 a renderer for action:github replaces the tile only; the approval view is the core's", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openBoard(t, {
    cards: [
      card("x", {
        kind: "action:github/pr.create",
        id: `action:${ACTION_ID}`,
        title: "Open the PR",
      }),
    ],
    contributions: [renderer("action:github", "ui/action.js")],
    modules: {
      "ui/action.js": [
        'export const tile = (model, ui) => ui.h("span", { class: "pkg-action-tile" }, "PKG " + model.title);',
        'export const popup = (model, ui) => ui.h("span", { class: "pkg-action-popup" }, "PKG popup");',
      ].join("\n"),
    },
    handlers: {
      "outbox.show": async () => ({
        id: ACTION_ID,
        job: null,
        integration: "github",
        action: "pr.create",
        target: { repo: "example-org/app", head: "f", base: "main" },
        content: "Core content.",
        canonical: "{}",
        content_sha256: "0".repeat(64),
        summary: "Open the PR",
        state: "submitted",
        policy: "ask",
        chat_approval: false,
        preview: null,
        awaiting: "user",
        approval: null,
        rejection: null,
        result: null,
        error: null,
        drafted_by: { credential: "agent", session: null },
        review_session: null,
        created: UPDATED,
        updated: UPDATED,
        rev: "1",
      }),
    },
  });
  if (!ux) return;
  const { page } = ux;
  const tile = page.locator(`[data-card="action:${ACTION_ID}"]`);
  await tile.locator(".pkg-action-tile").waitFor();
  assert.equal(
    await tile.locator(".pkg-action-tile").textContent(),
    "PKG Open the PR",
  );

  await tile.locator(".px-tile").click();
  await page.waitForURL(new RegExp(`#/action/${ACTION_ID}$`));
  const view = page.locator(`[data-approval="${ACTION_ID}"]`);
  await view.waitFor({ timeout: 10000 });
  assert.equal(await page.locator(".pkg-action-popup").count(), 0);
  // The tile stays on the board behind the popup; the popup has none.
  assert.equal(await view.locator(".pkg-action-tile").count(), 0);
  await view.getByRole("button", { name: "Reject", exact: true }).waitFor();
});

test("ux:UX-contributions-05 an action whose $from pointer resolves to nothing is disabled with Not available for this card", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openBoard(t, {
    cards: [card("pr-418", { kind: "job:review" })],
    contributions: [
      action({
        kind: "review",
        label: "Summarise",
        command: "run.create",
        params: {
          job: { $from: "/id" },
          brief: { $from: "/ext/integration-github/review_summary" },
        },
      }),
      REREVIEW,
    ],
    handlers: { "job.show": async () => jobShow("pr-418", "review") },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  const tile = page.locator('[data-card="job:pr-418"]');
  await tile.getByRole("button", { name: "Actions for pr-418" }).click();
  const menu = page.getByRole("menu");
  const off = menu.getByRole("menuitem", { name: "Summarise" });
  await off.waitFor();
  assert.equal(await off.isDisabled(), true);
  assert.equal(await off.getAttribute("title"), "Not available for this card");
  assert.equal(
    await menu.getByRole("menuitem", { name: "Re-review" }).isDisabled(),
    false,
  );
  // The Start run group, the Labels group and the contributed group.
  assert.equal(await menu.getByRole("separator").count(), 2);
  await page.keyboard.press("Escape");

  await page.goto(`${baseUrl}/#/card/job:pr-418`);
  const row = page.getByTestId("popup").locator(".px-card-actions");
  const button = row.getByRole("button", { name: "Summarise" });
  await button.waitFor();
  assert.equal(await button.isDisabled(), true);
  assert.equal(
    await button.getAttribute("title"),
    "Not available for this card",
  );
  // After the core actions.
  const labels = await row.getByRole("button").allTextContents();
  assert.ok(labels.indexOf("Summarise") > labels.indexOf("Done"));
});

test("ux:UX-contributions-06 package.add installs a package whose action binds a user, review, outward or client command, with that action disabled, and the page does not offer it", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const s = await setup(t);
  for (const effect of ["user", "review", "outward", "client"]) {
    const command =
      REGISTRY.commands.find((c) => c.effect === effect)?.name ??
      "outward.example";
    const id = `m10-${effect}`;
    const dir = path.join(s.rootDir, id);
    await writeFiles(dir, {
      "plexus-extension.yaml": [
        `id: ${id}`,
        "version: 1.0.0",
        "requires:",
        '  plexus: ">=0.1.0"',
        "dashboard:",
        "  - type: action",
        "    kind: review",
        "    label: Bad",
        `    command: ${command}`,
        "",
      ].join("\n"),
    });
    const res = await validateManifest(dir, { plexusVersion: PLEXUS_VERSION });
    const plan = s.commands["package.inspect"]({ source: dir });
    if (!command.includes(".")) {
      // Client commands (`init`, `start`, ...) have one-word names, which
      // the manifest's command pattern refuses (M1): no install at all.
      assert.equal(res.ok, false, `${effect}: ${command} is refused`);
      await assert.rejects(plan, { code: "invalid" });
      continue;
    }
    const problem = res.problems.find((p) => p.rule === "M10");
    assert.ok(problem, `${effect}: ${command} is refused`);
    assert.equal(problem.field, "/dashboard/0");
    assert.equal(problem.disabled, true);
    const added = await s.commands["package.add"]({
      source: dir,
      confirm: (await plan).plan_sha256,
    });
    assert.equal(added.id, id);
    await fs.access(path.join(s.packagesDir, id));
  }

  const ux = await openBoard(t, {
    cards: [card("pr-418", { kind: "job:review" })],
    contributions: [
      action({
        kind: "review",
        label: "Bad",
        command: "secret.set",
        disabled: true,
      }),
      REREVIEW,
    ],
  });
  if (!ux) return;
  const { page } = ux;
  await page
    .locator('[data-card="job:pr-418"]')
    .getByRole("button", { name: "Actions for pr-418" })
    .click();
  const menu = page.getByRole("menu");
  await menu.getByRole("menuitem", { name: "Re-review" }).waitFor();
  assert.equal(await menu.getByRole("menuitem", { name: "Bad" }).count(), 0);
});

test("ux:UX-contributions-07 the Re-review example asks for the text and calls run.create with job from the card id", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {any[]} */
  const created = [];
  const ux = await openBoard(t, {
    cards: [card("pr-418", { kind: "job:review" })],
    contributions: [REREVIEW],
    handlers: {
      "job.show": async () => jobShow("pr-418", "review"),
      "run.create": async (/** @type {any} */ input) => {
        created.push(input);
        return { job: input.job, run: "1", status: "queued" };
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.locator('[data-card="job:pr-418"] .px-tile-title').waitFor();
  await page.goto(`${baseUrl}/#/card/job:pr-418`);
  const popup = page.getByTestId("popup");
  await popup.getByRole("button", { name: "Re-review" }).click();
  const box = page.getByLabel("What should the reviewer look at?");
  await box.waitFor();
  assert.equal(await box.evaluate((el) => el.tagName), "TEXTAREA");
  await box.fill("Check the retry logic");
  await page.getByRole("dialog").getByRole("button", { name: "Run" }).click();
  await waitFor(async () => created.length === 1, "run.create");
  assert.deepEqual(created[0], {
    job: "pr-418",
    brief: "Check the retry logic",
  });
});

test("plan:DB-10-6 confirm asks Run <label>? first; Cancel sends nothing; the result message and a usage refusal are toasts", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  let refuse = false;
  const ux = await openBoard(t, {
    cards: [card("pr-418", { kind: "job:review" })],
    contributions: [
      action({
        kind: "job:review",
        label: "Wait for author",
        command: "job.move",
        params: {
          id: { $from: "/id" },
          status: "waiting",
          waiting_on: "PR author",
        },
        confirm: true,
      }),
    ],
    handlers: {
      "job.move": async () => {
        if (refuse) {
          const { CommandError } = await import(
            "../../../src/core/registry/errors.js"
          );
          throw new CommandError("usage", "brief is required");
        }
        return { message: "Moved pr-418 to waiting" };
      },
    },
  });
  if (!ux) return;
  const { page } = ux;
  const sent = calls(page, "job.move");
  const open = async () => {
    await page
      .locator('[data-card="job:pr-418"]')
      .getByRole("button", { name: "Actions for pr-418" })
      .click();
    await page.getByRole("menuitem", { name: "Wait for author" }).click();
    await page.getByRole("heading", { name: "Run Wait for author?" }).waitFor();
  };
  await open();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Cancel" })
    .click();
  await open();
  await page.getByRole("dialog").getByRole("button", { name: "Run" }).click();
  const toasts = page.getByTestId("toasts").locator("[data-toast]");
  await toasts.getByText("Moved pr-418 to waiting").waitFor();
  assert.deepEqual(sent, [
    { id: "pr-418", status: "waiting", waiting_on: "PR author" },
  ]);

  refuse = true;
  await open();
  await page.getByRole("dialog").getByRole("button", { name: "Run" }).click();
  await toasts
    .getByText("This action is missing an argument; tell the package author.")
    .waitFor();
});

test("plan:DB-10-7 a popup renderer replaces the body below the header and action row; Runs stays core; a ref: chip renderer replaces that chip", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openBoard(t, {
    cards: [
      card("pr-418", {
        kind: "job:review",
        refs: [
          {
            system: "github",
            kind: "pr",
            id: "example-org/app#418",
            role: "primary",
          },
          { system: "jira", kind: "issue", id: "BF-1", role: null },
        ],
      }),
    ],
    contributions: [
      renderer("review", "ui/review.js"),
      renderer("ref:github/pr", "ui/pr-chip.js"),
    ],
    modules: {
      "ui/review.js":
        'export const popup = (model, ui) => ui.h("p", { class: "pkg-popup" }, "PKG " + model.title);',
      "ui/pr-chip.js":
        'export const chip = (model, ui) => ui.h("span", { class: "pkg-chip" }, "PR " + model.refs.length + " " + model.refs[0].id);',
    },
    handlers: {
      "job.show": async () =>
        jobShow("pr-418", "review", [
          {
            job: "pr-418",
            run: "3",
            status: "done",
            tier: "default",
            session: null,
            parent: null,
            created: UPDATED,
            started: UPDATED,
            ended: UPDATED,
          },
        ]),
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  const tile = page.locator('[data-card="job:pr-418"]');
  await tile.locator(".pkg-chip").waitFor();
  assert.equal(
    await tile.locator(".pkg-chip").textContent(),
    "PR 1 example-org/app#418",
  );
  assert.ok(
    (await tile.locator(".px-chip").allTextContents()).includes("BF-1"),
  );

  await page.goto(`${baseUrl}/#/card/job:pr-418`);
  const popup = page.getByTestId("popup");
  await popup.locator(".pkg-popup").waitFor();
  assert.equal(
    await popup.locator(".pkg-popup").textContent(),
    "PKG Job pr-418",
  );
  await popup.getByRole("button", { name: "Done" }).waitFor();
  assert.equal(await popup.getByText("Core summary text.").count(), 0);
  await popup.getByRole("heading", { name: /^Runs/ }).waitFor();
});

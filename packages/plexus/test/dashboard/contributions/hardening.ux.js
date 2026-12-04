// Contribution hardening (plan FU-26, from review:DB-10#1 notes 2, 3, 4, 5
// and 7), run by `npm run test:ux` through the DB-0 harness. `board.show` is
// a test handler, and the test serves each `/ext/` module itself.

import assert from "node:assert/strict";
import test from "node:test";
import { waitFor } from "../../core/server/harness.js";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

const UPDATED = "2027-03-03T10:00:00+00:00";
const PKG = "team-pack";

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
 * @param {string} [url]
 */
const renderer = (kind, module, url = `/ext/${PKG}/${module}`) => ({
  type: "cardRenderer",
  kind,
  module,
  package: PKG,
  url,
});

/**
 * Opens the board. `contributions` gives the list for the n-th
 * `board.show` call (from 1); `modules` maps a path under `/ext/<package>/`
 * to its source.
 * @param {import("node:test").TestContext} t
 * @param {{ cards: any[], contributions: (n: number) => any[], modules: Record<string, string> }} o
 */
async function openBoard(t, o) {
  let n = 0;
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "board.show": async () => {
          n += 1;
          return {
            rev: n,
            columns: [
              { id: "todo", title: "To do", kind: "status", cards: o.cards },
            ],
            needs_you: [],
            backup: { last: null, warn: false },
            storage: { total: 0, warn: false },
            contributions: o.contributions(n),
          };
        },
      },
    },
  });
  if (!ux) return null;
  const { page, baseUrl } = ux;
  /** @type {string[]} */
  const fetched = [];
  await page.route(`${baseUrl}/ext/**`, (route) => {
    const rel = new URL(route.request().url()).pathname.slice("/ext/".length);
    fetched.push(rel);
    const body = o.modules[rel];
    return body === undefined
      ? route.fulfill({ status: 404, body: "Not found" })
      : route.fulfill({ contentType: "text/javascript", body });
  });
  // A fresh document, so the modules load through the route.
  await page.goto("about:blank");
  await page.goto(`${baseUrl}/#/board`);
  return { ...ux, fetched, calls: () => n };
}

const MARK = (/** @type {string} */ cls) =>
  `export const tile = (model, ui) => ui.h("span", { class: "${cls}" }, model.title);`;

test("plan:FU-26-1 a renderer is imported only when its url is /ext/<package>/<module>", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openBoard(t, {
    cards: [
      card("good", { kind: "job:good" }),
      card("odd", { kind: "job:odd" }),
    ],
    contributions: () => [
      renderer("odd", "ui/odd.js", `/ext/other-pack/ui/odd.js`),
      renderer("good", "ui/good.js"),
    ],
    modules: {
      [`${PKG}/ui/good.js`]: MARK("pkg-good"),
      "other-pack/ui/odd.js": MARK("pkg-odd"),
      [`${PKG}/ui/odd.js`]: MARK("pkg-odd"),
    },
  });
  if (!ux) return;
  const { page } = ux;
  await page.locator('[data-card="job:good"] .pkg-good').waitFor();
  const odd = page.locator('[data-card="job:odd"]');
  await odd.locator(".px-tile-title").waitFor();
  assert.equal(await odd.locator(".pkg-odd").count(), 0);
  assert.deepEqual(ux.fetched, [`${PKG}/ui/good.js`]);
});

test("plan:FU-26-2 ui.link gives an anchor only for http and https URLs, else a plain span", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openBoard(t, {
    cards: [card("links", { kind: "job:links" })],
    contributions: () => [renderer("links", "ui/links.js")],
    modules: {
      [`${PKG}/ui/links.js`]: [
        "export function tile(model, ui) {",
        '  return ui.h("div", { class: "pkg-links" },',
        '    ui.link({ id: "a", url: "https://example.com/a" }),',
        '    ui.link({ id: "b", url: "HTTP://example.com/b" }),',
        '    ui.link({ id: "c", url: "javascript:window.pwned=1" }),',
        '    ui.link({ id: "d", url: " javascript:window.pwned=2" }),',
        '    ui.link({ id: "e", url: "data:text/html,hi" }),',
        '    ui.link({ id: "f", url: "/relative" }),',
        "  );",
        "}",
      ].join("\n"),
    },
  });
  if (!ux) return;
  const { page } = ux;
  const el = page.locator('[data-card="job:links"] .pkg-links');
  await el.waitFor();
  const parts = await el.evaluate((node) =>
    [...node.children].map((c) => [
      c.tagName,
      c.textContent,
      c.getAttribute("href"),
    ]),
  );
  assert.deepEqual(parts, [
    ["A", "a", "https://example.com/a"],
    ["A", "b", "HTTP://example.com/b"],
    ["SPAN", "c", null],
    ["SPAN", "d", null],
    ["SPAN", "e", null],
    ["SPAN", "f", null],
  ]);
});

test("plan:FU-26-3 a $from action that is not available is not a write control, so the offline toggle cannot enable it", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openBoard(t, {
    cards: [card("pr-418", { kind: "job:review" })],
    contributions: () => [
      {
        type: "action",
        package: PKG,
        kind: "review",
        label: "Summarise",
        command: "run.create",
        params: { brief: { $from: "/ext/integration-github/summary" } },
      },
      {
        type: "action",
        package: PKG,
        kind: "review",
        label: "Re-run",
        command: "run.create",
        params: { job: { $from: "/id" } },
      },
    ],
    modules: {},
  });
  if (!ux) return;
  const { page } = ux;
  await page
    .locator('[data-card="job:pr-418"]')
    .getByRole("button", { name: "Actions for pr-418" })
    .click();
  const menu = page.getByRole("menu");
  const off = menu.getByRole("menuitem", { name: "Summarise" });
  await off.waitFor();
  assert.equal(await off.isDisabled(), true);
  assert.equal(await off.getAttribute("data-px-write"), null);
  const on = menu.getByRole("menuitem", { name: "Re-run" });
  assert.equal(await on.getAttribute("data-px-write"), "");
});

test("plan:FU-26-4 a failing chip renderer gives the core chip with the same ⚠ marker as a failing popup", {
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
        ],
      }),
    ],
    contributions: () => [renderer("ref:github/pr", "ui/chip.js")],
    modules: {
      [`${PKG}/ui/chip.js`]:
        'export function chip() { throw new Error("chip boom"); }',
    },
  });
  if (!ux) return;
  const { page } = ux;
  const tile = page.locator('[data-card="job:pr-418"]');
  const marker = tile.locator(".px-tile-chips .px-tile-error");
  await marker.waitFor();
  assert.equal(await marker.textContent(), "⚠");
  assert.equal(await marker.getAttribute("title"), "Renderer error: chip boom");
  assert.ok(
    (await tile.locator(".px-chip").allTextContents()).includes(
      "example-org/app#418",
    ),
  );
  // The marker follows the chip it belongs to.
  assert.equal(
    await marker.evaluate((el) => el.previousElementSibling?.textContent),
    "example-org/app#418",
  );
});

test("plan:FU-26-5 a renderer that the next board no longer lists is dropped", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  let listed = true;
  const ux = await openBoard(t, {
    cards: [card("pr-418", { kind: "job:review" })],
    contributions: () => (listed ? [renderer("review", "ui/review.js")] : []),
    modules: { [`${PKG}/ui/review.js`]: MARK("pkg-review") },
  });
  if (!ux) return;
  const { page } = ux;
  const tile = page.locator('[data-card="job:pr-418"]');
  await tile.locator(".pkg-review").waitFor();

  listed = false;
  const before = ux.calls();
  // The shell fetches the open screen again when the page becomes visible.
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await waitFor(() => ux.calls() > before, "the next board.show");
  await tile.locator(".px-tile-title").waitFor();
  assert.equal(await tile.locator(".pkg-review").count(), 0);
  assert.equal(
    await tile.locator(".px-tile-title").textContent(),
    "Job pr-418",
  );
});

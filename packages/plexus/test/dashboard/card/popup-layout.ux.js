// The card popup's layout (ux/board.md section 3.2, UX-board-popup-08 to
// 11): the at-a-glance part and the part order, collapsed parts and the
// remembered choice, the width control, and long lists. Run by
// `npm run test:ux` through the DB-0 harness.

import assert from "node:assert/strict";
import test from "node:test";
import { openPairedPage, openPart, UX_TIMEOUT_MS } from "../harness/index.js";

const UPDATED = "2027-03-03T10:00:00+00:00";

/**
 * A `job.show` result.
 * @param {string} id
 * @param {Record<string, any>} [extra]
 */
const job = (id, extra = {}) => ({
  id,
  type: "task",
  status: "active",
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
  charter: "Run the build work.",
  notes: [],
  note: null,
  runs: [],
  sessions: [],
  sections: {
    Card: "PR open; waiting for CI",
    Summary:
      "Move the build to Node 22.\nStatus: CI image rebuilt\nNext: rerun the build",
    "Where I am": "Tests pass.",
    "Next steps": "- Rerun CI",
    Decisions: "- 2027-03-02 Use the LTS image",
    Log: "- 2027-03-02 09:14 created",
  },
  ...extra,
});

/** @param {number} n */
const runs = (n) =>
  Array.from({ length: n }, (_, i) => ({
    job: "big",
    run: String(n - i),
    status: "done",
    tier: "default",
    mode: "standard",
    session: null,
    parent: null,
    created: UPDATED,
    started: UPDATED,
    ended: UPDATED,
  }));

/**
 * The popup's part names in page order.
 * @param {import("@playwright/test").Locator} popup
 */
const order = (popup) =>
  popup
    .locator(".px-card-part")
    .evaluateAll((els) => els.map((e) => e.getAttribute("data-section")));

/**
 * The parts that are open.
 * @param {import("@playwright/test").Locator} popup
 */
const openParts = (popup) =>
  popup
    .locator(".px-card-part[data-open]")
    .evaluateAll((els) => els.map((e) => e.getAttribute("data-section")));

/** @param {Record<string, any>} jobs */
const server = (jobs) => ({
  server: {
    handlers: {
      "job.show": async (/** @type {any} */ args) => jobs[args.id],
      "project.refresh": async () => ({}),
    },
  },
});

test("ux:UX-board-popup-08 the popup leads with the Card, Status and Next lines, then its parts in order; only Summary and In flight are open, and a review leads with Files open", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(
    t,
    server({
      task: job("task", { status: "waiting", waiting_on: "CI runner" }),
      gate: job("gate", {
        type: "project",
        sections: {
          Card: "Design started",
          Summary: "Integrate the gateway.",
          Plan: "See the plan.",
          "In flight": "",
          Decisions: "",
          Log: "- 2027-03-02 09:14 created",
        },
        in_flight: { jobs: [], watched: [], watch: {}, items: "" },
      }),
      rev: job("rev", {
        type: "review",
        charter: null,
        runs: [{ ...runs(1)[0], job: "rev" }],
      }),
    }),
  );
  if (!ux) return;
  const { page, baseUrl } = ux;
  const popup = page.getByTestId("popup");

  await page.goto(`${baseUrl}/#/card/job:task`);
  const glance = popup.getByTestId("popup-glance");
  await glance.waitFor();
  assert.equal(
    String(
      await glance
        .locator('[data-section="Card"] .px-section-text')
        .textContent(),
    ).trim(),
    "PR open; waiting for CI",
  );
  await glance
    .locator('[data-section="Card"]')
    .getByRole("button", { name: "Edit" })
    .waitFor();
  assert.deepEqual(
    await glance
      .locator("[data-glance]")
      .evaluateAll((els) => els.map((e) => e.textContent)),
    [
      "Status: CI image rebuilt",
      "Next: rerun the build",
      "Waiting on: CI runner",
    ],
  );
  await popup.locator('[data-section="Summary"]').waitFor();
  assert.deepEqual(await order(popup), [
    "Summary",
    "Where I am",
    "Next steps",
    "Decisions",
    "Log",
    "Reminders",
    "Files",
    "Charter",
  ]);
  assert.deepEqual(await openParts(popup), ["Summary"]);
  // The Summary does not repeat the Status and Next lines shown above.
  assert.equal(
    String(
      await popup
        .locator('[data-section="Summary"] .px-section-text')
        .textContent(),
    ).trim(),
    "Move the build to Node 22.",
  );
  assert.equal(
    await popup.locator('[data-section="Where I am"] .px-part-body').isHidden(),
    true,
  );

  await page.goto(`${baseUrl}/#/card/job:gate`);
  await popup.locator('[data-section="In flight"]').waitFor();
  assert.deepEqual(await order(popup), [
    "In flight",
    "Plan",
    "Summary",
    "Decisions",
    "Log",
    "Reminders",
    "Files",
    "Charter",
  ]);
  assert.deepEqual(await openParts(popup), ["In flight", "Summary"]);

  await page.goto(`${baseUrl}/#/card/job:rev`);
  await popup.locator('[data-section="Files"]').waitFor();
  const names = await order(popup);
  assert.equal(names[0], "Files");
  assert.deepEqual(await openParts(popup), ["Files", "Summary"]);
  await popup
    .locator('[data-section="Files"]')
    .getByRole("link", { name: "View Review report" })
    .waitFor();
});

test("ux:UX-board-popup-09 a part's open or closed choice is kept per part name across popups and reloads; Edit opens a part without keeping it", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t, server({ a: job("a"), b: job("b") }));
  if (!ux) return;
  const { page, baseUrl } = ux;
  const popup = page.getByTestId("popup");
  await page.goto(`${baseUrl}/#/card/job:a`);
  await popup.locator('[data-section="Summary"]').waitFor();

  await openPart(popup, "Where I am");
  await popup.getByRole("button", { name: "Summary" }).click();
  assert.deepEqual(await openParts(popup), ["Where I am"]);
  assert.deepEqual(
    await page.evaluate(() =>
      JSON.parse(localStorage.getItem("px.card.parts") ?? "null"),
    ),
    { "Where I am": true, Summary: false },
  );

  await page.goto(`${baseUrl}/#/card/job:b`);
  await page.reload();
  await popup.locator('[data-section="Where I am"]').waitFor();
  assert.deepEqual(await openParts(popup), ["Where I am"]);
  await popup.getByText("Tests pass.").waitFor();

  // Edit on a collapsed part opens it for the edit only.
  await popup
    .locator('[data-section="Next steps"]')
    .getByRole("button", { name: "Edit" })
    .click();
  await popup.getByRole("textbox", { name: "Next steps" }).waitFor();
  assert.equal(
    await page.evaluate(
      () =>
        JSON.parse(localStorage.getItem("px.card.parts") ?? "{}")[
          "Next steps"
        ] ?? null,
    ),
    null,
  );
});

test("ux:UX-board-popup-10 the popup is 960 px wide by default; the edge handle drags its width, Full screen fills the window, and both are kept", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t, server({ a: job("a") }));
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.setViewportSize({ width: 1400, height: 900 });
  const popup = page.getByTestId("popup");
  await page.goto(`${baseUrl}/#/card/job:a`);
  await popup.locator('[data-section="Summary"]').waitFor();
  const width = async () => Math.round((await popup.boundingBox())?.width ?? 0);
  assert.equal(await width(), 960);

  const handle = popup.getByTestId("popup-width");
  const box = await handle.boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + box.width / 2, box.y + 100);
  await page.mouse.down();
  await page.mouse.move(1300, box.y + 100, { steps: 5 });
  await page.mouse.up();
  // Centred, so the width is twice the distance from the centre: 2 × 600.
  assert.equal(await width(), 1200);

  await handle.press("ArrowLeft");
  assert.equal(await width(), 1120);

  await page.reload();
  await popup.locator('[data-section="Summary"]').waitFor();
  assert.equal(await width(), 1120);

  const full = popup.getByRole("button", { name: "Full screen" });
  await full.click();
  assert.equal(await width(), 1400);
  assert.equal(
    await popup.getByRole("button", { name: "Exit full screen" }).count(),
    1,
  );
  assert.equal(await handle.isHidden(), true);
  await page.reload();
  await popup.locator('[data-section="Summary"]').waitFor();
  assert.equal(await width(), 1400);
  await popup.getByRole("button", { name: "Exit full screen" }).click();
  assert.equal(await width(), 1120);
});

test("ux:UX-board-popup-11 long lists show their first rows and Show all; Sessions shows those not ended and Show ended", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const session = (/** @type {string} */ id, /** @type {string} */ state) => ({
    id,
    role: "worker",
    job: "big",
    run: "1",
    name: `big-${id}`,
    host: "host-fake",
    state,
    started: UPDATED,
    ended: state === "ended" ? UPDATED : null,
  });
  const ux = await openPairedPage(
    t,
    server({
      big: job("big", {
        runs: runs(12),
        notes: Array.from({ length: 10 }, (_, i) => `n${i}.md`),
        sections: {
          ...job("big").sections,
          Sessions: "- worker",
        },
        sessions: [
          session("01JQ8M4RXT2M8B5K7Q3W1Z6Y0A", "live"),
          session("01JQ8M4RXT2M8B5K7Q3W1Z6Y0B", "ended"),
          session("01JQ8M4RXT2M8B5K7Q3W1Z6Y0C", "ended"),
        ],
      }),
    }),
  );
  if (!ux) return;
  const { page, baseUrl } = ux;
  const popup = page.getByTestId("popup");
  await page.goto(`${baseUrl}/#/card/job:big`);
  for (const name of ["Files", "Runs", "Notes", "Sessions"]) {
    await openPart(popup, name);
  }

  const files = popup.locator('[data-section="Files"]');
  // The job file, the notes, then each run's report and brief, newest first.
  assert.equal(await files.locator(".px-file-row").count(), 8);
  const labels = await files.locator(".px-file-label").allTextContents();
  assert.deepEqual(labels.slice(0, 2), ["Job file", "Note: n0.md"]);
  await files.getByRole("button", { name: "Show all (35)" }).click();
  assert.equal(await files.locator(".px-file-row").count(), 35);
  const all = await files.locator(".px-file-label").allTextContents();
  assert.deepEqual(all.slice(11, 13), ["Run 12 report", "Run 12 brief"]);

  const runRows = popup.locator('[data-section="Runs"] .px-run');
  assert.equal(await runRows.count(), 5);
  assert.match(String(await runRows.first().textContent()), /^Run 12 · done/);
  await popup
    .locator('[data-section="Runs"]')
    .getByRole("button", { name: "Show all (12)" })
    .click();
  assert.equal(await runRows.count(), 12);

  const notes = popup.locator('[data-section="Notes"] li');
  assert.equal(await notes.count(), 8);

  const sessions = popup.locator('[data-section="Sessions"]');
  assert.equal(await sessions.locator("li").count(), 1);
  await sessions.getByRole("button", { name: "Show ended (2)" }).click();
  assert.equal(await sessions.locator("li").count(), 3);
  assert.match(
    String(await sessions.locator(".px-part-toggle").textContent()),
    /Sessions 1 live/,
  );
});

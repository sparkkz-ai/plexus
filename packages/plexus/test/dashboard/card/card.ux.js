// The card's acceptance scenarios (ux/board.md section 3, UX-board-11 to 15,
// plan DB-3): tile markers, popup section edits, Ask orchestrator, file links
// with their zones, and package renderers inside the core's tile frame. Run
// by `npm run test:ux` through the DB-0 harness.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createServerCommands } from "../../../src/core/server/commands/index.js";
import { waitFor } from "../../core/server/harness.js";
import { openPairedPage, openPart, UX_TIMEOUT_MS } from "../harness/index.js";

const UPDATED = "2027-03-03T10:00:00+00:00";
const RENDERERS = "/assets/card/renderers.js";
const FILES = "/assets/card/files.js";

/**
 * A job card model.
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
 * A `board.show` handler with these cards in their status columns.
 * @param {any[]} cards
 */
function boardWith(cards) {
  const titles = /** @type {Record<string, string>} */ ({
    todo: "To do",
    active: "Active",
    waiting: "Waiting",
    parked: "Parked",
    done: "Done",
  });
  return async () => ({
    rev: 1,
    columns: Object.entries(titles).map(([id, title]) => ({
      id,
      title,
      kind: "status",
      cards: cards.filter((c) => c.status === id),
    })),
    needs_you: [],
    backup: { last: null, warn: false },
    storage: { total: 0, warn: false },
    contributions: [],
  });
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

test("ux:UX-board-11 a pending card has a dashed border and ⧗ Pending; a card with attention has the left border and the attention text in row 1", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "board.show": boardWith([
          card("pend", { pending: true }),
          card("attn", { attention: "Approve: Open the PR for Node 22" }),
          card("plain"),
        ]),
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/board`);
  const pend = page.locator('[data-card="job:pend"]');
  const attn = page.locator('[data-card="job:attn"]');
  const plain = page.locator('[data-card="job:plain"]');
  await pend.waitFor();

  const style = (
    /** @type {import("@playwright/test").Locator} */ el,
    /** @type {string} */ prop,
  ) =>
    el.evaluate((node, p) => getComputedStyle(node).getPropertyValue(p), prop);

  assert.equal(await style(pend, "border-top-style"), "dashed");
  assert.equal(await style(plain, "border-top-style"), "solid");
  await pend.getByText("⧗ Pending").waitFor();
  assert.equal(await plain.getByText("⧗ Pending").count(), 0);
  assert.notEqual(
    await style(pend.locator(".px-tile-title"), "color"),
    await style(plain.locator(".px-tile-title"), "color"),
    "a pending title is muted",
  );

  assert.equal(await style(attn, "border-left-width"), "3px");
  assert.equal(await style(plain, "border-left-width"), "1px");
  const warn = await page.evaluate(() =>
    getComputedStyle(document.documentElement)
      .getPropertyValue("--px-warn")
      .trim(),
  );
  const probe = await page.evaluate((c) => {
    const el = document.createElement("span");
    el.style.color = c;
    document.body.append(el);
    const value = getComputedStyle(el).color;
    el.remove();
    return value;
  }, warn);
  assert.equal(await style(attn, "border-left-color"), probe);
  const first = attn.locator(".px-tile > *").first();
  assert.match(
    String(await first.textContent()),
    /Approve: Open the PR for Node 22/,
  );
  assert.equal(await plain.locator(".px-tile-attention").count(), 0);
});

test("ux:UX-board-12 a section edit saved with Ctrl+Enter carries expect_rev; the Log has no Edit", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  const shown = await ux.call("job.show", { id: "node22" });
  assert.equal(shown.body.ok, true);
  const rev = shown.body.result.rev;
  const sent = calls(page, "job.setSection");

  await page.goto(`${baseUrl}/#/card/job:node22`);
  const popup = page.getByTestId("popup");
  const where = popup.locator('[data-section="Where I am"]');
  // Parts other than Summary and In flight start collapsed (UX-board-popup-08).
  await openPart(popup, "Where I am");
  await where.getByText("Unit tests pass locally on Node 22.").waitFor();
  for (const name of ["Log"]) {
    const part = popup.locator(`[data-section="${name}"]`);
    await part.waitFor();
    assert.equal(
      await part.getByRole("button", { name: "Edit" }).count(),
      0,
      `${name} has no Edit`,
    );
  }
  assert.equal(
    await popup
      .locator('[data-section="Summary"]')
      .getByRole("button", { name: "Edit" })
      .count(),
    1,
  );

  await where.getByRole("button", { name: "Edit" }).click();
  const box = where.getByRole("textbox", { name: "Where I am" });
  await box.fill("CI is green on the new runner image.");
  await box.press("Control+Enter");
  await where.getByText("CI is green on the new runner image.").waitFor();
  assert.equal(await where.getByRole("textbox").count(), 0);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], {
    id: "node22",
    section: "Where I am",
    text: "CI is green on the new runner image.",
    mode: "replace",
    expect_rev: rev,
  });
});

test("ux:UX-board-13 with no orchestrator lease the Ask dialog says the orchestrator is not running and Send still sends the request", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  const sent = calls(page, "mail.send");
  await page.goto(`${baseUrl}/#/card/job:node22`);
  const popup = page.getByTestId("popup");
  await popup.getByRole("button", { name: "Ask orchestrator…" }).click();
  const dialog = page.getByRole("dialog", { name: "Ask orchestrator" });
  await dialog
    .getByText(
      "The orchestrator is not running. The request will wait in its mailbox.",
    )
    .waitFor();
  await dialog
    .getByRole("textbox", {
      name: "What should the orchestrator do with this card?",
    })
    .fill("Create a follow-up job for the runner");
  const send = dialog.getByRole("button", { name: "Send" });
  assert.equal(await send.isEnabled(), true);
  await send.click();
  await waitFor(() => sent.length === 1, "mail.send to be called");
  assert.deepEqual(sent[0], {
    to: "role:orchestrator",
    kind: "request",
    subject: "job:node22",
    body: "Create a follow-up job for the runner",
    job: "node22",
  });
  await popup
    .getByText(/⧗ Pending: "Create a follow-up job for the runner"/)
    .waitFor();
});

test("ux:UX-board-13 Ask orchestrator on a job in an open project sends to that project's job orchestrator box and notes when its lease is free", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /**
   * @param {string} id
   * @param {Record<string, any>} extra
   */
  const job = (id, extra) => ({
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
    sections: { Summary: "", "Where I am": "", "Next steps": "", Log: "" },
    runs: [],
    ...extra,
  });
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "job.show": async (/** @type {any} */ args) =>
          args.id === "cba"
            ? job("cba", { type: "project" })
            : job(args.id, { project: "cba" }),
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  const sent = calls(page, "mail.send");
  await page.goto(`${baseUrl}/#/card/job:fix-ci`);
  const popup = page.getByTestId("popup");
  await popup.getByRole("button", { name: "Ask orchestrator…" }).click();
  const dialog = page.getByRole("dialog", { name: "Ask orchestrator" });
  await dialog
    .getByText(
      "The orchestrator is not running. The request will wait in its mailbox.",
    )
    .waitFor();
  await dialog
    .getByRole("textbox", {
      name: "What should the orchestrator do with this card?",
    })
    .fill("Chase the certificate");
  await dialog.getByRole("button", { name: "Send" }).click();
  await waitFor(() => sent.length === 1, "mail.send to be called");
  assert.deepEqual(sent[0], {
    to: "role:job_orchestrator:cba",
    kind: "request",
    subject: "job:fix-ci",
    body: "Chase the certificate",
    job: "fix-ci",
  });
});

test("ux:UX-board-14 file links show their zone chip, attachments have no link, and a link under .plexus/ is refused with the invalid message", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {any[]} */
  const opened = [];
  /** @type {any} */
  let real = null;
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "job.show": async (/** @type {any} */ args) => ({
          id: args.id,
          type: "task",
          status: "active",
          outcome: null,
          title: "Upgrade the build to Node 22",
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
            Summary: "Move to Node 22.",
            "Where I am": "",
            "Next steps": "",
            Log: "- 2027-03-02 09:14 created",
          },
          charter: null,
          notes: ["ci-images.md"],
          runs: [
            {
              job: args.id,
              run: "3",
              status: "done",
              tier: "default",
              session: null,
              parent: null,
              created: UPDATED,
              started: UPDATED,
              ended: UPDATED,
            },
          ],
          sessions: [],
          note: null,
        }),
        "run.show": async (/** @type {any} */ args) => ({
          job: args.job,
          run: args.run,
          status: "done",
          tier: "default",
          session: null,
          parent: null,
          created: UPDATED,
          started: UPDATED,
          ended: UPDATED,
          brief: "Do it.",
          report: null,
          attachments: ["screen.png"],
          work: ["build.log"],
        }),
        "file.open": async (/** @type {any} */ args, /** @type {any} */ c) => {
          opened.push(args);
          return real(args, c);
        },
      },
    },
  });
  if (!ux) return;
  real = createServerCommands({
    stop: async () => {},
    state: /** @type {any} */ ({}),
    dataDir: ux.h.dataDir,
    configDir: ux.h.configDir,
    execFile: async () => {},
  })["file.open"];
  const notes = path.join(ux.h.dataDir, "jobs", "node22", "notes");
  fs.mkdirSync(notes, { recursive: true });
  fs.writeFileSync(path.join(notes, "ci-images.md"), "Runner images\n");

  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/card/job:node22`);
  const popup = page.getByTestId("popup");
  // The Files list repeats some of these files; the other parts are checked here.
  /** @param {string} p */
  const link = (p) =>
    popup.locator(
      `[data-section]:not([data-section="Files"]) [data-file="${p}"]`,
    );
  /** @param {string} p */
  const zone = async (p) =>
    String(await link(p).locator(".px-zone").textContent()).trim();

  // Parts other than Summary and In flight start collapsed (UX-board-popup-08).
  for (const name of ["Files", "Log", "Notes", "Runs"]) {
    await openPart(popup, name);
  }
  const files = popup.locator('[data-section="Files"]');
  await files.locator('[data-file="jobs/node22/job.md"]').waitFor();
  assert.equal(
    String(
      await files
        .locator('[data-file="jobs/node22/job.md"] .px-zone')
        .textContent(),
    ).trim(),
    "server",
  );
  assert.equal(await zone("jobs/node22/history.md"), "server");
  assert.equal(await zone("jobs/node22/notes/ci-images.md"), "workspace");

  const run = popup.locator('[data-run="3"]');
  await run.getByRole("button", { name: "Files" }).click();
  await link("jobs/node22/runs/3/work/build.log").waitFor();
  assert.equal(await zone("jobs/node22/runs/3/work/build.log"), "workspace");
  await run.getByText("screen.png").waitFor();
  assert.equal(
    await run.locator('[data-file*="attachments"]').count(),
    0,
    "attachments have no link",
  );
  assert.equal(
    await run
      .locator("li", { hasText: "screen.png" })
      .getByRole("button")
      .count(),
    0,
  );

  await link("jobs/node22/notes/ci-images.md")
    .getByRole("button", { name: /Open/ })
    .click();
  await waitFor(() => opened.length === 1, "file.open to be called");
  assert.deepEqual(opened[0], { path: "jobs/node22/notes/ci-images.md" });

  // A config link and a link under .plexus/, as other screens build them.
  await page.evaluate(async (url) => {
    const files = await import(url);
    const box = document.createElement("div");
    box.id = "px-test-links";
    box.append(
      files.fileLink("config/board.yaml", { folder: "config" }),
      files.fileLink(".plexus/state.db"),
    );
    document.querySelector('[data-testid="popup"]')?.append(box);
  }, FILES);
  const extra = page.locator("#px-test-links");
  assert.equal(
    String(
      await extra
        .locator('[data-file="config/board.yaml"] .px-zone')
        .textContent(),
    ).trim(),
    "config",
  );
  await extra
    .locator('[data-file=".plexus/state.db"]')
    .getByRole("button", { name: /Open/ })
    .click();
  await page
    .locator("[data-testid=toasts] [data-toast]")
    .getByText("Could not save: .plexus/state.db is under .plexus/.")
    .waitFor();
  assert.equal(opened.length, 2);
});

test("ux:UX-board-15 a package renderer draws inside the core's tile frame, attention border, drag behaviour and ⋯ menu", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "board.show": boardWith([
          card("node22", {
            status: "active",
            attention: "Approve: Open the PR",
          }),
          card("other", { kind: "job:review", status: "active" }),
        ]),
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/board`);
  const tile = page.locator('[data-card="job:node22"]');
  await tile.locator(".px-tile-title").waitFor();

  await page.evaluate(async (url) => {
    const r = await import(url);
    r.registerRenderer("task", {
      tile: (/** @type {any} */ model, /** @type {any} */ ui) =>
        ui.h(
          "div",
          { class: "pkg-tile", onclick: "window.__pwned = 1" },
          `PKG ${model.title}`,
        ),
    });
  }, RENDERERS);

  await tile.locator(".pkg-tile").waitFor();
  assert.equal(await tile.locator(".pkg-tile").textContent(), "PKG Job node22");
  assert.equal(
    await tile.locator(".pkg-tile").getAttribute("onclick"),
    null,
    "ui.h refuses on* attributes",
  );
  assert.equal(await tile.locator(".px-tile-title").count(), 0);
  assert.equal(await tile.locator(".px-tile .pkg-tile").count(), 1);
  assert.equal(await tile.getAttribute("draggable"), "true");
  assert.equal(
    await tile.evaluate((el) => getComputedStyle(el).borderLeftWidth),
    "3px",
  );
  // Another kind keeps the core tile.
  await page.locator('[data-card="job:other"] .px-tile-title').waitFor();

  await tile.getByRole("button", { name: "Actions for node22" }).click();
  await page.getByRole("menu").waitFor();
  await page.keyboard.press("Escape");
  await tile.locator(".px-tile").click();
  await page.getByTestId("popup").waitFor();
  assert.match(page.url(), /#\/card\/job:node22$/);
});

test("plan:DB-3-7 a renderer that throws falls back to the core tile with a ⚠ marker", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t, {
    server: { handlers: { "board.show": boardWith([card("node22")]) } },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  /** @type {string[]} */
  const errors = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto(`${baseUrl}/#/board`);
  const tile = page.locator('[data-card="job:node22"]');
  await tile.locator(".px-tile-title").waitFor();
  await page.evaluate(async (url) => {
    const r = await import(url);
    r.registerRenderer("job:task", {
      tile: () => {
        throw new Error("boom");
      },
    });
  }, RENDERERS);
  const marker = tile.locator('[title="Renderer error: boom"]');
  await marker.waitFor();
  assert.equal(await marker.textContent(), "⚠");
  assert.equal(
    await tile.locator(".px-tile-title").textContent(),
    "Job node22",
  );
  assert.ok(errors.some((e) => e.includes("boom")));
});

test("ux:UX-board-popup-01 a popup section shows its text and nothing else", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/card/job:node22`);
  await page.reload();
  const part = page.locator('[data-section="Card"] .px-section-text');
  await part.waitFor();
  assert.equal(
    String(await part.textContent()).trim(),
    "PR #412 open; waiting for the CI runner image.",
  );
});

test("ux:UX-board-links-02 a ticket title is a link that opens the issue in a new tab and not the popup; type pills do not truncate", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ref = { system: "jira", kind: "issue", id: "FW-1", role: "primary" };
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "board.show": boardWith([
          card("tk", {
            kind: "job:ticket",
            title: "Credential expiry",
            refs: [ref],
            labels: ["project:feeds"],
          }),
          card("plain", { kind: "job:ticket", title: "No ref" }),
        ]),
        "ref.get": async () => ({
          items: [
            {
              ref,
              title: "x",
              state: null,
              url: "https://example.test/browse/FW-1",
              parent: null,
              attention: null,
              fetched: null,
              error: null,
            },
          ],
        }),
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/board`);
  const link = page.locator('[data-card="job:tk"] a.px-title-link');
  await link.waitFor();
  assert.equal(await link.getAttribute("target"), "_blank");
  assert.equal(await link.getAttribute("rel"), "noopener noreferrer");
  assert.equal(
    await link.getAttribute("href"),
    "https://example.test/browse/FW-1",
  );
  assert.equal(
    await page.locator('[data-card="job:plain"] a.px-title-link').count(),
    0,
    "no URL, plain text",
  );
  const cut = await page
    .locator(".px-tile-foot .px-chip")
    .evaluateAll(
      (els) => els.filter((e) => e.scrollWidth > e.clientWidth).length,
    );
  assert.equal(cut, 0, "no chip is truncated");
  await page
    .context()
    .route("https://example.test/**", (r) =>
      r.fulfill({ body: "<title>jira</title>", contentType: "text/html" }),
    );
  const [opened] = await Promise.all([
    page.context().waitForEvent("page"),
    link.click(),
  ]);
  assert.equal(opened.url(), "https://example.test/browse/FW-1");
  assert.ok(!page.url().includes("#/card/"), "the popup did not open");
});

test("ux:UX-board-files-01 the popup lists the job's files with View (new tab, .md and .txt only) and Edit (file.open), and a review job has a Review button for its newest report", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {any[]} */
  const opened = [];
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "job.show": async (/** @type {any} */ args) => ({
          id: args.id,
          type: "review",
          status: "active",
          outcome: null,
          title: "Review the retry change",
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
            Summary: "s",
            Files: "- Migration plan: runs/1/work/plan.md\n- Data: data.json",
          },
          charter: null,
          notes: [],
          runs: ["2", "1"].map((run) => ({
            job: args.id,
            run,
            status: "done",
            tier: "default",
            session: null,
            parent: null,
            created: UPDATED,
            started: UPDATED,
            ended: UPDATED,
          })),
          sessions: [],
          note: null,
        }),
        "file.open": async (/** @type {any} */ args) => {
          opened.push(args);
          return { path: args.path };
        },
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/card/job:rev1`);
  // Parts other than Summary and In flight start collapsed (UX-board-popup-08).
  await openPart(page.getByTestId("popup"), "Files");
  const files = page.getByTestId("popup").locator('[data-section="Files"]');
  const row = (/** @type {string} */ p) =>
    files.locator(`[data-file-row="${p}"]`);
  await row("jobs/rev1/job.md").waitFor();
  assert.equal(
    await files.locator(".px-file-path").count(),
    0,
    "no path is displayed",
  );
  assert.equal(
    await files.getByText("jobs/rev1/runs/1/work/plan.md").count(),
    0,
    "the path text is not on the page",
  );
  assert.equal(
    await row("jobs/rev1/runs/2/report.md")
      .locator(".px-file-label")
      .getAttribute("title"),
    "Review report, run 2",
  );
  assert.equal(
    await page.getByRole("button", { name: /Open file/ }).count(),
    0,
  );
  await row("jobs/rev1/runs/2/report.md")
    .getByText("Review report, run 2")
    .waitFor();
  const view = row("jobs/rev1/runs/1/work/plan.md").getByRole("link", {
    name: /View/,
  });
  assert.equal(
    await view.getAttribute("href"),
    "/view?path=jobs%2Frev1%2Fruns%2F1%2Fwork%2Fplan.md",
  );
  assert.equal(await view.getAttribute("target"), "_blank");
  assert.equal(await view.getAttribute("rel"), "noopener noreferrer");
  assert.equal(
    await row("jobs/rev1/data.json").getByRole("link").count(),
    0,
    "a .json file has no View",
  );
  await row("jobs/rev1/data.json")
    .getByRole("button", { name: "Edit" })
    .click();
  await waitFor(() => opened.length === 1, "file.open to be called");
  assert.deepEqual(opened[0], { path: "jobs/rev1/data.json" });

  const pill = page.getByTestId("popup").locator("a.px-pill-link");
  assert.equal(
    await pill.getAttribute("href"),
    "/view?path=jobs%2Frev1%2Fruns%2F2%2Freport.md",
  );
  assert.equal(await pill.getAttribute("target"), "_blank");

  // View and Edit look alike, and the zone chip explains itself (UI-7).
  const edit = row("jobs/rev1/runs/1/work/plan.md").getByRole("button", {
    name: "Edit",
  });
  assert.deepEqual(
    await Promise.all(
      [view, edit].map((el) =>
        el.evaluate((e) => {
          const s = getComputedStyle(e);
          return [
            e.classList.contains("px-file-btn"),
            s.borderTopWidth,
            s.borderTopLeftRadius,
            s.fontSize,
            s.backgroundColor,
            Math.round(e.getBoundingClientRect().height),
          ];
        }),
      ),
    ),
    await Promise.all(
      [edit, edit].map((el) =>
        el.evaluate((e) => {
          const s = getComputedStyle(e);
          return [
            true,
            s.borderTopWidth,
            s.borderTopLeftRadius,
            s.fontSize,
            s.backgroundColor,
            Math.round(e.getBoundingClientRect().height),
          ];
        }),
      ),
    ),
  );
  assert.match(
    String(
      await row("jobs/rev1/data.json")
        .locator(".px-zone")
        .getAttribute("title"),
    ),
    /^Managed by Plexus\./,
  );
  assert.match(
    String(await page.getByTestId("zone-legend").textContent()),
    /Managed by Plexus\. Change it with commands or the card/,
  );
});

test("ux:UX-board-status-01 a tile shows Status and Next under the title, one line each, cut to the tile with the whole text as the tooltip", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const long = "Waiting for the runner image to be built and published ".repeat(
    6,
  );
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "board.show": boardWith([
          card("lines", {
            kind: "job:ticket",
            status: "active",
            status_line: long,
            next_line: "Switch CI",
          }),
          card("plain", { status: "active" }),
        ]),
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/board`);
  const tile = page.locator('[data-card="job:lines"]');
  await tile.waitFor();
  const status = tile.locator('[data-line="status"]');
  const next = tile.locator('[data-line="next"]');
  assert.equal(await next.textContent(), "Next: Switch CI");
  assert.equal(await status.getAttribute("title"), `Status: ${long}`);
  const cut = await status.evaluate((e) => ({
    one: e.getBoundingClientRect().height < 24,
    clipped: e.scrollWidth > e.clientWidth,
  }));
  assert.deepEqual(cut, { one: true, clipped: true });
  const order = await tile
    .locator(".px-tile > *")
    .evaluateAll((els) => els.map((e) => e.className));
  assert.ok(
    order.indexOf("px-tile-title") < order.indexOf("px-tile-line"),
    "under the title",
  );
  assert.equal(
    await page.locator('[data-card="job:plain"] .px-tile-line').count(),
    0,
  );
});

test("ux:UX-board-popup-07 the popup's Sessions line names the mode and the session of an interactive run", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const run = (/** @type {string} */ id, /** @type {string} */ mode) => ({
    job: "node22",
    run: id,
    status: "running",
    tier: "default",
    mode,
    session: null,
    parent: null,
    created: UPDATED,
    started: UPDATED,
    ended: null,
  });
  const session = (
    /** @type {string} */ id,
    /** @type {string} */ runId,
    /** @type {string} */ name,
  ) => ({
    id,
    role: "worker",
    job: "node22",
    run: runId,
    name,
    host: "host-fake",
    state: "live",
    started: "2027-03-03T11:40:00+00:00",
  });
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "job.show": async (/** @type {any} */ args) => ({
          id: args.id,
          type: "task",
          status: "active",
          outcome: null,
          title: "Upgrade the build to Node 22",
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
          charter: null,
          notes: [],
          note: null,
          sections: {
            Summary: "",
            "Where I am": "",
            "Next steps": "",
            Log: "",
          },
          runs: [run("4", "interactive"), run("5", "standard")],
          sessions: [
            session("01JQ8M4RXT2M8B5K7Q3W1Z6Y0D", "4", "extra requirements"),
            session("01JQ8M4RXT2M8B5K7Q3W1Z6Y0E", "5", "node22-5"),
          ],
        }),
      },
    },
  });
  if (!ux) return;
  await ux.page.goto(`${ux.baseUrl}/#/card/job:node22`);
  const sessions = ux.page
    .getByTestId("popup")
    .locator('[data-section="Sessions"]');
  // Parts other than Summary and In flight start collapsed (UX-board-popup-08).
  await openPart(ux.page.getByTestId("popup"), "Sessions");
  const lines = sessions.locator("li");
  await lines.first().waitFor();
  const text = (await lines.allTextContents()).map((s) => s.trim());
  assert.match(
    text[0],
    /^worker · run 4 · interactive · "extra requirements" · live/,
  );
  assert.match(text[1], /^worker · run 5 · live/);
  assert.doesNotMatch(text[1], /interactive|yolo/);
});

test("ux:UX-board-popup-12 a live update keeps text typed in the charter, a decision, a reminder and the label box", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  const charter = await ux.call("job.setCharter", {
    id: "node22",
    text: "## Goal\n\nBuild on Node 22.\n",
  });
  assert.equal(charter.body.ok, true, JSON.stringify(charter.body));
  await page.goto(`${baseUrl}/#/card/job:node22`);
  const popup = page.getByTestId("popup");
  /** @type {[string, string, string][]} */
  const forms = [
    ["Charter", "Edit", "Charter"],
    ["Decisions", "+ Add", "Decision"],
    ["Reminders", "+ Add", "Reminder"],
  ];
  let n = 0;
  /** Another client records a decision; its event reaches this page. */
  const update = async () => {
    const res = await ux.call("job.decide", { id: "node22", text: `u${++n}` });
    assert.equal(res.body.ok, true, JSON.stringify(res.body));
    // Long enough for the change frame and the refetch it would start.
    await page.waitForTimeout(1500);
  };
  for (const [part, button, name] of forms) {
    await openPart(popup, part);
    const at = popup.locator(`[data-section="${part}"]`);
    await at.getByRole("button", { name: button, exact: true }).click();
    const box = at.getByRole("textbox", { name, exact: true });
    await box.fill("half typed");
    await update();
    assert.equal(await box.inputValue(), "half typed", part);
    await at.getByRole("button", { name: "Cancel" }).click();
    assert.equal(await box.count(), 0, part);
  }
  // Cancel draws what the edit held back; type only after that.
  const decided = popup.locator('[data-section="Decisions"]');
  await decided.getByText(`u${n}`).waitFor({ state: "attached" });
  const label = popup.getByRole("combobox", { name: "Add label" });
  await label.fill("half");
  await update();
  assert.equal(await label.inputValue(), "half");
  await label.fill("");
  // Once nothing is being edited, updates are drawn again.
  await update();
  await decided.getByText(`u${n}`).waitFor({ state: "attached" });
});

test("ux:UX-board-popup-13 Escape, × and the backdrop ask before typed text is lost, and not otherwise", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/card/job:node22`);
  const popup = page.getByTestId("popup");
  await openPart(popup, "Where I am");
  const where = popup.locator('[data-section="Where I am"]');
  await where.getByRole("button", { name: "Edit" }).click();
  const box = where.getByRole("textbox", { name: "Where I am" });
  await box.fill("half typed");
  const ask = page.getByRole("dialog", { name: "Discard what you typed?" });

  await page.keyboard.press("Escape");
  await ask.getByRole("button", { name: "Cancel" }).click();
  assert.equal(await box.inputValue(), "half typed");
  await popup.getByRole("button", { name: "Close", exact: true }).click();
  await ask.getByRole("button", { name: "Cancel" }).click();
  await page.mouse.click(5, 5);
  await ask.getByRole("button", { name: "Discard" }).click();
  await popup.waitFor({ state: "detached" });

  // An edit opened and not changed closes at once.
  await page.goto(`${baseUrl}/#/card/job:node22`);
  await openPart(popup, "Where I am");
  await where.getByRole("button", { name: "Edit" }).click();
  await page.keyboard.press("Escape");
  await popup.waitFor({ state: "detached" });
});

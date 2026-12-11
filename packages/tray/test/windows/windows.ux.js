// TR-2: the tray windows' acceptance scenarios (spec/ux/tray.md section 10:
// UX-tray-05 to 07, 09 and 10), run by `npm run test:ux`. A real server in
// temporary folders, a tray connected to it with the user token, and the
// tray's windows in Chromium through browser-host.js, which plays Electron's
// part: the main process adds the headers and the Content-Security-Policy
// outside the page. The outbox and proposal commands are test handlers, as
// in the dashboard's own approval and proposal scenarios; the `via` of an
// approval is the server's own rule (`approvalOf`) applied to the caller the
// server saw.

import assert from "node:assert/strict";
import test from "node:test";
import { canonicalize, sha256Hex } from "../../../plexus/src/core/jcs/index.js";
import { approvalOf } from "../../../plexus/src/core/outbox/approval.js";
import { CommandError } from "../../../plexus/src/core/registry/errors.js";
import { USER_TOKEN as USER_TOKEN_ACCOUNT } from "../../../plexus/src/core/secrets/store.js";
import { SETUP_SEEN } from "../../../plexus/src/dashboard/shell/assets/upkeep-data.js";
import {
  openServerHarness,
  USER_TOKEN,
  waitFor,
} from "../../../plexus/test/core/server/harness.js";
import { fakeDef } from "../../../plexus/test/core/supervisor/harness.js";
import {
  BROWSER_MISSING,
  FAKE_TOKEN,
  loadChromium,
  UX_TIMEOUT_MS,
} from "../../../plexus/test/dashboard/harness/index.js";
import { createMemorySecretStore } from "../../../plexus/test/helpers/index.js";
import { createTray } from "../../src/main/tray.js";
import { CSP, createWindows } from "../../src/windows/index.js";
import { createBrowserHost } from "./browser-host.js";

const MIN = 60 * 1000;
const OPTS = { timeout: UX_TIMEOUT_MS };

/** @param {string} c Two characters. */
const id = (c) => `01JQ9D000000000000000000${c}`;

/**
 * An action whose `canonical` and `content_sha256` match its fields, unless
 * `raw` overrides them.
 * @param {string} actionId
 * @param {number} now
 * @param {Record<string, any>} [raw]
 */
function makeAction(actionId, now, raw = {}) {
  const at = new Date(now - 4 * MIN).toISOString();
  const a = {
    id: actionId,
    job: "node22",
    integration: "github",
    action: "pr.create",
    target: { repo: "example-org/app", head: "feature/node22", base: "main" },
    content: "Upgrades the build and CI images to Node 22.\nCloses #12.",
    summary: "Open the PR for the Node 22 upgrade",
    state: "submitted",
    policy: "ask",
    chat_approval: false,
    preview: { target_label: "New pull request", lines: [], warnings: [] },
    awaiting: "user",
    approval: null,
    rejection: null,
    result: null,
    error: null,
    drafted_by: { credential: "agent", session: "01JQ8M00000000000000000S01" },
    review_session: null,
    created: at,
    updated: at,
    rev: "3",
  };
  const canonical = /** @type {string} */ (
    canonicalize({
      integration: a.integration,
      action: a.action,
      target: a.target,
      content: a.content,
    })
  );
  return {
    ...a,
    canonical,
    content_sha256: sha256Hex(Buffer.from(canonical, "utf8")),
    ...raw,
  };
}

const YAML_FILE = {
  path: "plexus.yaml",
  change: "modify",
  sha256: "2".repeat(64),
  base_sha256: "3".repeat(64),
  diff: "--- a/plexus.yaml\n+++ b/plexus.yaml\n@@ -1,2 +1,2 @@\n send_policy:\n-  github: {mode: ask}\n+  github: {mode: auto}\n",
};

const PROPOSAL = {
  id: id("P1"),
  job: "node22",
  run: "3",
  name: "github-auto",
  state: "proposed",
  reason: "Set github to auto",
  tier: "protected",
  files: [YAML_FILE],
  sha256: "d".repeat(64),
  proposed_by: { credential: "agent", session: "01JQ8M0000000000000000000S" },
  decision: null,
  commit: null,
  created: "2027-03-03T10:00:00.000Z",
  updated: "2027-03-03T10:00:00.000Z",
};

/**
 * A real server whose outbox and proposal commands are test handlers, a tray
 * signed in to it, and the tray's windows in Chromium.
 * @param {import("node:test").TestContext} t
 */
async function openTray(t) {
  const chromium = await loadChromium();
  if (!chromium) {
    t.diagnostic(BROWSER_MISSING);
    t.skip(BROWSER_MISSING);
    return null;
  }
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());

  /** @type {Map<string, any>} */
  const actions = new Map();
  /** @type {{ id: string, via: string, content_sha256: string }[]} */
  const approvals = [];
  /** @type {any[]} */
  const applied = [];
  /** @type {string[]} */
  const clients = [];
  const proposal = structuredClone(PROPOSAL);
  /** @param {string} actionId */
  const get = (actionId) => {
    const a = actions.get(actionId);
    if (!a) throw new CommandError("not_found", "No such action");
    return a;
  };
  /** @type {Record<string, (input: any, ctx: any) => any>} */
  const handlers = {
    "outbox.show": async (input, ctx) => {
      clients.push(ctx.caller.client);
      return get(input.id);
    },
    "policy.show": async () => ({
      outlets: [
        {
          outlet: "github",
          mode: "ask",
          actions: {},
          reviewer: null,
          chat_approval: false,
        },
      ],
      reviewers: {},
    }),
    "outbox.catalog": async () => ({
      actions: [
        {
          integration: "github",
          action: "pr.create",
          target_schema: {
            type: "object",
            properties: {
              repo: { type: "string" },
              head: { type: "string" },
              base: { type: "string" },
            },
          },
          content_schema: { type: "string" },
          mode: "ask",
          chat_approval: false,
        },
      ],
    }),
    "event.list": async () => ({ items: [], next_cursor: null }),
    "outbox.approve": async (input, ctx) => {
      clients.push(ctx.caller.client);
      const a = get(input.id);
      const record = approvalOf(
        /** @type {any} */ ({ content_sha256: input.content_sha256 }),
        ctx.caller,
        Date.parse(a.updated),
      );
      approvals.push({
        id: input.id,
        via: String(record.via),
        content_sha256: input.content_sha256,
      });
      const next = { ...a, state: "sent", awaiting: null, approval: record };
      actions.set(a.id, next);
      return next;
    },
    "config.listProposals": async (args) => ({
      items: [proposal].filter(
        (p) =>
          (args.state ?? ["proposed"]).includes(p.state) &&
          (args.id === undefined || p.id === args.id),
      ),
      next_cursor: null,
    }),
    "config.applyProposal": async (args, ctx) => {
      clients.push(ctx.caller.client);
      applied.push(args);
      proposal.state = "applied";
      return structuredClone(proposal);
    },
  };

  const h = await openServerHarness(t);
  const server = await h.start({
    plugins: ["host", "runtime", "integration"].map((iface) =>
      fakeDef(/** @type {"host" | "runtime" | "integration"} */ (iface)),
    ),
    resolveSecret: () => FAKE_TOKEN,
    credentials: undefined,
    secrets: createMemorySecretStore({ [USER_TOKEN_ACCOUNT]: USER_TOKEN }),
    handlers,
  });
  const baseUrl = `http://127.0.0.1:${server.port}`;

  /** @type {string[]} */
  const logs = [];
  const tray = createTray({
    data: h.dataDir,
    secrets: { get: async () => USER_TOKEN },
    clock: h.clock,
    timers: { setTimeout: () => ({}), clearTimeout: () => {} },
    shell: { render: () => {}, notify: () => {} },
    log: (line) => logs.push(line),
    runStart: async () => ({ code: 1, stdout: "", stderr: "" }),
  });
  t.after(() => tray.close());
  await tray.check();
  await waitFor(
    () => ["Running", "Needs you"].includes(tray.snapshot().state),
    "the tray connected",
  );

  const host = await createBrowserHost(browser, { time: h.clock.nowMs() });
  // Without a host or runtime chosen (as on CI) the dashboard opens its
  // first-run setup checklist instead of the Board; a user who has seen it
  // gets the Board.
  await host.context.addInitScript((key) => {
    localStorage.setItem(key, "1");
  }, SETUP_SEEN);
  const windows = createWindows({
    tray,
    host,
    log: (line) => logs.push(line),
  });
  /** @type {string[]} */
  const cspErrors = [];
  /** @type {string[]} */
  const consoleLines = [];
  host.context.on("console", (m) => {
    consoleLines.push(`${m.type()}: ${m.text()}`);
    if (/Content Security Policy/i.test(m.text())) cspErrors.push(m.text());
  });
  return {
    h,
    baseUrl,
    tray,
    host,
    windows,
    actions,
    approvals,
    applied,
    clients,
    logs,
    cspErrors,
    consoleLines,
    now: h.clock.nowMs(),
  };
}

/**
 * Waits for the Board in the app window; on timeout the error says what the
 * page showed, its console, and the responses that were not 200.
 * @param {NonNullable<Awaited<ReturnType<typeof openTray>>>} o
 * @param {import("@playwright/test").Page} page
 */
async function boardShown(o, page) {
  try {
    await page.locator("[data-column]").first().waitFor({ timeout: 15000 });
  } catch (err) {
    const text = await page
      .evaluate(() => document.body?.textContent ?? "")
      .catch((e) => String(e));
    const failed = o.host.seen
      .filter((s) => s.status !== 200)
      .map((s) => `${s.status} ${s.url} ${s.body.slice(0, 200)}`);
    throw new Error(
      [
        `The Board did not show at ${page.url()}: ${err}`,
        `Page text: ${text.slice(0, 500)}`,
        `Responses not 200: ${failed.join(" | ") || "none"}`,
        `Console: ${o.consoleLines.join(" | ") || "none"}`,
        `Host errors: ${o.host.errors.join(" | ") || "none"}`,
      ].join("\n"),
    );
  }
}

/**
 * The page of a window the tray opened.
 * @param {any} win
 * @returns {Promise<import("@playwright/test").Page>}
 */
async function pageOf(win) {
  assert.ok(win, "the window opened");
  return win.page;
}

/** @param {import("@playwright/test").Page} page @param {string} actionId */
async function drawn(page, actionId) {
  await page
    .locator(`[data-approval="${actionId}"]`)
    .waitFor({ timeout: 15000 });
  await waitFor(
    async () =>
      /✓|✕/.test(
        (await page.locator("[data-hash-status]").textContent()) ?? "",
      ),
    "the hash check",
  );
}

/** @param {import("@playwright/test").Page} page */
const approveButton = (page) =>
  page
    .locator("[data-approval]")
    .getByRole("button", { name: "Approve and send", exact: true });

test(
  "ux:UX-tray-05 a canonical that does not hash to content_sha256 keeps Approve and send disabled; with a matching hash Approve calls outbox.approve, recorded via: tray",
  OPTS,
  async (t) => {
    const o = await openTray(t);
    if (!o) return;
    const bad = makeAction(id("05"), o.now, { content_sha256: "0".repeat(64) });
    const good = makeAction(id("15"), o.now);
    o.actions.set(bad.id, bad);
    o.actions.set(good.id, good);

    const badPage = await pageOf(o.windows.approval(bad.id));
    await drawn(badPage, bad.id);
    assert.match(
      (await badPage.locator("[data-hash-status]").textContent()) ?? "",
      /✕/,
    );
    assert.equal(await approveButton(badPage).isDisabled(), true);

    const page = await pageOf(o.windows.approval(good.id));
    await drawn(page, good.id);
    assert.match(
      (await page.locator("[data-hash-status]").textContent()) ?? "",
      /✓/,
    );
    await approveButton(page).click();
    await waitFor(() => o.approvals.length === 1, "outbox.approve");
    assert.deepEqual(o.approvals, [
      { id: good.id, via: "tray", content_sha256: good.content_sha256 },
    ]);
    assert.ok(o.clients.length > 0);
    assert.ok(
      o.clients.every((c) => c === "tray"),
      o.clients.join(),
    );
  },
);

test(
  "ux:UX-tray-06 when the action is approved elsewhere the window's buttons give way to its new state; Enter never approves",
  OPTS,
  async (t) => {
    // Partial (SCR-094, FU-30): the window-only text "Changed elsewhere.
    // [Open in dashboard]" belongs to the views' window mode; here the
    // dashboard's own view replaces Approve with the new state.
    const o = await openTray(t);
    if (!o) return;
    const a = makeAction(id("06"), o.now);
    o.actions.set(a.id, a);
    const page = await pageOf(o.windows.approval(a.id));
    await drawn(page, a.id);
    assert.equal(await approveButton(page).isEnabled(), true);

    await page.locator("[data-exact]").focus();
    await page.keyboard.press("Enter");
    const note = page.locator("[data-approval] .px-note input");
    await note.fill("looks fine");
    await note.press("Enter");
    await page.keyboard.press("Control+Enter");
    await page.keyboard.press("Meta+Enter");
    await approveButton(page).focus();
    assert.equal(o.approvals.length, 0, "Enter did not approve");

    o.actions.set(a.id, {
      ...a,
      state: "sent",
      awaiting: null,
      approval: {
        by: "user",
        via: "dashboard",
        at: new Date(o.now).toISOString(),
        content_sha256: a.content_sha256,
        reviewer: null,
        note: null,
      },
      rev: "4",
    });
    // The server's `action.state` change frame makes the view refetch; with
    // test handlers there is no such event, so the page is made to refetch.
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await waitFor(
      async () => (await approveButton(page).count()) === 0,
      "Approve and send replaced",
    );
    await page.keyboard.press("Enter");
    assert.equal(o.approvals.length, 0);
  },
);

test(
  "ux:UX-tray-06 the approval window loads window mode: Changed elsewhere with Open in dashboard after a change, the too-long text, and it closes on success",
  OPTS,
  async (t) => {
    const o = await openTray(t);
    if (!o) return;
    await o.host.context.addInitScript(() => {
      /** @type {any} */ (window).__closed = 0;
      window.close = () => {
        /** @type {any} */ (window).__closed += 1;
      };
    });
    const a = makeAction(id("6A"), o.now);
    o.actions.set(a.id, a);
    const page = await pageOf(o.windows.approval(a.id));
    await drawn(page, a.id);
    assert.match(page.url(), /#\/action\/[^?]+\?window=1$/);
    const open = page.getByRole("button", {
      name: "Open in dashboard",
      exact: true,
    });
    assert.equal(await open.count(), 1);

    o.actions.set(a.id, { ...a, state: "sent", awaiting: null, rev: "4" });
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await page.getByText("Changed elsewhere.").waitFor();
    assert.equal(await approveButton(page).count(), 0);
    assert.equal(await open.count(), 1);

    const b = makeAction(id("6B"), o.now);
    o.actions.set(b.id, b);
    const second = await pageOf(o.windows.approval(b.id));
    await drawn(second, b.id);
    await approveButton(second).click();
    await waitFor(
      async () =>
        (await second.evaluate(() => /** @type {any} */ (window).__closed)) ===
        1,
      "the window closing",
    );

    const long = makeAction(id("6C"), o.now, {
      content: "x".repeat(200001),
    });
    o.actions.set(long.id, long);
    const third = await pageOf(o.windows.approval(long.id));
    await third.getByText("This action is too long to review here.").waitFor();
  },
);

test(
  "ux:UX-tray-06 the proposal window loads window mode and closes on Apply",
  OPTS,
  async (t) => {
    const o = await openTray(t);
    if (!o) return;
    await o.host.context.addInitScript(() => {
      /** @type {any} */ (window).__closed = 0;
      window.close = () => {
        /** @type {any} */ (window).__closed += 1;
      };
    });
    const page = await pageOf(o.windows.proposal(PROPOSAL.id));
    await page.getByRole("button", { name: "Open in dashboard" }).waitFor();
    assert.match(page.url(), /#\/proposal\/[^?]+\?window=1$/);
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Apply", exact: true })
      .click();
    await waitFor(
      async () =>
        (await page.evaluate(() => /** @type {any} */ (window).__closed)) === 1,
      "the window closing",
    );
    assert.equal(o.applied.length, 1);
  },
);

test(
  "ux:UX-tray-07 Apply on a proposal with plexus.yaml shows the confirm of proposals.md 2.1 before config.applyProposal",
  OPTS,
  async (t) => {
    const o = await openTray(t);
    if (!o) return;
    const page = await pageOf(o.windows.proposal(PROPOSAL.id));
    const view = page.locator(`[data-proposal="${PROPOSAL.id}"]`);
    await view.waitFor({ timeout: 15000 });
    await page.keyboard.press("Enter");
    await view.getByRole("button", { name: "Apply" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    const body = (await dialog.textContent()) ?? "";
    assert.ok(body.includes("plexus.yaml"), body);
    assert.equal(o.applied.length, 0, "nothing is applied before the confirm");
    await dialog.getByRole("button", { name: "Apply" }).click();
    await waitFor(() => o.applied.length === 1, "config.applyProposal");
    assert.deepEqual(o.applied[0], {
      id: PROPOSAL.id,
      confirm: PROPOSAL.sha256,
    });
    assert.ok(
      o.clients.every((c) => c === "tray"),
      o.clients.join(),
    );
  },
);

test(
  "ux:UX-tray-09 Open in app window shows the dashboard board without a pairing link; its requests carry X-Plexus-Client: tray and an approval made in it is recorded via: tray",
  OPTS,
  async (t) => {
    const o = await openTray(t);
    if (!o) return;
    const a = makeAction(id("09"), o.now);
    o.actions.set(a.id, a);
    const page = await pageOf(o.windows.app());
    await boardShown(o, page);
    assert.equal(page.url(), `${o.baseUrl}/`);
    assert.equal(
      await page.locator("text=This browser is not signed in").count(),
      0,
    );
    const api = o.host.sent.filter((s) =>
      new URL(s.url).pathname.startsWith("/api/"),
    );
    assert.ok(api.length > 0);
    for (const s of o.host.sent) {
      assert.ok(!new URL(s.url).pathname.startsWith("/pair"), s.url);
    }
    for (const s of api) {
      assert.equal(s.client, "tray", s.url);
      assert.equal(s.bearer, true, s.url);
    }
    for (const s of o.host.sent.filter((x) => !x.url.includes("/api/"))) {
      assert.equal(s.bearer, false, s.url);
    }

    await page.evaluate((h) => {
      location.hash = h;
    }, `#/action/${a.id}`);
    await drawn(page, a.id);
    await approveButton(page).click();
    await waitFor(() => o.approvals.length === 1, "outbox.approve");
    assert.equal(o.approvals[0].via, "tray");
    assert.ok(
      o.clients.every((c) => c === "tray"),
      o.clients.join(),
    );
  },
);

test(
  "ux:UX-tray-10 a renderer in each window cannot read the user token or call Node APIs, and stays on the server's origin",
  OPTS,
  async (t) => {
    const o = await openTray(t);
    if (!o) return;
    const a = makeAction(id("10"), o.now);
    o.actions.set(a.id, a);
    const pages = [
      await pageOf(o.windows.app()),
      await pageOf(o.windows.approval(a.id)),
      await pageOf(o.windows.proposal(PROPOSAL.id)),
    ];
    await boardShown(o, pages[0]);
    await drawn(pages[1], a.id);
    await pages[2]
      .locator(`[data-proposal="${PROPOSAL.id}"]`)
      .waitFor({ timeout: 15000 });

    for (const page of pages) {
      const r = await page.evaluate(async () => {
        const g = /** @type {any} */ (globalThis);
        const res = await fetch("/api/q/board.show", {
          headers: { "X-Plexus-Client": "dashboard" },
        });
        return {
          node: [
            typeof g.require,
            typeof g.process,
            typeof g.module,
            typeof g.Buffer,
            typeof g.global,
            typeof g.electron,
          ],
          status: res.status,
          fetched: JSON.stringify([...res.headers]) + (await res.text()),
          visible: [
            document.documentElement.outerHTML,
            document.cookie,
            JSON.stringify({ ...localStorage }),
            JSON.stringify({ ...sessionStorage }),
            performance
              .getEntries()
              .map((e) => e.name)
              .join("\n"),
            location.href,
            JSON.stringify(Object.keys(g)),
          ].join("\n"),
        };
      });
      assert.deepEqual(r.node, Array(6).fill("undefined"));
      assert.equal(r.status, 200, "signed in by the main process");
      assert.ok(!r.fetched.includes(USER_TOKEN));
      assert.ok(!r.visible.includes(USER_TOKEN));
    }

    // Every request and response the pages saw.
    assert.ok(o.host.seen.length > 0);
    for (const s of o.host.seen) {
      const text = JSON.stringify(s);
      assert.ok(!text.includes(USER_TOKEN), s.url);
      assert.ok(
        !Object.keys(s.pageHeaders).some(
          (k) => k.toLowerCase() === "authorization",
        ),
        s.url,
      );
      if (s.status !== 0) {
        assert.equal(s.headers["Content-Security-Policy"], CSP, s.url);
      }
    }
    assert.deepEqual(o.cspErrors, [], "the dashboard runs under the CSP");
    assert.deepEqual(o.host.errors, [], "every request was served");

    // A page that tries to leave the origin stays; the link goes to the browser.
    const page = pages[1];
    await page.evaluate(() => {
      location.href = "https://example.invalid/steal";
    });
    await waitFor(() => o.host.external.length === 1, "the default browser");
    assert.deepEqual(o.host.external, ["https://example.invalid/steal"]);
    assert.ok(page.url().startsWith(`${o.baseUrl}/`), page.url());
    assert.ok(!o.logs.join("\n").includes(USER_TOKEN));
  },
);

/**
 * The names of the controls that take focus on each Tab, from `start`
 * until the first one repeats.
 * @param {import("@playwright/test").Page} page
 * @param {string} start A selector for the element to start from.
 */
async function tabOrder(page, start) {
  await page.locator(start).focus();
  /** @type {string[]} */
  const names = [];
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    const name = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return "";
      return (
        el.getAttribute("aria-label") ||
        (el.matches("input, textarea") ? "note" : "") ||
        (el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40)
      );
    });
    if (names.includes(name)) break;
    names.push(name);
  }
  return names;
}

/** @param {string[]} names @param {string[]} order */
const inOrder = (names, order) => {
  const at = order.map((n) => names.indexOf(n));
  return at.every((i, k) => i >= 0 && (k === 0 || i > at[k - 1]));
};

test(
  "plan:TR-3-13 Tab order in the approval window is content, note, Open in dashboard, Reject, Approve and send",
  OPTS,
  async (t) => {
    const o = await openTray(t);
    if (!o) return;
    const a = makeAction(id("13"), o.now);
    o.actions.set(a.id, a);
    const page = await pageOf(o.windows.approval(a.id));
    await drawn(page, a.id);
    const names = await tabOrder(page, "[data-exact]");
    assert.ok(
      inOrder(names, [
        "note",
        "Open in dashboard",
        "Reject",
        "Approve and send",
      ]),
      names.join(" | "),
    );
  },
);

test(
  "plan:TR-3-14 Tab order in the proposal window is the file blocks, Open in dashboard, Reject, Apply",
  OPTS,
  async (t) => {
    const o = await openTray(t);
    if (!o) return;
    const page = await pageOf(o.windows.proposal(PROPOSAL.id));
    await page.getByRole("button", { name: "Apply", exact: true }).waitFor();
    // From the view's start: its Rendered text is a `pre` too, so the start is the section.
    const names = await tabOrder(page, `[data-proposal="${PROPOSAL.id}"]`);
    assert.ok(
      inOrder(names, ["Open in dashboard", "Reject…", "Apply"]),
      names.join(" | "),
    );
  },
);

test(
  "plan:TR-3-15 the windows follow the OS light or dark appearance",
  OPTS,
  async (t) => {
    const o = await openTray(t);
    if (!o) return;
    const a = makeAction(id("14"), o.now);
    o.actions.set(a.id, a);
    const page = await pageOf(o.windows.approval(a.id));
    await drawn(page, a.id);
    const bg = () =>
      page.evaluate(() =>
        getComputedStyle(document.documentElement)
          .getPropertyValue("--px-bg")
          .trim(),
      );
    await page.emulateMedia({ colorScheme: "dark" });
    assert.equal(await bg(), "#2e3440");
    await page.emulateMedia({ colorScheme: "light" });
    assert.equal(await bg(), "#f7f7f5");
  },
);

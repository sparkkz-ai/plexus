// The harness for the UX acceptance scenarios (`UX-<file>-<nn>`, plan DB-0).
// `openPairedPage(t)` starts a real server in temporary folders with the fake
// host, runtime and integration plugins, pairs a headless Chromium page with
// it through `/pair` (spec/api/http.md 5), and resolves once the page is on
// the dashboard root. Everything closes after the test: the browser first,
// then the server, then the folders.
//
// A scenario is a `node:test` case named `ux:<id>` in a `*.ux.js` file, run by
// `npm run test:ux`:
//
//   test("ux:UX-board-01 ...", { timeout: UX_TIMEOUT_MS }, async (t) => {
//     const ux = await openPairedPage(t);
//     if (!ux) return; // Chromium is not installed: skipped.
//     await ux.page.goto(`${ux.baseUrl}/#/board`);
//   });

import fs from "node:fs";
import { createRequire } from "node:module";
import { USER_TOKEN as USER_TOKEN_ACCOUNT } from "../../../src/core/secrets/store.js";
import { openServerHarness, USER_TOKEN } from "../../core/server/harness.js";
import { fakeDef } from "../../core/supervisor/harness.js";
import { createMemorySecretStore } from "../../helpers/index.js";

/** A test timeout that covers server start, plugins and the browser. */
export const UX_TIMEOUT_MS = 90000;

/** The skip message when Playwright or its Chromium is not installed. */
export const BROWSER_MISSING =
  "Chromium for Playwright is not installed; UX scenario skipped. Run: npx playwright install chromium";

/** The value the fake integration plugin gets for its `token` secret. */
export const FAKE_TOKEN = "integration-fake-token";

const require = createRequire(import.meta.url);
/** @type {{ commands: { name: string, effect: string, args: any }[] }} */
const REGISTRY = require("../../../src/core/registry/registry.json");

/**
 * @typedef {object} PairedPage
 * @property {import("../../core/server/harness.js").ServerHarness} h The
 *   server harness: folders, injected clock and ids, `put`, `read`, `db`.
 * @property {any} server The running server (`startServer`'s handle).
 * @property {string} baseUrl `http://127.0.0.1:<port>`.
 * @property {import("@playwright/test").Browser} browser
 * @property {import("@playwright/test").BrowserContext} context
 * @property {import("@playwright/test").Page} page Paired, on `/`.
 * @property {(name: string, args?: Record<string, any>) => Promise<{ status: number, body: any }>} call
 *   Calls a command from the page with its cookie, as the dashboard does.
 * @property {() => Promise<string>} pairingLink A fresh `/pair` link.
 */

/**
 * Playwright's Chromium, or null when it cannot be loaded or is not installed.
 * @returns {Promise<import("@playwright/test").BrowserType | null>}
 */
export async function loadChromium() {
  try {
    const { chromium } = await import("@playwright/test");
    return fs.existsSync(chromium.executablePath()) ? chromium : null;
  } catch {
    return null;
  }
}

/**
 * Opens a page paired with a fresh server, or skips `t` and resolves with
 * null when Chromium is not installed.
 * @param {import("node:test").TestContext} t
 * @param {{ server?: Record<string, any>, setup?: boolean }} [options]
 *   `server`: extra `startServer` options, such as `handlers` or `plugins`.
 *   `setup`: leave first-run setup unseen, so the first load may open
 *   `#/setup` (ux/settings.md 4); by default it is marked seen.
 * @returns {Promise<PairedPage | null>}
 */
export async function openPairedPage(t, options = {}) {
  const chromium = await loadChromium();
  if (!chromium) {
    t.diagnostic(BROWSER_MISSING);
    t.skip(BROWSER_MISSING);
    return null;
  }
  const browser = await chromium.launch({ headless: true });
  // Registered before the server harness's hook, so it runs first.
  t.after(() => browser.close());

  const h = await openServerHarness(t);
  const server = await h.start({
    plugins: ["host", "runtime", "integration"].map((iface) =>
      fakeDef(/** @type {"host" | "runtime" | "integration"} */ (iface)),
    ),
    resolveSecret: () => FAKE_TOKEN,
    // The real credential source, so the pairing cookie authenticates.
    credentials: undefined,
    secrets: createMemorySecretStore({ [USER_TOKEN_ACCOUNT]: USER_TOKEN }),
    ...options.server,
  });
  const baseUrl = `http://127.0.0.1:${server.port}`;

  const pairingLink = async () => {
    const res = await fetch(`${baseUrl}/api/cmd/auth.pairingLink`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${USER_TOKEN}`,
        "Content-Type": "application/json",
        "X-Plexus-Client": "cli",
      },
      body: "{}",
    });
    const body = await res.json();
    if (body?.ok !== true) {
      throw new Error(`auth.pairingLink failed: ${JSON.stringify(body)}`);
    }
    return /** @type {string} */ (body.result.url);
  };

  const context = await browser.newContext({
    baseURL: baseUrl,
    locale: "en-GB",
    timezoneId: "UTC",
  });
  // The page's clock starts at the server's injected time.
  await context.clock.install({ time: h.clock.nowMs() });
  if (!options.setup) {
    await context.addInitScript(() => {
      localStorage.setItem("px.setup.seen", "1");
    });
  }
  const page = await context.newPage();
  await page.goto(await pairingLink());
  await page.waitForURL(`${baseUrl}/`);

  /** @type {PairedPage["call"]} */
  const call = (name, args = {}) => {
    const command = REGISTRY.commands.find((c) => c.name === name);
    if (!command) throw new Error(`no command ${name} in the registry`);
    const read = command.effect === "read";
    /** @type {string} */
    let url = `/api/${read ? "q" : "cmd"}/${name}`;
    if (read) {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(args)) {
        query.set(
          key,
          typeof value === "string" ? value : JSON.stringify(value),
        );
      }
      if (query.size > 0) url += `?${query}`;
    }
    return page.evaluate(
      async ({ url, read, args }) => {
        const res = await fetch(url, {
          method: read ? "GET" : "POST",
          headers: {
            "X-Plexus-Client": "dashboard",
            ...(read ? {} : { "Content-Type": "application/json" }),
          },
          body: read ? undefined : JSON.stringify(args),
        });
        return { status: res.status, body: await res.json() };
      },
      { url, read, args },
    );
  };

  return { h, server, baseUrl, browser, context, page, call, pairingLink };
}

/**
 * Opens a card popup part by its toggle, when it is collapsed (ux/board.md
 * section 3.2: most parts start collapsed).
 * @param {import("@playwright/test").Locator} popup
 * @param {string} name The part's `data-section`.
 */
export async function openPart(popup, name) {
  const toggle = popup.locator(
    `[data-section="${name}"] > header .px-part-toggle`,
  );
  await toggle.waitFor();
  if ((await toggle.getAttribute("aria-expanded")) !== "true") {
    await toggle.click();
  }
}

// Settings > Storage, Backup and Doctor, sign-in and pairing, the
// signed-out modal and first-run setup: acceptance scenarios UX-settings-06
// to UX-settings-11 (plan DB-8), run by `npm run test:ux` through the DB-0
// harness.

import assert from "node:assert/strict";
import test from "node:test";
import { waitFor } from "../../core/server/harness.js";
import { openPairedPage, openPart, UX_TIMEOUT_MS } from "../harness/index.js";

const SHA = "a".repeat(64);
const SIGNED_OUT = "You have been signed out";
const EXPIRED =
  "This sign-in link has expired or was already used. Open a new one from the tray menu or with plexus open.";
const REFUSED = "That is not a sign-in link for this Plexus.";

/**
 * Collects the JSON bodies of the page's `POST /api/cmd/<name>` requests.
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

/**
 * Counts the page's requests to a command, read or write.
 * @param {import("@playwright/test").Page} page
 * @param {string} name
 */
function requests(page, name) {
  const seen = { count: 0 };
  page.on("request", (req) => {
    const path = new URL(req.url()).pathname;
    if (path === `/api/q/${name}` || path === `/api/cmd/${name}`) seen.count++;
  });
  return seen;
}

test("ux:UX-settings-06 Back up now calls backup.create with the chosen folder and lists the files; Restore is not offered", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {any[]} */
  const sent = [];
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "backup.create": async (/** @type {any} */ args) => {
          sent.push(args);
          return {
            path: "/backups/plexus-backup-20270303T100000",
            bundle: "data.bundle",
            config_bundle: "config.bundle",
            database: "state.db",
            attachments: true,
            bytes: 2048,
            at: "2027-03-03T10:00:00+00:00",
          };
        },
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/settings/backup`);
  const tab = page.getByRole("region", { name: "Backup" });
  await tab.getByText("No backup yet").waitFor();
  assert.equal(
    await page.getByRole("button", { name: /restore/i }).count(),
    0,
    "no Restore control",
  );
  await tab.getByText("plexus restore <dir>").waitFor();

  await tab.getByRole("button", { name: "Back up now" }).click();
  const dialog = page.getByRole("dialog", { name: "Back up now" });
  await dialog.getByLabel("Folder").fill("/backups");
  assert.equal(
    await dialog.getByLabel("Include attachments").isChecked(),
    true,
  );
  await dialog.getByRole("button", { name: "Back up", exact: true }).click();
  await dialog.getByText("/backups/plexus-backup-20270303T100000").waitFor();
  for (const file of ["data.bundle", "config.bundle", "state.db"]) {
    await dialog.getByText(file, { exact: true }).waitFor();
  }
  assert.deepEqual(sent, [{ dir: "/backups", no_attachments: false }]);
});

test("ux:UX-settings-07 doctor findings sort error, warn, info; Copy copies a fix without running it", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const FIX = "plexus plugin enable integration-github";
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "doctor.run": async () => ({
          ok: false,
          findings: [
            { check: "a", severity: "info", message: "info one", fix: null },
            {
              check: "backup",
              severity: "warn",
              message: "last backup 9 days ago (threshold 7)",
              fix: "plexus backup <dir>",
            },
            {
              check: "plugins",
              severity: "error",
              message: "plugin integration-github disabled after 3 crashes",
              fix: FIX,
            },
            { check: "b", severity: "info", message: "info two", fix: null },
          ],
        }),
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/settings/doctor`);
  const tab = page.getByRole("region", { name: "Doctor" });
  const rows = tab.locator("[data-finding]");
  await rows.first().waitFor();
  assert.deepEqual(
    await rows.evaluateAll((els) =>
      els.map((e) => e.getAttribute("data-finding")),
    ),
    ["error", "warn"],
  );
  await tab.getByText("2 info findings").waitFor();
  assert.equal(await tab.getByText("info one").isVisible(), false);
  await tab.getByRole("button", { name: "Show all" }).click();
  await tab.getByText("info one").waitFor();

  await page.evaluate(() => {
    /** @type {any} */ (window).copied = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (/** @type {string} */ text) => {
          /** @type {any} */ (window).copied.push(text);
        },
      },
    });
  });
  /** @type {string[]} */
  const posts = [];
  page.on("request", (req) => {
    if (req.method() === "POST") posts.push(req.url());
  });
  await rows.first().getByRole("button", { name: "Copy" }).click();
  await waitFor(
    async () =>
      (await page.evaluate(() => /** @type {any} */ (window).copied.length)) >
      0,
    "the fix is copied",
  );
  assert.deepEqual(
    await page.evaluate(() => /** @type {any} */ (window).copied),
    [FIX],
  );
  assert.deepEqual(posts, [], "Copy runs no command");
});

test("ux:UX-settings-08 a valid pairing link sets the cookie and leaves no code in the address bar; a used link shows the expired text and sets no cookie", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { browser, baseUrl } = ux;
  const link = await ux.pairingLink();

  const first = await browser.newContext({ baseURL: baseUrl });
  const page = await first.newPage();
  await page.goto(link);
  await page.waitForURL(`${baseUrl}/`);
  assert.equal(page.url().includes("code"), false);
  const cookies = await first.cookies();
  const session = cookies.find((c) => c.name === "plexus_session");
  assert.ok(session, "the session cookie is set");
  assert.equal(session.httpOnly, true);
  assert.equal(session.sameSite, "Strict");

  for (const url of [link, `${baseUrl}/pair?code=unknown`]) {
    const other = await browser.newContext({ baseURL: baseUrl });
    const again = await other.newPage();
    const res = await again.goto(url);
    assert.equal(res?.status(), 403);
    await again.getByText(EXPIRED).waitFor();
    assert.deepEqual(await other.cookies(), [], "no cookie");
  }
});

test("ux:UX-settings-09 the sign-in screen refuses a pasted link with another origin or a path other than /pair", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { browser, baseUrl } = ux;
  const context = await browser.newContext({ baseURL: baseUrl });
  const page = await context.newPage();
  await page.goto(`${baseUrl}/signin`);
  const field = page.getByLabel("Paste a sign-in link");
  const link = await ux.pairingLink();
  const code = new URL(link).searchParams.get("code");
  for (const bad of [
    `http://example.com/pair?code=${code}`,
    `${baseUrl}/other?code=${code}`,
  ]) {
    await page.goto(`${baseUrl}/signin`);
    await field.fill(bad);
    await page.getByRole("button", { name: "Go" }).click();
    await page.getByText(REFUSED).waitFor();
    assert.equal(new URL(page.url()).pathname, "/signin");
  }
  await page.goto(`${baseUrl}/signin`);
  await field.fill(link);
  await page.getByRole("button", { name: "Go" }).click();
  await page.waitForURL(`${baseUrl}/`);
});

test("ux:UX-settings-10 a 401 while a section edit is unsaved shows the signed-out modal and keeps the text", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/card/job:node22`);
  const popup = page.getByTestId("popup");
  const where = popup.locator('[data-section="Where I am"]');
  // Parts other than Summary and In flight start collapsed (UX-board-popup-08).
  await openPart(popup, "Where I am");
  await where.getByText("Unit tests pass locally on Node 22.").waitFor();
  await where.getByRole("button", { name: "Edit" }).click();
  const box = where.getByRole("textbox", { name: "Where I am" });
  const TEXT = "Half-written note that must survive.";
  await box.fill(TEXT);

  const out = await ux.call("auth.signOut");
  assert.equal(out.status, 200);
  await box.press("Control+Enter");
  await page.getByRole("alertdialog", { name: SIGNED_OUT }).waitFor();
  assert.equal(new URL(page.url()).pathname, "/");
  assert.equal(new URL(page.url()).hash, "#/card/job:node22");
  assert.equal(await box.inputValue(), TEXT);
});

test("ux:UX-settings-11 a first load with a missing secret opens #/setup; Done is enabled with warnings; Done or Skip stops it opening again", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t, {
    setup: true,
    server: {
      handlers: {
        "host.status": async () => ({
          host: "host-fake",
          runtime: "runtime-fake",
          capabilities: {
            spawn: "none",
            wake: "none",
            completion_push: false,
            whoami_env: [],
          },
          state: "ready",
        }),
        "plugin.list": async () => ({
          plugins: ["host-fake", "runtime-fake", "integration-fake"].map(
            (id) => ({
              id,
              interface: id.split("-")[0],
              package: null,
              version: "1.0.0",
              protocol: 1,
              state: "ready",
              crashes_10m: 0,
              last_error: null,
            }),
          ),
        }),
        "secret.list": async () => ({
          secrets: [
            {
              name: "github_token",
              declared_by: ["integration-fake"],
              present: false,
              backend: "keychain",
            },
          ],
        }),
        "doctor.run": async () => ({
          ok: true,
          findings: [
            {
              check: "secrets",
              severity: "warn",
              message: "secret github_token missing",
              fix: "plexus secret set github_token",
            },
          ],
        }),
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.waitForURL(`${baseUrl}/#/setup`);
  const setup = page.getByRole("region", { name: "Set up Plexus" });
  await setup.getByText("secret github_token missing").waitFor();
  const done = setup.getByRole("button", { name: "Done" });
  await waitFor(async () => await done.isEnabled(), "Done is enabled");
  await done.click();
  await page.waitForURL(`${baseUrl}/#/board`);
  assert.equal(
    await page.evaluate(() => localStorage.getItem("px.setup.seen")),
    "1",
  );

  const checks = requests(page, "secret.list");
  await page.goto(`${baseUrl}/`);
  await page
    .getByTestId("screen")
    .locator('[data-state="ready"]')
    .first()
    .waitFor();
  assert.equal(checks.count, 0, "setup is not checked again after Done");
  assert.equal(new URL(page.url()).hash, "");

  await page.evaluate(() => localStorage.removeItem("px.setup.seen"));
  await page.goto(`${baseUrl}/`);
  await page.waitForURL(`${baseUrl}/#/setup`);
  await setup.getByRole("button", { name: "Skip for now" }).click();
  await page.waitForURL(`${baseUrl}/#/board`);
  checks.count = 0;
  await page.goto(`${baseUrl}/`);
  await page
    .getByTestId("screen")
    .locator('[data-state="ready"]')
    .first()
    .waitFor();
  assert.equal(checks.count, 0, "setup is not checked again after Skip");
});

test("plan:DB-8-5 a storage.compactHistory link shows the dry run and Run sends its plan hash", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {any[]} */
  const sent = [];
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "storage.compactHistory": async (/** @type {any} */ args) => {
          sent.push(args);
          return {
            applied: args.plan === SHA,
            plan_sha256: SHA,
            paths: ["jobs/*/runs/*/attachments/**"],
            commits_rewritten: 12,
            bytes_reclaimable: 500_000_000,
          };
        },
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  const paths = encodeURIComponent(
    JSON.stringify(["jobs/*/runs/*/attachments/**"]),
  );
  await page.goto(`${baseUrl}/#/cmd/storage.compactHistory?paths=${paths}`);
  const section = page.getByRole("region", { name: "Command link" });
  const dry = section.locator("[data-dry-run]");
  await dry.getByText("12 commits rewritten").waitFor();
  await dry.getByText("500.0 MB reclaimable").waitFor();
  await dry.getByText("jobs/*/runs/*/attachments/**").waitFor();
  assert.deepEqual(sent, [{ paths: ["jobs/*/runs/*/attachments/**"] }]);
  assert.equal(await section.locator("#px-cmd-plan").inputValue(), SHA);

  await section.getByRole("button", { name: "Run" }).click();
  await section.getByText("done.").waitFor();
  assert.deepEqual(sent[1], {
    paths: ["jobs/*/runs/*/attachments/**"],
    plan: SHA,
  });
});

test("plan:DB-8-6 the Storage tab shows each area as text and saves the threshold and changed retention values with config.set", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "storage.report": async () => ({
          areas: {
            git: 300_000_000,
            attachments: 900_000_000,
            database: 100_000_000,
            logs: 100_000_000,
          },
          total: 1_400_000_000,
          threshold: 2_000_000_000,
          warn: false,
        }),
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  const sent = calls(page, "config.set");
  await page.goto(`${baseUrl}/#/settings/storage`);
  const tab = page.getByRole("region", { name: "Storage" });
  await tab
    .getByText("Data folder 1.4 GB of 2.0 GB warning threshold")
    .waitFor();
  for (const text of [
    "git 300.0 MB",
    "attachments 900.0 MB",
    "database 100.0 MB",
    "logs 100.0 MB",
  ]) {
    await tab.getByText(text, { exact: true }).waitFor();
  }
  await tab.getByText("plexus compact --history").waitFor();

  const threshold = tab.getByLabel("Warning threshold (GB)");
  assert.equal(await threshold.inputValue(), "2");
  await threshold.fill("3");
  await tab.getByRole("button", { name: "Save threshold" }).click();
  await waitFor(() => sent.length === 1, "the threshold is saved");
  assert.deepEqual(sent[0], { key: "storage.warn_size_gb", value: 3 });

  const logs = tab.getByLabel("logs days");
  assert.equal(await logs.inputValue(), "90");
  await logs.fill("30");
  await tab.getByRole("button", { name: "Save retention" }).click();
  await waitFor(() => sent.length === 2, "the retention value is saved");
  assert.deepEqual(sent[1], { key: "retention.logs_days", value: 30 });
});

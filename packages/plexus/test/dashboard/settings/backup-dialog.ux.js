// The Back up now dialog (spec ux/settings.md section 1.5): the remembered
// folder, the Choose… button, the pruned folders and the layout. Set
// PX_SHOT_DIR to a folder to also save screenshots of the dialog.

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

const LONG = "/Volumes/External/Backups/plexus/a/very/long/folder/path/to/read";
const RESULT = {
  path: "/backups/plexus-backup-20270303T100000Z",
  bundle: "data.bundle",
  config_bundle: "config.bundle",
  database: "state.db",
  attachments: true,
  bytes: 2048,
  at: "2027-03-03T10:00:00+00:00",
  pruned: [],
  warnings: [],
};

/**
 * @param {import("@playwright/test").Page} page
 * @param {string} name
 */
async function shot(page, name) {
  const dir = process.env.PX_SHOT_DIR;
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) });
}

test("ux:UX-settings-backup-01 the dialog prefills the last folder; Choose… fills the field from backup.pickFolder and a cancel leaves it", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {any[]} */
  const picks = [{ dir: "/chosen/folder" }, { dir: null }];
  /** @type {any[]} */
  const asked = [];
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "backup.pickFolder": async (/** @type {any} */ args) => {
          asked.push(args);
          return picks.shift();
        },
        "backup.create": async () => RESULT,
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await ux.h.db((db) =>
    db
      .prepare("INSERT INTO meta (key, value) VALUES ('last_backup_dir', ?)")
      .run("/backups"),
  );
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.goto(`${baseUrl}/#/settings/backup`);
  await page
    .getByRole("region", { name: "Backup" })
    .getByRole("button", { name: "Back up now" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Back up now" });
  const folder = dialog.getByLabel("Folder");
  await page.waitForFunction(
    () =>
      /** @type {HTMLInputElement} */ (document.getElementById("px-backup-dir"))
        .value === "/backups",
  );

  await dialog.getByRole("button", { name: "Choose…" }).click();
  await page.waitForFunction(
    () =>
      /** @type {HTMLInputElement} */ (document.getElementById("px-backup-dir"))
        .value === "/chosen/folder",
  );
  await dialog.getByRole("button", { name: "Choose…" }).click();
  await page.waitForFunction(() => !document.querySelector("button:disabled"));
  assert.equal(await folder.inputValue(), "/chosen/folder");
  assert.deepEqual(asked, [{ start: "/backups" }, { start: "/chosen/folder" }]);

  await folder.fill(LONG);
  await shot(page, "backup-dialog-after");
  const box = await folder.boundingBox();
  const dialogBox = await page.locator(".px-dialog").boundingBox();
  assert.ok(box && dialogBox);
  assert.ok(
    box.width > dialogBox.width / 2,
    `the field fills the dialog: ${box.width} of ${dialogBox.width}`,
  );
});

test("ux:UX-settings-backup-01 a failed dialog disables Choose… with the reason as its tooltip; the field stays editable", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t, {
    server: {
      handlers: {
        "backup.pickFolder": async () => {
          const { CommandError } = await import(
            "../../../src/core/registry/errors.js"
          );
          throw new CommandError("unavailable", "zenity was not found.");
        },
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/settings/backup`);
  await page
    .getByRole("region", { name: "Backup" })
    .getByRole("button", { name: "Back up now" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Back up now" });
  const choose = dialog.getByRole("button", { name: "Choose…" });
  await choose.click();
  await page.waitForFunction(() =>
    document.querySelector("button[title='zenity was not found.']:disabled"),
  );
  assert.equal(await choose.isDisabled(), true);
  await dialog.getByLabel("Folder").fill("/typed");
  assert.equal(await dialog.getByLabel("Folder").inputValue(), "/typed");
});

test("ux:UX-settings-backup-01 the result lists the folders pruned and the warnings", {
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
            ...RESULT,
            pruned: ["/backups/plexus-backup-20270201T100000Z"],
            warnings: ["Could not delete /backups/plexus-backup-x: busy"],
          };
        },
      },
    },
  });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/settings/backup`);
  await page
    .getByRole("region", { name: "Backup" })
    .getByRole("button", { name: "Back up now" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Back up now" });
  await dialog.getByLabel("Folder").fill("/backups");
  await dialog.getByRole("button", { name: "Back up", exact: true }).click();
  await dialog.getByText("Older backups deleted:").waitFor();
  await dialog.getByText("/backups/plexus-backup-20270201T100000Z").waitFor();
  await dialog
    .getByText("Could not delete /backups/plexus-backup-x: busy")
    .waitFor();
  assert.deepEqual(sent, [{ dir: "/backups", no_attachments: false }]);
  await shot(page, "backup-dialog-result");
});

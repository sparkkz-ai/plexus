// Settings > Config files against a real server. Run by `npm run test:ux`.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

test("ux:UX-config-files-01 plexus.yaml is edited in Settings: a mistake is refused, a looser rule is marked, and the save is in effect", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl, h } = ux;
  const file = path.join(h.configDir, "plexus.yaml");
  await fs.appendFile(
    file,
    "host: fake\nruntime: fake\nplugins: [host-fake, runtime-fake]\n",
  );
  await page.goto(`${baseUrl}/#/settings/files`);
  const text = page.getByLabel("Text", { exact: true });
  await page.waitForFunction(() =>
    /** @type {any} */ (
      document.querySelector(".px-config-text")
    )?.value.includes("format_version"),
  );
  const before = await text.inputValue();
  assert.equal(before, await fs.readFile(file, "utf8"));
  const save = page.getByRole("button", { name: "Review and save…" });
  assert.equal(await save.isDisabled(), true);
  assert.equal(
    await page.getByRole("button", { name: "Delete…" }).isVisible(),
    false,
  );

  await text.fill(`${before}\nnonsense: 1\n`);
  await save.click();
  await page
    .locator(".px-config-status", { hasText: "additional properties" })
    .waitFor();
  assert.equal(await fs.readFile(file, "utf8"), before);

  await text.fill(`${before}\nproposals:\n  custom: auto\n`);
  await save.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Less safe:").waitFor();
  await dialog.getByText(/without asking you/).waitFor();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await page
    .locator(".px-config-status", { hasText: "In effect now." })
    .waitFor();
  assert.match(await fs.readFile(file, "utf8"), /custom: auto/);
});

test("ux:UX-config-files-02 a new file is added and deleted", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl, h } = ux;
  const rel = "custom/fragments/titles.md";
  const file = path.join(h.configDir, ...rel.split("/"));
  await page.goto(`${baseUrl}/#/settings/files`);
  const pick = page.getByLabel("File", { exact: true });
  await pick.locator("option", { hasText: "New file…" }).waitFor({
    state: "attached",
  });
  await pick.selectOption({ label: "New file…" });
  await page.getByLabel("Path of the new file").fill(rel);
  await page
    .getByLabel("Text", { exact: true })
    .fill("---\nroles: [worker]\n---\nUse short titles.\n");
  await page.getByRole("button", { name: "Review and save…" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Adds the instructions titles.").waitFor();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await page
    .locator(".px-config-status", { hasText: "Restart Plexus" })
    .waitFor();
  assert.match(await fs.readFile(file, "utf8"), /short titles/);
  assert.equal(await pick.inputValue(), rel);

  await page.getByRole("button", { name: "Delete…" }).click();
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await page.waitForFunction(
    (p) => ![...document.querySelectorAll("option")].some((o) => o.value === p),
    rel,
  );
  await assert.rejects(fs.stat(file));
});

test("ux:UX-config-files-03 a file whose built-in version changed shows the built-in text, and Keep mine clears the notice without losing unsaved text", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl, h, call } = ux;
  const rel = "custom/roles/worker.md";
  const file = path.join(h.configDir, ...rel.split("/"));
  const saved = await call("config.saveFile", { path: rel, text: "# Mine\n" });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  // As after an update of Plexus: the text it replaced was another one.
  await h.db((db) =>
    db
      .prepare(
        "UPDATE meta SET value = json_set(value, ?, ?) WHERE key = 'override_bases'",
      )
      .run(`$."${rel}".base`, "0".repeat(64)),
  );

  await page.goto(`${baseUrl}/#/settings/files`);
  const pick = page.getByLabel("File", { exact: true });
  const marked = pick.locator("option", { hasText: "(built-in changed)" });
  await marked.waitFor({ state: "attached" });
  const notice = page.getByText(
    "The built-in version changed since you wrote this.",
  );
  assert.equal(await notice.isVisible(), false);
  await pick.selectOption(rel);
  await notice.waitFor();
  await page.getByText("Show the built-in version").click();
  await page
    .locator(".px-config-built-in", { hasText: "report" })
    .first()
    .waitFor();

  const text = page.getByLabel("Text", { exact: true });
  await text.fill("# Mine, not saved yet\n");
  await page.getByRole("button", { name: "Keep mine" }).click();
  await notice.waitFor({ state: "hidden" });
  await marked.waitFor({ state: "detached" });
  assert.equal(await pick.inputValue(), rel);
  assert.equal(await text.inputValue(), "# Mine, not saved yet\n");
  assert.equal(await fs.readFile(file, "utf8"), "# Mine\n");
});

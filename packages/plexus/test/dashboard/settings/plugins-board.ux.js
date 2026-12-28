// Settings > Plugins and packages, Board and Appearance, and the package.add
// command link preview: acceptance scenarios UX-settings-03 and
// UX-settings-12 (plan DB-7b), run by `npm run test:ux` through the DB-0
// harness.

import assert from "node:assert/strict";
import test from "node:test";
import { CommandError } from "../../../src/core/registry/errors.js";
import { waitFor } from "../../core/server/harness.js";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

const SOURCE = "example-team-pack@1.2.0";
const HASH_1 = "a".repeat(64);
const HASH_2 = "b".repeat(64);

/** The `package.inspect` plan of the test package. */
const PLAN = {
  id: "example-team-pack",
  version: "1.2.0",
  plugins: [{ id: "integration-example", interface: "integration" }],
  secrets: ["example_token"],
  skills: ["skills/release-notes"],
  job_types: ["job-types/review.yaml"],
  renderers: [{ kind: "example-card", module: "ui/example-card.js" }],
  env_passthrough: [{ plugin: "integration-example", names: ["HTTPS_PROXY"] }],
  agent_policy: [
    { action: { tool: "Bash" }, effect: "ask", roles: ["worker", "poll"] },
  ],
  schedules: [
    {
      id: "source:example-team-pack/triage",
      skill: "triage-issues",
      interval: "1h",
      cron: null,
      mcp_read: [{ server: "github", tools: ["list_issues"] }],
    },
  ],
  plan_sha256: HASH_1,
};

/** The plan after the package changed: one more plugin, a new hash. */
const PLAN_2 = {
  ...PLAN,
  plugins: [
    ...PLAN.plugins,
    { id: "integration-extra", interface: "integration" },
  ],
  plan_sha256: HASH_2,
};

const INSTALLED = "2026-11-30T05:00:00+00:00";

/**
 * Fake plugin, package and secret commands. `package.add` refuses the first
 * install with `conflict` when `changeOnce` is set.
 * @param {{ changeOnce?: boolean }} [options]
 */
function packageServer(options = {}) {
  /** @type {Record<string, any[]>} */
  const calls = {
    inspect: [],
    add: [],
    remove: [],
    enable: [],
    disable: [],
    restart: [],
  };
  let changed = !options.changeOnce;
  /** @type {any[]} */
  let packages = [
    {
      id: "old-pack",
      version: "0.3.0",
      source: "npm",
      plugins: ["integration-old"],
      secrets: ["old_token"],
      installed: INSTALLED,
    },
  ];
  /** @type {any[]} */
  const plugins = [
    {
      id: "host-fake",
      interface: "host",
      package: "host-fake",
      version: "1.0.0",
      protocol: 1,
      state: "ready",
      crashes_10m: 0,
      last_error: null,
    },
    {
      id: "integration-old",
      interface: "integration",
      package: "old-pack",
      version: "0.3.0",
      protocol: 1,
      state: "disabled",
      crashes_10m: 3,
      last_error: "spawn failed",
    },
  ];
  /** @param {string} id */
  const plugin = (id) => {
    const p = plugins.find((x) => x.id === id);
    if (!p) throw new CommandError("not_found", `No plugin ${id}`);
    return p;
  };
  const handlers = {
    "plugin.list": async () => ({ plugins: structuredClone(plugins) }),
    "package.list": async () => ({ packages: structuredClone(packages) }),
    "plugin.enable": async (/** @type {any} */ args) => {
      calls.enable.push(args);
      const p = plugin(args.id);
      p.state = "ready";
      p.crashes_10m = 0;
      return structuredClone(p);
    },
    "plugin.disable": async (/** @type {any} */ args) => {
      calls.disable.push(args);
      const p = plugin(args.id);
      p.state = "disabled";
      return structuredClone(p);
    },
    "plugin.restart": async (/** @type {any} */ args) => {
      calls.restart.push(args);
      return structuredClone(plugin(args.id));
    },
    "package.inspect": async (/** @type {any} */ args) => {
      calls.inspect.push(args);
      return structuredClone(changed ? PLAN_2 : PLAN);
    },
    "package.add": async (/** @type {any} */ args) => {
      calls.add.push(args);
      if (!changed) {
        changed = true;
        throw new CommandError("conflict", "The package changed", {
          plan: structuredClone(PLAN_2),
        });
      }
      const pkg = {
        id: PLAN.id,
        version: PLAN.version,
        source: "npm",
        plugins: PLAN_2.plugins.map((p) => p.id),
        secrets: PLAN.secrets,
        installed: INSTALLED,
      };
      packages = [...packages, pkg];
      return structuredClone(pkg);
    },
    "package.remove": async (/** @type {any} */ args) => {
      calls.remove.push(args);
      packages = packages.filter((p) => p.id !== args.id);
      return { removed: true };
    },
    "secret.list": async () => ({
      secrets: [
        {
          name: "example_token",
          declared_by: ["integration-example"],
          present: false,
          backend: "keychain",
        },
      ],
    }),
  };
  return { calls, handlers };
}

/**
 * The text of the plan shown in `scope`.
 * @param {import("@playwright/test").Locator} scope
 */
async function planText(scope) {
  const plan = scope.getByRole("region", { name: "Package plan" });
  await plan.waitFor();
  return (await plan.textContent()) ?? "";
}

/** @param {string} text */
function assertWholePlan(text) {
  for (const part of [
    "This package runs code as you. It is not sandboxed.",
    "integration-example",
    "These secrets will be passed to the plugin.",
    "example_token",
    "example-card",
    "ui/example-card.js",
    "These modules run in this page with your session.",
    "HTTPS_PROXY",
    "These variables from your environment will be passed to the plugin.",
    "ask",
    "worker",
    "poll",
    "Bash",
    "triage-issues",
    "every 1h",
    "list_issues",
    "These run agent sessions on a schedule.",
    "skills/release-notes",
    "job-types/review.yaml",
  ]) {
    assert.ok(text.includes(part), `plan lacks "${part}": ${text}`);
  }
}

test("ux:UX-settings-03 Add package previews plugins, secrets, renderers, environment, agent rules and schedules; Install sends the plan hash and a conflict shows the new plan", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = packageServer({ changeOnce: true });
  const ux = await openPairedPage(t, { server: { handlers: fake.handlers } });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/settings/plugins`);
  await page.getByRole("button", { name: "Add package…" }).click();

  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  const install = dialog.getByRole("button", { name: "Install" });
  assert.equal(await install.isDisabled(), true, "Install before the preview");
  await dialog.getByLabel("Package source").fill(SOURCE);
  await dialog.getByRole("button", { name: "Show plan" }).click();
  assertWholePlan(await planText(dialog));
  assert.deepEqual(fake.calls.inspect, [{ source: SOURCE }]);
  assert.equal(await install.isDisabled(), false);

  // The package changed since the preview: the new plan shows.
  await install.click();
  await waitFor(() => fake.calls.add.length === 1, "package.add");
  assert.deepEqual(fake.calls.add[0], { source: SOURCE, confirm: HASH_1 });
  await dialog.getByText("integration-extra").waitFor();
  assertWholePlan(await planText(dialog));

  // Installing the new plan sends its hash.
  await install.click();
  await waitFor(() => fake.calls.add.length === 2, "second package.add");
  assert.deepEqual(fake.calls.add[1], { source: SOURCE, confirm: HASH_2 });
  await dialog.waitFor({ state: "detached" });
  // Missing secrets are named in a toast.
  await page
    .getByTestId("toasts")
    .getByText(/example_token/)
    .first()
    .waitFor();
  await page
    .getByRole("cell", { name: "example-team-pack", exact: true })
    .waitFor();
});

test("ux:UX-settings-12 board.columns that fail board-config.schema.json cannot be saved; valid ones are saved with config.set", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  /** @type {any[]} */
  const sets = [];
  /** @type {any} */
  let columns = [
    { id: "reviews", title: "Reviews", match: { type: ["review"] } },
  ];
  const handlers = {
    "config.show": async () => ({
      values: { "board.columns": { value: columns, layer: "user" } },
    }),
    "config.set": async (/** @type {any} */ args) => {
      sets.push(args);
      columns = args.value;
      return { key: args.key, value: args.value, layer: "user" };
    },
  };
  const ux = await openPairedPage(t, { server: { handlers } });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/settings/board`);
  const editor = page.getByLabel("Work columns (YAML)");
  await waitFor(
    async () => (await editor.inputValue()).includes("reviews"),
    "the columns in the editor",
  );
  const preview = page.getByRole("region", { name: "Board preview" });
  await preview.getByText("Reviews").waitFor();
  const tab = page.getByTestId("screen");
  const save = tab.getByRole("button", { name: "Save" });

  // A reserved id fails the schema.
  await editor.fill(
    "- id: done\n  title: Done\n  match:\n    status: [done]\n",
  );
  await tab.getByRole("alert").getByText(/id/).waitFor();
  assert.equal(await save.isDisabled(), true);
  // Text that is not YAML cannot be saved either.
  await editor.fill("- id: a\n   title: [x\n");
  await tab.getByRole("alert").getByText(/line/).waitFor();
  assert.equal(await save.isDisabled(), true);
  assert.equal(sets.length, 0);

  // Valid columns show beside the editor and are saved.
  await editor.fill(
    [
      "- id: reviews",
      "  title: Reviews",
      "  match:",
      "    type: [review]",
      "- id: build",
      "  title: Build work",
      "  match:",
      "    status: [active]",
      "    labels_all: ['project:build']",
      "",
    ].join("\n"),
  );
  await preview.getByText("Build work").waitFor();
  assert.equal(await save.isDisabled(), false);
  await save.click();
  await waitFor(() => sets.length === 1, "config.set");
  assert.deepEqual(sets[0], {
    key: "board.columns",
    value: [
      { id: "reviews", title: "Reviews", match: { type: ["review"] } },
      {
        id: "build",
        title: "Build work",
        match: { status: ["active"], labels_all: ["project:build"] },
      },
    ],
  });
});

test("plan:DB-7b-4 the Plugins tab lists plugins with crashes and log path, Enable and Restart call their commands, and Remove confirms with the package's plugins and secrets", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = packageServer();
  const ux = await openPairedPage(t, { server: { handlers: fake.handlers } });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/settings/plugins`);
  const plugins = page.getByRole("table", { name: "Plugins" });
  await plugins.getByText("3 crashes in 10 min").waitFor();
  await plugins.getByText("spawn failed").waitFor();
  await plugins.getByText(".plexus/logs/plugins/integration-old.log").waitFor();

  await plugins.getByRole("button", { name: "Enable integration-old" }).click();
  await waitFor(() => fake.calls.enable.length === 1, "plugin.enable");
  assert.deepEqual(fake.calls.enable[0], { id: "integration-old" });
  await plugins.getByRole("button", { name: "Restart host-fake" }).click();
  await waitFor(() => fake.calls.restart.length === 1, "plugin.restart");
  assert.deepEqual(fake.calls.restart[0], { id: "host-fake" });

  await page.getByRole("button", { name: "Remove old-pack" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  const text = (await dialog.textContent()) ?? "";
  assert.ok(text.includes("integration-old"), text);
  assert.ok(text.includes("old_token"), text);
  assert.equal(fake.calls.remove.length, 0);
  await dialog.getByRole("button", { name: "Remove" }).click();
  await waitFor(() => fake.calls.remove.length === 1, "package.remove");
  assert.deepEqual(fake.calls.remove[0], { id: "old-pack" });
});

test("plan:DB-7b-5 a package.add command link shows the plan first and Run sends its hash", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const fake = packageServer();
  const ux = await openPairedPage(t, { server: { handlers: fake.handlers } });
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(
    `${baseUrl}/#/cmd/package.add?source=${encodeURIComponent(SOURCE)}`,
  );
  const view = page.getByRole("region", { name: "Command link" });
  assertWholePlan(await planText(view));
  assert.deepEqual(fake.calls.inspect, [{ source: SOURCE }]);
  assert.equal(fake.calls.add.length, 0, "a link runs nothing by itself");
  await view.getByRole("button", { name: "Run" }).click();
  await waitFor(() => fake.calls.add.length === 1, "package.add");
  assert.deepEqual(fake.calls.add[0], { source: SOURCE, confirm: HASH_2 });
});

test("plan:DB-7b-6 Appearance sets light or dark for this browser: a choice sets data-theme, Follow the system sets none", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  await page.goto(`${baseUrl}/#/settings/appearance`);
  const theme = () =>
    page.evaluate(() => ({
      attr: document.documentElement.dataset.theme ?? null,
      stored: localStorage.getItem("px.theme"),
    }));
  const system = page.getByRole("radio", { name: "Follow the system" });
  await system.waitFor();
  assert.equal(await system.isChecked(), true);

  await page
    .getByRole("group", { name: "Show" })
    .getByRole("radio", { name: "Dark" })
    .check();
  assert.deepEqual(await theme(), { attr: "dark", stored: "dark" });
  await page.reload();
  assert.equal(
    await page
      .getByRole("group", { name: "Show" })
      .getByRole("radio", { name: "Dark" })
      .isChecked(),
    true,
  );
  assert.deepEqual(await theme(), { attr: "dark", stored: "dark" });

  await page
    .getByRole("group", { name: "Show" })
    .getByRole("radio", { name: "Light" })
    .check();
  assert.deepEqual(await theme(), { attr: "light", stored: "light" });
  await page.getByRole("radio", { name: "Follow the system" }).check();
  assert.deepEqual(await theme(), { attr: null, stored: null });
});

test("iter:THEMES-5 a theme of the user's is written in Settings, chosen, and applied to an open page without a reload or restart", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const ux = await openPairedPage(t);
  if (!ux) return;
  const { page, baseUrl } = ux;
  const bg = (/** @type {import("@playwright/test").Page} */ p) =>
    p.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--px-bg"),
    );
  // Another tab, on the Board.
  const other = await ux.context.newPage();
  await other.goto(`${baseUrl}/#/board`);
  await other.getByTestId("connection").getByText("Live").waitFor();
  await other.getByRole("button", { name: "Dark", exact: true }).click();
  assert.equal(await bg(other), "#0f1114");

  await page.goto(`${baseUrl}/#/settings/appearance`);
  await page.getByRole("link", { name: "Edit your own themes" }).click();
  const text = page.getByRole("textbox", { name: "Text" });
  await waitFor(
    async () => (await text.inputValue()).includes("parent: dark"),
    "the starting text",
  );
  assert.equal(
    await page
      .getByRole("textbox", { name: "Path of the new file" })
      .inputValue(),
    "custom/themes.yaml",
  );
  await text.fill(`${await text.inputValue()}    muted: "#06303b"\n`);
  await page.getByRole("button", { name: "Review and save" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/Check: Ocean: "muted" is hard to read/).waitFor();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText("In effect now.").waitFor();

  await page.goto(`${baseUrl}/#/settings/appearance`);
  await page.getByText(/^Ocean: "muted" is hard to read/).waitFor();
  const dark = page.getByRole("group", { name: "Dark theme" });
  assert.equal(
    await dark.getByRole("radio", { name: "Dark" }).isChecked(),
    true,
  );
  await dark.getByRole("radio", { name: "Ocean" }).check();
  await waitFor(
    async () => (await bg(other)) === "#06202b",
    "the other tab to have the new colours",
  );
  assert.equal(await other.locator('link[href^="/themes.css"]').count(), 1);

  // A changed colour reaches it too.
  const file = (await ux.call("config.files", { path: "custom/themes.yaml" }))
    .body.result.files[0];
  const saved = await ux.call("config.saveFile", {
    path: file.path,
    base_sha256: file.sha256,
    text: file.text.replace("#06202b", "#102030"),
  });
  assert.deepEqual(saved.body.result.restart, []);
  await waitFor(
    async () => (await bg(other)) === "#102030",
    "the edited colour",
  );
});

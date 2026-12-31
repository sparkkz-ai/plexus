// Settings > Plugins: the schema-driven plugin settings form and the secret
// rows (ux/settings.md section 1.2). The server side is faked; the schemas
// are the real ones of host-orca, runtime-claude-code and integration-github.

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { CommandError } from "../../../src/core/registry/errors.js";
import { waitFor } from "../../core/server/harness.js";
import { openPairedPage, UX_TIMEOUT_MS } from "../harness/index.js";

/** @param {string} plugin */
const schemaOf = (plugin) =>
  JSON.parse(
    fs.readFileSync(
      new URL(`../../../plugins/${plugin}/config.schema.json`, import.meta.url),
      "utf8",
    ),
  );

const EXTRA_SCHEMA = {
  type: "object",
  properties: {
    rules: {
      type: "array",
      description: "A list the form cannot draw",
      items: { type: "object", properties: { name: { type: "string" } } },
    },
  },
};

/** @param {string} id @param {string} state @param {Record<string, any>} more */
const plugin = (id, state, more = {}) => ({
  id,
  interface: id.split("-")[0],
  package: id,
  version: "0.1.0",
  protocol: 1,
  state,
  crashes_10m: 0,
  last_error: null,
  config_schema: null,
  secrets: [],
  ...more,
});

/**
 * Fake plugin, config and secret commands.
 * @param {Record<string, { value: unknown, layer: string }>} [initial]
 */
function server(initial = {}) {
  /** @type {Record<string, { value: unknown, layer: string }>} */
  const values = { ...initial };
  /** @type {{ key: string, value: unknown }[]} */
  const sets = [];
  /** @type {any[]} */
  const secretCalls = [];
  let tokenPresent = false;
  /** @type {string[]} */
  const added = [];
  const handlers = {
    "plugin.list": async () => ({
      plugins: [
        plugin("host-orca", "ready", { config_schema: schemaOf("host-orca") }),
        plugin("runtime-claude-code", "ready", {
          config_schema: schemaOf("runtime-claude-code"),
        }),
        plugin("integration-github", "failed", {
          last_error: "missing_secret:github_token",
          config_schema: schemaOf("integration-github"),
          secrets: [
            { name: "github_token", required: true, named: true },
            ...added.map((name) => ({
              name: `github_token_${name}`,
              label: name,
              required: false,
            })),
          ],
        }),
        plugin("integration-extra", "disabled", {
          config_schema: EXTRA_SCHEMA,
        }),
        plugin("host-plain", "ready", { problems: ["one: sign in again"] }),
      ],
    }),
    "config.show": async (/** @type {any} */ args) => {
      const out = Object.fromEntries(
        Object.entries(values).filter(
          ([k]) => k === args.key || k.startsWith(`${args.key}.`),
        ),
      );
      if (Object.keys(out).length === 0) {
        throw new CommandError("not_found", `Key ${args.key} does not exist.`);
      }
      return { values: out };
    },
    "config.set": async (/** @type {any} */ args) => {
      if (
        args.key === "plugins.integration-github.me" &&
        args.value === "bad"
      ) {
        throw new CommandError(
          "invalid",
          "plugins.integration-github.me must not be bad",
          {
            errors: [
              {
                key: "plugins.integration-github.me",
                message: "must not be bad",
              },
            ],
          },
        );
      }
      sets.push({ key: args.key, value: args.value });
      if (args.value === null) delete values[args.key];
      else values[args.key] = { value: args.value, layer: "user" };
      return { key: args.key, value: args.value, layer: "user" };
    },
    "secret.list": async () => ({
      secrets: [
        {
          name: "github_token",
          declared_by: ["integration-github"],
          present: tokenPresent,
          backend: "os",
        },
      ],
    }),
    "secret.set": async (/** @type {any} */ args) => {
      secretCalls.push(["set", args.name, args.value]);
      if (args.name === "github_token") tokenPresent = true;
      else added.push(args.name.replace("github_token_", ""));
      return { name: args.name, present: true };
    },
    "secret.delete": async (/** @type {any} */ args) => {
      secretCalls.push(["delete", args.name]);
      tokenPresent = false;
      return { name: args.name, present: false };
    },
    "plugin.restart": async () => plugin("host-orca", "ready"),
  };
  return { handlers, sets, secretCalls };
}

/**
 * @param {import("node:test").TestContext} t
 * @param {ReturnType<typeof server>} s
 */
async function openPlugins(t, s) {
  const ux = await openPairedPage(t, { server: { handlers: s.handlers } });
  if (!ux) return null;
  await ux.page.goto(`${ux.baseUrl}/#/settings/plugins`);
  await ux.page
    .getByRole("button", { name: "Settings of host-orca" })
    .waitFor();
  return ux;
}

test("ux:UX-settings-plugin-01 a plugin's settings are a form from its schema, saved key by key with config.set", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const s = server({
    "plugins.host-orca.agents.claude-code": { value: "claude", layer: "user" },
  });
  const ux = await openPlugins(t, s);
  if (!ux) return;
  const { page } = ux;
  // A plugin with no schema and no secrets has no Settings button.
  assert.equal(
    await page.getByRole("button", { name: "Settings of host-plain" }).count(),
    0,
  );
  await page.getByRole("button", { name: "Settings of host-orca" }).click();
  const form = page.getByTestId("plugin-settings-host-orca");
  const bin = form.getByLabel("orca_bin", { exact: true });
  await bin.waitFor();
  assert.equal(await bin.getAttribute("placeholder"), "orca");
  assert.match(
    (await form.getByTestId("field-worktree_root").textContent()) ?? "",
    /Absolute; worktrees Orca creates for Plexus must be under it/,
  );
  // The map shows the set entry as a key/value row.
  assert.equal(await form.getByLabel("agents key").inputValue(), "claude-code");
  assert.equal(await form.getByLabel("agents value").inputValue(), "claude");
  await bin.fill("/opt/orca");
  await form.getByRole("button", { name: "Add" }).click();
  await form.getByLabel("agents key").nth(1).fill("codex");
  await form.getByLabel("agents value").nth(1).fill("codex-cli");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await form.getByText("Saved. Restart the plugin").waitFor();
  assert.deepEqual(s.sets, [
    {
      key: "plugins.host-orca.agents",
      value: { "claude-code": "claude", codex: "codex-cli" },
    },
    { key: "plugins.host-orca.orca_bin", value: "/opt/orca" },
  ]);
  // Clearing a set value removes the key.
  await bin.fill("");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await waitFor(() => s.sets.length === 3, "the removal");
  assert.deepEqual(s.sets[2], {
    key: "plugins.host-orca.orca_bin",
    value: null,
  });
  // Nothing changed: no call.
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await form.getByText("Nothing changed.").waitFor();
  assert.equal(s.sets.length, 3);
});

test("ux:UX-settings-plugin-02 a server refusal and a bad entry show next to the field; lists and nested fieldsets work", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const s = server();
  const ux = await openPlugins(t, s);
  if (!ux) return;
  const { page } = ux;
  await page
    .getByRole("button", { name: "Settings of integration-github" })
    .click();
  const form = page.getByTestId("plugin-settings-integration-github");
  await form.getByLabel("me", { exact: true }).waitFor();
  // `me` and `accounts` are alternatives (oneOf), so `me` has no required mark.
  assert.doesNotMatch(
    (await form.getByTestId("field-me").textContent()) ?? "",
    /\*/,
  );
  await form.getByLabel("me", { exact: true }).fill("bad");
  await form
    .getByTestId("field-repos")
    .getByRole("button", { name: "Add" })
    .click();
  await form.getByLabel("repos item", { exact: true }).fill("no slash");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await form
    .getByTestId("field-repos")
    .getByText("Not in the expected form.")
    .waitFor();
  assert.equal(s.sets.length, 0);
  await form.getByLabel("repos item", { exact: true }).fill("example-org/app");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  const refusal = form.getByTestId("field-me").getByRole("alert");
  await refusal.getByText("must not be bad").waitFor();
  assert.equal(await form.getByText("Not saved.").count(), 1);
  // Booleans and enums have a "default" choice; the nested models fieldset is drawn.
  await form.getByLabel("me", { exact: true }).fill("me");
  await form.getByLabel("allow_default_branch_push").selectOption("true");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await form.getByText("Saved. Restart the plugin").waitFor();
  assert.deepEqual(
    s.sets.map((c) => c.key),
    [
      "plugins.integration-github.allow_default_branch_push",
      "plugins.integration-github.me",
      "plugins.integration-github.repos",
    ],
  );
  await page
    .getByRole("button", { name: "Settings of runtime-claude-code" })
    .click();
  const claude = page.getByTestId("plugin-settings-runtime-claude-code");
  await claude.getByRole("group").getByLabel("models.orchestrator").waitFor();
  await claude.getByLabel("models.orchestrator").fill("haiku");
  await claude.getByRole("button", { name: "Save", exact: true }).click();
  await claude.getByText("Saved. Restart the plugin").waitFor();
  assert.deepEqual(s.sets.at(-1), {
    key: "plugins.runtime-claude-code.models",
    value: { orchestrator: "haiku" },
  });
});

test("ux:UX-settings-plugin-03 a secret the plugin declares shows set or missing; Set, Replace and Remove call secret.set and secret.delete and never show the value", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const s = server();
  const ux = await openPlugins(t, s);
  if (!ux) return;
  const { page } = ux;
  await page
    .getByRole("button", { name: "Settings of integration-github" })
    .click();
  const state = page.getByTestId("secret-state-github_token");
  await state.waitFor();
  assert.equal(await state.textContent(), "missing");
  await page.getByRole("button", { name: "Set github_token" }).click();
  const value = page.getByLabel("Value for github_token");
  await value.fill("ghp_secret_value");
  await page.getByRole("button", { name: "Save github_token" }).click();
  await page.getByText("set", { exact: true }).waitFor();
  assert.deepEqual(s.secretCalls, [
    ["set", "github_token", "ghp_secret_value"],
  ]);
  assert.equal(await state.textContent(), "set");
  await value.waitFor({ state: "detached" });
  assert.ok(!(await page.content()).includes("ghp_secret_value"));
  await page.getByRole("button", { name: "Replace github_token" }).waitFor();
  await page.getByRole("button", { name: "Remove github_token" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Remove" })
    .click();
  await page
    .getByTestId("secret-state-github_token")
    .getByText("missing")
    .waitFor();
  assert.deepEqual(s.secretCalls[1], ["delete", "github_token"]);
});

test("ux:UX-settings-plugin-04 what the form cannot draw is a YAML text area; the plugin's state and controls stay; a form in progress survives a refresh", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const s = server({
    "plugins.integration-extra.rules": {
      value: [{ name: "a" }, { name: "b" }],
      layer: "user",
    },
  });
  const ux = await openPlugins(t, s);
  if (!ux) return;
  const { page } = ux;
  // State and the existing controls.
  const row = page
    .getByRole("listitem")
    .filter({ hasText: "integration-github" })
    .first();
  assert.match((await row.textContent()) ?? "", /failed/);
  assert.match(
    (await page
      .getByText("last error: missing_secret:github_token")
      .textContent()) ?? "",
    /missing_secret/,
  );
  await page
    .getByRole("listitem")
    .filter({ hasText: "host-plain" })
    .getByText("one: sign in again")
    .waitFor();
  await page
    .getByRole("button", { name: "Restart integration-github" })
    .waitFor();
  await page
    .getByRole("button", { name: "Enable integration-extra" })
    .waitFor();
  await page
    .getByRole("button", { name: "Settings of integration-extra" })
    .click();
  const area = page.getByLabel("rules (YAML)");
  await area.waitFor();
  assert.match(await area.inputValue(), /name: a/);
  await area.fill("rules: [");
  await page
    .getByTestId("plugin-settings-integration-extra")
    .getByRole("button", { name: "Save", exact: true })
    .click();
  await page.getByRole("alert").filter({ hasText: "Not valid YAML" }).waitFor();
  assert.equal(s.sets.length, 0);
  await area.fill("- name: c");
  await page.getByRole("button", { name: "Refresh" }).click();
  await page.waitForTimeout(300);
  assert.equal(await page.getByLabel("rules (YAML)").inputValue(), "- name: c");
  await page
    .getByTestId("plugin-settings-integration-extra")
    .getByRole("button", { name: "Save", exact: true })
    .click();
  await waitFor(() => s.sets.length === 1, "the save");
  assert.deepEqual(s.sets[0], {
    key: "plugins.integration-extra.rules",
    value: [{ name: "c" }],
  });
});

test("ux:UX-settings-plugin-09 a YAML text area with examples and no default shows the first example as placeholder and as an Example block", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const s = server({});
  const ux = await openPlugins(t, s);
  if (!ux) return;
  const { page } = ux;
  await page
    .getByRole("button", { name: "Settings of integration-github" })
    .click();
  const area = page.getByLabel("accounts (YAML)");
  await area.waitFor();
  const placeholder = (await area.getAttribute("placeholder")) ?? "";
  assert.match(placeholder, /me: example-user/);
  assert.match(placeholder, /token: gh\b/);
  const block = page.getByTestId("example-accounts");
  assert.match((await block.textContent()) ?? "", /^Example:/);
  assert.match((await block.locator("pre").textContent()) ?? "", /me: octocat/);
  await area.fill("- me: x");
  assert.match((await block.locator("pre").textContent()) ?? "", /me: octocat/);
});

test("ux:UX-settings-plugin-10 another token is added under a name, which is checked first", {
  timeout: UX_TIMEOUT_MS,
}, async (t) => {
  const s = server({});
  const ux = await openPlugins(t, s);
  if (!ux) return;
  const { page } = ux;
  await page
    .getByRole("button", { name: "Settings of integration-github" })
    .click();
  const name = page.getByLabel("Name of another github_token");
  const value = page.getByLabel("Value of another github_token");
  const add = page.getByRole("button", { name: "Add github_token" });
  await name.fill("My Work");
  await value.fill("fake-value");
  await add.click();
  await page.getByText("Use lowercase letters").waitFor();
  assert.deepEqual(s.secretCalls, []);
  await name.fill("work");
  await add.click();
  await page.getByTestId("secret-github_token_work").waitFor();
  assert.deepEqual(s.secretCalls, [["set", "github_token_work", "fake-value"]]);
  assert.equal(await value.inputValue(), "");
});

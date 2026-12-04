// One plugin's settings section in Settings > Plugins (ux/settings.md
// section 1.2): a form drawn from the plugin's config schema, saved with
// `config.set {key: plugins.<id>.<key>, value}`, and a row for each secret the
// plugin declares (Set, Replace, Remove with `secret.set` and
// `secret.delete`; the value is never shown again).

import { ApiError, NetworkError } from "./api.js";
import { openDialog } from "./dialog.js";
import { h } from "./dom.js";
import { errorText } from "./errors.js";
import { createFieldsForm } from "./schema-form.js";
import {
  buildFields,
  fieldErrors,
  saveCalls,
  secretRows,
  settingsOf,
} from "./schema-form-data.js";
import { showToast } from "./toasts.js";

/**
 * @typedef {import("./views.js").ViewContext} ViewContext
 * @typedef {{ name: string, required: boolean }} SecretDecl
 * @typedef {{ id: string, config_schema?: Record<string, any> | null, secrets?: SecretDecl[] }} SettingsPlugin
 */

/**
 * Whether a plugin has anything to set.
 * @param {SettingsPlugin} plugin
 */
export function hasSettings(plugin) {
  const props = plugin.config_schema?.properties;
  return (
    (props !== null &&
      typeof props === "object" &&
      Object.keys(props).length > 0) ||
    (plugin.secrets ?? []).length > 0
  );
}

/**
 * A confirm with one action button.
 * @param {string} title
 * @param {string} text
 * @param {string} label
 * @param {() => void} confirmed
 */
function confirm(title, text, label, confirmed) {
  const dialog = openDialog({
    title,
    content: [
      h("p", {}, text),
      h(
        "div",
        { class: "px-dialog-actions" },
        h(
          "button",
          {
            type: "button",
            "data-px-write": true,
            onclick: () => {
              dialog.close();
              confirmed();
            },
          },
          label,
        ),
        h(
          "button",
          { type: "button", onclick: () => dialog.close() },
          "Cancel",
        ),
      ),
    ],
  });
}

/**
 * The secret rows of a plugin.
 * @param {SettingsPlugin} plugin
 * @param {ViewContext} ctx
 */
function secretsSection(plugin, ctx) {
  const body = h("div", { class: "px-secret-rows" });
  /** @type {{ name: string, present: boolean, backend: string }[]} */
  let listed = [];

  /** @param {{ name: string, required: boolean, present: boolean }} row */
  function secretRow(row) {
    const entry = h("div", { class: "px-secret-entry", hidden: true });
    const value = /** @type {HTMLInputElement} */ (
      h("input", {
        type: "password",
        autocomplete: "off",
        "aria-label": `Value for ${row.name}`,
      })
    );
    const backend = listed.find((s) => s.name === row.name)?.backend;
    const close = () => {
      value.value = "";
      entry.hidden = true;
    };
    async function save() {
      if (value.value === "") return;
      const args = { name: row.name, value: value.value };
      /** @type {unknown} */
      let done;
      try {
        done = await ctx.run("secret.set", args, {
          thing: `Secret ${row.name}`,
        });
      } finally {
        value.value = "";
        args.value = "";
      }
      if (done === undefined) return;
      close();
      showToast(`Secret ${row.name} saved. The plugin restarts.`);
      await refresh();
    }
    entry.append(
      value,
      " ",
      h(
        "button",
        {
          type: "button",
          class: "px-primary",
          "data-px-write": true,
          "aria-label": `Save ${row.name}`,
          onclick: () => void save(),
        },
        "Save",
      ),
      " ",
      h("button", { type: "button", onclick: close }, "Cancel"),
    );
    value.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void save();
      }
    });
    return h(
      "div",
      { class: "px-secret-row", "data-testid": `secret-${row.name}` },
      h("code", {}, row.name),
      row.required ? h("span", { class: "px-muted" }, " required") : null,
      " ",
      h(
        "span",
        {
          class: row.present ? "px-secret-set" : "px-warn-text",
          "data-testid": `secret-state-${row.name}`,
        },
        row.present
          ? `set${backend === "env" ? " (environment)" : ""}`
          : "missing",
      ),
      " ",
      h(
        "button",
        {
          type: "button",
          "data-px-write": true,
          "aria-label": `${row.present ? "Replace" : "Set"} ${row.name}`,
          onclick: () => {
            entry.hidden = false;
            value.focus();
          },
        },
        row.present ? "Replace" : "Set",
      ),
      row.present
        ? [
            " ",
            h(
              "button",
              {
                type: "button",
                "data-px-write": true,
                "aria-label": `Remove ${row.name}`,
                onclick: () =>
                  confirm(
                    `Remove ${row.name}?`,
                    `The stored value is deleted. ${plugin.id} restarts and may fail until it is set again.`,
                    "Remove",
                    async () => {
                      const done = await ctx.run("secret.delete", {
                        name: row.name,
                      });
                      if (done !== undefined) await refresh();
                    },
                  ),
              },
              "Remove",
            ),
          ]
        : null,
      entry,
    );
  }

  async function refresh() {
    const reply = await ctx.api.read("secret.list").catch(() => null);
    listed = reply?.result.secrets ?? listed;
    body.replaceChildren(
      ...secretRows(plugin.secrets ?? [], listed).map(secretRow),
    );
  }

  return {
    el: h(
      "section",
      { class: "px-plugin-secrets", "aria-label": `Secrets of ${plugin.id}` },
      h("h3", {}, "Secrets"),
      body,
    ),
    refresh,
  };
}

/**
 * The settings section of one plugin. Call `load()` when it is first shown.
 * @param {SettingsPlugin} plugin
 * @param {ViewContext} ctx
 * @param {{ restart: () => void }} actions
 */
export function createPluginSettings(plugin, ctx, actions) {
  const el = h("div", {
    class: "px-plugin-settings",
    "data-testid": `plugin-settings-${plugin.id}`,
  });
  let loaded = false;

  async function load() {
    if (loaded) return;
    loaded = true;
    el.replaceChildren(h("p", { class: "px-muted" }, "Loading…"));
    /** @type {Record<string, { value: unknown, layer: string }>} */
    let shown = {};
    try {
      const reply = await ctx.api.read("config.show", {
        key: `plugins.${plugin.id}`,
      });
      shown = reply.result.values;
    } catch (err) {
      // No value set for this plugin is a not_found, not a failure.
      if (!(err instanceof ApiError && err.code === "not_found")) {
        loaded = false;
        if (err instanceof NetworkError) return;
        el.replaceChildren(
          h(
            "p",
            { class: "px-warn-text" },
            err instanceof ApiError ? errorText(err) : String(err),
          ),
        );
        return;
      }
    }
    const { values, layers } = settingsOf(shown, plugin.id);
    const parts = [];
    const schema = plugin.config_schema;
    if (schema && Object.keys(schema.properties ?? {}).length > 0) {
      parts.push(formSection(schema, values, layers));
    }
    if ((plugin.secrets ?? []).length > 0) {
      const secrets = secretsSection(plugin, ctx);
      parts.push(secrets.el);
      await secrets.refresh();
    }
    el.replaceChildren(...parts);
  }

  /**
   * @param {Record<string, any>} schema
   * @param {Record<string, any>} values
   * @param {Record<string, string>} layers
   */
  function formSection(schema, values, layers) {
    let before = structuredClone(values);
    const fields = buildFields(schema, before, layers);
    const form = createFieldsForm({
      fields,
      values: before,
      idBase: `px-pf-${plugin.id}`,
    });
    const status = h("p", { class: "px-help", role: "status" });
    const save = /** @type {HTMLButtonElement} */ (
      h(
        "button",
        {
          type: "button",
          class: "px-primary",
          "data-px-write": true,
          onclick: () => void submit(),
        },
        "Save",
      )
    );
    async function submit() {
      status.textContent = "";
      const read = form.read();
      form.showErrors(new Map());
      if (!read.ok) {
        status.textContent = "Fix the marked fields first.";
        return;
      }
      const calls = saveCalls(plugin.id, before, read.value);
      if (calls.length === 0) {
        status.textContent = "Nothing changed.";
        return;
      }
      save.disabled = true;
      try {
        for (const call of calls) {
          await ctx.api.write("config.set", call);
          before = {
            ...before,
            [call.key.split(".").slice(2).join(".")]: call.value ?? undefined,
          };
        }
      } catch (err) {
        if (err instanceof NetworkError) return;
        if (err instanceof ApiError && err.status !== 401) {
          form.showErrors(fieldErrors(plugin.id, err));
          status.textContent = "Not saved.";
        }
        return;
      } finally {
        save.disabled = false;
      }
      before = structuredClone(read.value);
      status.replaceChildren(
        "Saved. Restart the plugin to use the new settings. ",
        h(
          "button",
          { type: "button", "data-px-write": true, onclick: actions.restart },
          `Restart ${plugin.id}`,
        ),
      );
    }
    return h(
      "section",
      { class: "px-plugin-form", "aria-label": `Settings of ${plugin.id}` },
      h("h3", {}, "Settings"),
      form.el,
      h("div", { class: "px-dialog-actions" }, save),
      status,
    );
  }

  return { el, load };
}

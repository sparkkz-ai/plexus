// Settings > Plugins and packages (ux/settings.md section 1.2): plugin rows
// with Enable, Disable and Restart, package rows with Remove, and Add
// package, which shows the `package.inspect` plan before `package.add`
// sends its hash. The same plan is the preview of a `package.add` command
// link (ux/README.md section 2.1).

import { ApiError } from "./api.js";
import { registerCommandPreview } from "./cmd.js";
import { openDialog } from "./dialog.js";
import { h } from "./dom.js";
import { errorText } from "./errors.js";
import { logPath, PLAN_TEXT, pluginNote, timing } from "./package-plan.js";
import { createPluginSettings, hasSettings } from "./plugin-settings.js";
import { showToast } from "./toasts.js";

/**
 * @typedef {import("./views.js").ViewContext} ViewContext
 * @typedef {import("./package-plan.js").Plugin} Plugin
 * @typedef {import("./package-plan.js").Package} Package
 */

/**
 * One part of the plan: a heading, its warning when it has entries, and
 * one line per entry.
 * @param {string} title
 * @param {string[]} items
 * @param {string} [warning]
 * @param {boolean} [alwaysWarn]
 */
function part(title, items, warning, alwaysWarn = false) {
  return h(
    "div",
    { class: "px-plan-part" },
    h("h3", {}, title),
    warning && (alwaysWarn || items.length > 0)
      ? h("p", { class: "px-warn-text" }, warning)
      : null,
    items.length > 0
      ? h(
          "ul",
          {},
          items.map((item) => h("li", {}, item)),
        )
      : h("p", { class: "px-muted" }, "None."),
  );
}

/**
 * The whole `package.inspect` plan (settings.md 1.2, step 3).
 * @param {any} plan
 */
export function planView(plan) {
  return h(
    "section",
    { class: "px-plan", "aria-label": "Package plan" },
    h(
      "p",
      {},
      h("strong", {}, `${plan.id} ${plan.version}`),
      ` requires Plexus ${plan.requires}`,
    ),
    part(
      "Plugins",
      plan.plugins.map((/** @type {any} */ p) => `${p.id} (${p.interface})`),
      PLAN_TEXT.plugins,
      true,
    ),
    part("Secrets", plan.secrets, PLAN_TEXT.secrets),
    part("Skills", plan.skills),
    part("Job types", plan.job_types),
    part(
      "Renderers",
      plan.renderers.map((/** @type {any} */ r) => `${r.kind}: ${r.module}`),
      PLAN_TEXT.renderers,
    ),
    part(
      "Environment",
      plan.env_passthrough.map(
        (/** @type {any} */ e) => `${e.plugin}: ${e.names.join(", ")}`,
      ),
      PLAN_TEXT.env,
    ),
    part(
      "Agent rules",
      plan.agent_policy.map(
        (/** @type {any} */ r) =>
          `${r.effect} ${JSON.stringify(r.action)} for ${r.roles.join(", ")}${r.unless_direct ? `; allowed when you set ${r.unless_direct} to direct` : ""}`,
      ),
    ),
    part(
      "Scheduled agents",
      plan.schedules.map((/** @type {any} */ s) => {
        const reads = (s.mcp_read ?? [])
          .map((/** @type {any} */ m) => `${m.server}: ${m.tools.join(", ")}`)
          .join("; ");
        return `${s.skill}, ${timing(s)}${reads ? `, reads ${reads}` : ""}`;
      }),
      PLAN_TEXT.schedules,
    ),
    part("Overlays", plan.overlays, PLAN_TEXT.overlays),
  );
}

/**
 * Names the secrets of a new package that are not set yet.
 * @param {ViewContext} ctx
 * @param {Package} pkg
 */
async function installedToast(ctx, pkg) {
  const secrets = await ctx.api
    .read("secret.list")
    .then((r) => r.result.secrets)
    .catch(() => []);
  const missing = secrets
    .filter(
      (/** @type {any} */ s) => !s.present && pkg.secrets.includes(s.name),
    )
    .map((/** @type {any} */ s) => s.name);
  showToast(
    missing.length > 0
      ? `Installed ${pkg.id} ${pkg.version}. Set these secrets on the Credentials tab: ${missing.join(", ")}.`
      : `Installed ${pkg.id} ${pkg.version}.`,
  );
}

/**
 * The Add package dialog: source, plan, Install.
 * @param {ViewContext} ctx
 * @param {() => void} installed
 */
function addPackage(ctx, installed) {
  /** @type {any} */
  let plan = null;
  let inspected = "";
  const source = /** @type {HTMLInputElement} */ (
    h("input", { id: "px-package-source", type: "text" })
  );
  const planBox = h("div");
  const message = h("div", { role: "alert" });
  const install = /** @type {HTMLButtonElement} */ (
    h(
      "button",
      {
        type: "button",
        "data-px-write": true,
        disabled: true,
        onclick: () => void installIt(),
      },
      "Install",
    )
  );

  /** @param {any} next */
  function show(next) {
    plan = next;
    planBox.replaceChildren(planView(next));
    install.disabled = false;
  }

  function clear() {
    plan = null;
    planBox.replaceChildren();
    install.disabled = true;
  }

  async function inspect() {
    clear();
    message.replaceChildren();
    if (source.value.trim() === "") return;
    inspected = source.value.trim();
    try {
      show(
        (await ctx.api.write("package.inspect", { source: inspected })).result,
      );
    } catch (err) {
      if (err instanceof ApiError && err.status !== 401) {
        message.replaceChildren(h("p", {}, errorText(err)));
      }
    }
  }

  async function installIt() {
    if (!plan) return;
    message.replaceChildren();
    install.disabled = true;
    try {
      const pkg = (
        await ctx.api.write("package.add", {
          source: inspected,
          confirm: plan.plan_sha256,
        })
      ).result;
      dialog.close();
      installed();
      await installedToast(ctx, pkg);
    } catch (err) {
      install.disabled = false;
      if (!(err instanceof ApiError) || err.status === 401) return;
      if (err.code === "conflict" && err.details.plan) {
        show(err.details.plan);
        message.replaceChildren(
          h(
            "p",
            {},
            "The package changed since the preview. Check the new plan and install again.",
          ),
        );
      } else {
        message.replaceChildren(h("p", {}, errorText(err)));
      }
    }
  }

  source.addEventListener("input", clear);
  const dialog = openDialog({
    title: "Add package",
    className: "px-package-dialog",
    content: [
      h(
        "form",
        {
          onsubmit: (/** @type {Event} */ e) => {
            e.preventDefault();
            void inspect();
          },
        },
        h(
          "label",
          { for: "px-package-source" },
          "Package source",
          h(
            "span",
            { class: "px-muted" },
            " (npm name, local path or git URL)",
          ),
        ),
        source,
        " ",
        h("button", { type: "submit" }, "Show plan"),
      ),
      planBox,
      message,
      h(
        "div",
        { class: "px-dialog-actions" },
        install,
        h(
          "button",
          { type: "button", onclick: () => dialog.close() },
          "Cancel",
        ),
      ),
    ],
  });
  source.focus();
}

/**
 * A confirm with one action button.
 * @param {string} title
 * @param {(Node | string)[]} content
 * @param {string} label
 * @param {() => void} confirmed
 */
function confirm(title, content, label, confirmed) {
  const dialog = openDialog({
    title,
    content: [
      ...content,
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
 * The settings section of each plugin is kept across redraws, so a form being
 * edited survives a refetch; `open` holds the ids whose section is shown.
 * @typedef {{ sections: Map<string, ReturnType<typeof createPluginSettings>>, open: Set<string> }} SettingsState
 */

/**
 * @param {Plugin} plugin
 * @param {ViewContext} ctx
 * @param {() => void} refetch
 * @param {SettingsState} settings
 */
function pluginRows(plugin, ctx, refetch, settings) {
  /**
   * @param {string} label
   * @param {string} command
   */
  const action = (label, command) =>
    h(
      "button",
      {
        type: "button",
        "data-px-write": true,
        "aria-label": `${label} ${plugin.id}`,
        onclick: async () => {
          await ctx.run(
            command,
            { id: plugin.id },
            {
              thing: `Plugin ${plugin.id}`,
            },
          );
          refetch();
          void settings.sections.get(plugin.id)?.reload();
        },
      },
      label,
    );
  const troubled = plugin.last_error !== null || plugin.crashes_10m > 0;
  const path = logPath(plugin.id);
  const configurable = hasSettings(plugin);
  let section = settings.sections.get(plugin.id);
  if (configurable && !section) {
    section = createPluginSettings(plugin, ctx, {
      restart: () => {
        void ctx
          .run(
            "plugin.restart",
            { id: plugin.id },
            { thing: `Plugin ${plugin.id}` },
          )
          .then(refetch);
      },
      changed: () => {
        refetch();
        void settings.sections.get(plugin.id)?.reload();
      },
    });
    settings.sections.set(plugin.id, section);
  }
  const shown = settings.open.has(plugin.id);
  const settingsRow = section
    ? h(
        "tr",
        {
          class: "px-plugin-detail px-plugin-settings-row",
          hidden: !shown,
        },
        h("td", { colspan: 6 }, section.el),
      )
    : null;
  if (section && shown) void section.load();
  return [
    h(
      "tr",
      {},
      h("td", {}, h("code", {}, plugin.id)),
      h("td", {}, plugin.interface),
      h("td", {}, plugin.version),
      h(
        "td",
        { class: plugin.state === "ready" ? null : "px-warn-text" },
        plugin.state,
      ),
      h("td", {}, pluginNote(plugin)),
      h(
        "td",
        {},
        plugin.state === "disabled"
          ? action("Enable", "plugin.enable")
          : [
              action("Disable", "plugin.disable"),
              " ",
              action("Restart", "plugin.restart"),
            ],
        section
          ? [
              " ",
              h(
                "button",
                {
                  type: "button",
                  "aria-label": `Settings of ${plugin.id}`,
                  "aria-expanded": String(shown),
                  onclick: (/** @type {Event} */ e) => {
                    const button = /** @type {HTMLElement} */ (e.currentTarget);
                    const open = !settings.open.has(plugin.id);
                    if (open) settings.open.add(plugin.id);
                    else settings.open.delete(plugin.id);
                    button.setAttribute("aria-expanded", String(open));
                    if (settingsRow) settingsRow.hidden = !open;
                    if (open) void section?.load();
                  },
                },
                "Settings",
              ),
            ]
          : null,
      ),
    ),
    settingsRow,
    troubled
      ? h(
          "tr",
          { class: "px-plugin-detail" },
          h(
            "td",
            { colspan: 6 },
            plugin.last_error
              ? h("div", {}, `last error: ${plugin.last_error}`)
              : null,
            h(
              "div",
              {},
              "log: ",
              h("code", {}, path),
              " ",
              h(
                "button",
                {
                  type: "button",
                  "aria-label": `Copy log path of ${plugin.id}`,
                  onclick: () =>
                    void navigator.clipboard?.writeText(path).catch(() => {}),
                },
                "Copy",
              ),
            ),
          ),
        )
      : null,
  ];
}

/**
 * @param {Package} pkg
 * @param {ViewContext} ctx
 * @param {() => void} refetch
 */
function packageRow(pkg, ctx, refetch) {
  return h(
    "tr",
    {},
    h("td", {}, pkg.id),
    h("td", {}, pkg.version),
    h("td", {}, pkg.source),
    h(
      "td",
      {},
      `plugins ${pkg.plugins.length} · secrets ${pkg.secrets.length}`,
    ),
    h(
      "td",
      {},
      h(
        "button",
        {
          type: "button",
          "data-px-write": true,
          "aria-label": `Remove ${pkg.id}`,
          onclick: () =>
            confirm(
              `Remove ${pkg.id}?`,
              [
                h("p", {}, `Plugins: ${pkg.plugins.join(", ") || "none"}.`),
                h("p", {}, `Secrets: ${pkg.secrets.join(", ") || "none"}.`),
              ],
              "Remove",
              async () => {
                await ctx.run("package.remove", { id: pkg.id });
                refetch();
              },
            ),
        },
        "Remove",
      ),
    ),
  );
}

/** @type {import("./settings.js").SettingsTab} */
export const pluginsTab = {
  title: "Plugins and packages",
  mount(el, ctx) {
    const body = h("div");
    el.append(body);
    const refetch = () => void screen.refetch();
    /** @type {SettingsState} */
    const settings = { sections: new Map(), open: new Set() };
    const screen = ctx.screen({
      container: body,
      load: async () => {
        const [plugins, packages] = await Promise.all([
          ctx.api.read("plugin.list"),
          ctx.api.read("package.list"),
        ]);
        return {
          rev: Math.max(plugins.rev, packages.rev),
          result: {
            plugins: plugins.result.plugins,
            packages: packages.result.packages,
          },
        };
      },
      render: (r) => [
        h("h2", {}, "Plugins"),
        h(
          "table",
          { "aria-label": "Plugins" },
          h(
            "tbody",
            {},
            r.plugins.flatMap((/** @type {Plugin} */ p) =>
              pluginRows(p, ctx, refetch, settings),
            ),
          ),
        ),
        h("h2", {}, "Packages"),
        r.packages.length > 0
          ? h(
              "table",
              { "aria-label": "Packages" },
              h(
                "tbody",
                {},
                r.packages.map((/** @type {Package} */ p) =>
                  packageRow(p, ctx, refetch),
                ),
              ),
            )
          : h("p", { class: "px-muted" }, "No packages are installed."),
        h(
          "button",
          {
            type: "button",
            "data-px-write": true,
            onclick: () => addPackage(ctx, refetch),
          },
          "Add package…",
        ),
      ],
    });
    refetch();
    return {
      refetch,
      // A poll ending, a plugin changing state or a config change can alter
      // what a plugin's form shows (backfill_hours is reset by the server).
      events(events) {
        if (
          !events.some(
            (e) =>
              e.type === "schedule.run" ||
              e.type === "plugin.state" ||
              e.type === "config.changed",
          )
        ) {
          return;
        }
        for (const id of settings.open)
          void settings.sections.get(id)?.reload();
        refetch();
      },
    };
  },
};

// A `package.add` link shows the plan first; its hash fills `confirm`.
registerCommandPreview("package.add", (el, _fields, controls, ctx) => {
  const source = controls.get("source");
  const confirmField = controls.get("confirm");
  if (!source || !confirmField) return;
  confirmField.setAttribute("readonly", "");
  const message = h("div", { role: "alert" });
  const planBox = h("div");
  async function inspect() {
    planBox.replaceChildren();
    message.replaceChildren();
    confirmField.value = "";
    if (source?.value.trim() === "") return;
    try {
      const plan = (
        await ctx.api.write("package.inspect", { source: source?.value.trim() })
      ).result;
      planBox.replaceChildren(planView(plan));
      if (confirmField) confirmField.value = plan.plan_sha256;
    } catch (err) {
      if (err instanceof ApiError && err.status !== 401) {
        message.replaceChildren(h("p", {}, errorText(err)));
      }
    }
  }
  source.addEventListener("change", () => void inspect());
  el.append(planBox, message);
  void inspect();
});

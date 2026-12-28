// Adding a package: the dialog that shows the `package.inspect` plan before
// `package.add` sends its hash, and the same plan as the preview of a
// `package.add` command link.

import { ApiError } from "./api.js";
import { registerCommandPreview } from "./cmd.js";
import { openDialog } from "./dialog.js";
import { h } from "./dom.js";
import { errorText } from "./errors.js";
import { PLAN_TEXT, timing } from "./package-plan.js";
import { showToast } from "./toasts.js";

/**
 * @typedef {import("./views.js").ViewContext} ViewContext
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
function planView(plan) {
  return h(
    "section",
    { class: "px-plan", "aria-label": "Package plan" },
    h("p", {}, h("strong", {}, `${plan.id} ${plan.version}`)),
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
export function addPackage(ctx, installed) {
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
            " (a folder, or a git address with an optional #branch or #tag)",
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

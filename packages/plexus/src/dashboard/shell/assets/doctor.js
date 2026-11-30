// Settings > Doctor (ux/settings.md section 2): `doctor.run` on open and on
// Run now, findings sorted error, warn, info with info collapsed, Copy for
// each fix (the page never runs a fix), Restart server and the setup
// checklist.

import { openDialog } from "./dialog.js";
import { h } from "./dom.js";
import { showToast } from "./toasts.js";
import { sortFindings } from "./upkeep-data.js";

/**
 * @typedef {import("./views.js").ViewContext} ViewContext
 * @typedef {import("./upkeep-data.js").Finding} Finding
 */

const MARK = { error: "✕ error", warn: "⚠ warn", info: "✓ info" };

/**
 * @param {Finding} f
 * @param {Record<string, string>} attrs
 */
function findingRow(f, attrs) {
  return h(
    "li",
    { class: `px-finding px-finding-${f.severity}`, ...attrs },
    h("span", { class: "px-finding-mark" }, MARK[f.severity]),
    " ",
    h("span", {}, f.message),
    f.fix
      ? h(
          "div",
          { class: "px-finding-fix" },
          "Fix: ",
          h("code", {}, f.fix),
          " ",
          h(
            "button",
            {
              type: "button",
              onclick: () => {
                const fix = /** @type {string} */ (f.fix);
                void navigator.clipboard
                  ?.writeText(fix)
                  .then(() => showToast("Copied."))
                  .catch(() => {});
              },
            },
            "Copy",
          ),
        )
      : null,
  );
}

/**
 * @param {Finding[]} info
 */
function infoLine(info) {
  if (info.length === 0) return null;
  const list = h(
    "ul",
    { class: "px-findings", hidden: true },
    info.map((f) => findingRow(f, { "data-info-finding": "" })),
  );
  const toggle = h(
    "button",
    {
      type: "button",
      "aria-expanded": "false",
      onclick: () => {
        const open = list.hasAttribute("hidden");
        list.toggleAttribute("hidden", !open);
        toggle.setAttribute("aria-expanded", String(open));
        toggle.textContent = open ? "Hide" : "Show all";
      },
    },
    "Show all",
  );
  return h(
    "div",
    { class: "px-finding px-finding-info" },
    h("span", { class: "px-finding-mark" }, MARK.info),
    " ",
    h("span", {}, `${info.length} info finding${info.length === 1 ? "" : "s"}`),
    " ",
    toggle,
    list,
  );
}

/** @param {ViewContext} ctx */
function restart(ctx) {
  const dialog = openDialog({
    title: "Restart server?",
    content: [
      h("p", {}, "The page reconnects when the server is back."),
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
              void ctx.run("server.restart");
            },
          },
          "Restart",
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

/** @type {import("./settings.js").SettingsTab} */
export const doctorTab = {
  title: "Doctor",
  mount(el, ctx) {
    const body = h("div");
    const screen = ctx.screen({
      container: body,
      load: () => ctx.api.read("doctor.run"),
      render: (r) => {
        const { shown, info } = sortFindings(r.findings);
        return [
          shown.length > 0
            ? h(
                "ul",
                { class: "px-findings" },
                shown.map((f) => findingRow(f, { "data-finding": f.severity })),
              )
            : h("p", {}, "No errors or warnings."),
          infoLine(info),
        ];
      },
    });
    el.append(
      h(
        "section",
        { class: "px-doctor", "aria-label": "Doctor" },
        h(
          "div",
          { class: "px-actions" },
          h(
            "button",
            { type: "button", onclick: () => void screen.refetch() },
            "Run now",
          ),
        ),
        body,
        h(
          "div",
          { class: "px-actions" },
          h(
            "button",
            {
              type: "button",
              "data-px-write": true,
              onclick: () => restart(ctx),
            },
            "Restart server",
          ),
          h("a", { href: "#/setup" }, "Setup checklist"),
        ),
      ),
    );
    void screen.refetch();
    return { refetch: () => {} };
  },
};

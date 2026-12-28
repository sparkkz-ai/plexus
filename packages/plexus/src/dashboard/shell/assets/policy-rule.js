// The form of an auto-send rule, and the question asked before the send
// policy gets looser (Settings > Send policy).

import { ApiError } from "./api.js";
import { confirmDialog, openDialog } from "./dialog.js";
import { h } from "./dom.js";
import { errorText } from "./errors.js";
import {
  parseRule,
  ruleConfirmLine,
  ruleLoosens,
  withRule,
} from "./settings-data.js";
import { showToast } from "./toasts.js";

/**
 * @typedef {import("./settings-data.js").OutletPolicy} OutletPolicy
 * @typedef {import("./views.js").ViewContext} ViewContext
 */

/**
 * Asks before a change that lets more go without approval.
 * @param {string[]} lines What the change trusts.
 */
export const askLoosening = (lines) =>
  confirmDialog({
    title: "Loosen send policy?",
    content: lines,
    label: "Confirm",
  });

/**
 * The Add or Edit auto-send rule form: the rule as JSON. Saving sends the
 * outlet's whole new list in `policy.set {outlet, auto_when}`.
 * @param {ViewContext} ctx
 * @param {OutletPolicy} outlet
 * @param {string[]} actions
 * @param {number | null} index The rule being edited, or null for a new one.
 * @param {() => void} saved
 */
export function openRule(ctx, outlet, actions, index, saved) {
  const rules = outlet.auto_when ?? [];
  const current = index === null ? null : rules[index];
  const text = /** @type {HTMLTextAreaElement} */ (
    h(
      "textarea",
      { rows: 12, "aria-label": "Rule", spellcheck: false },
      JSON.stringify(
        current ?? { name: "", action: actions[0] ?? "", target: {} },
        null,
        2,
      ),
    )
  );
  const error = h("p", { class: "px-warn-text", role: "alert" });
  const dialog = openDialog({
    title: current ? `Edit rule ${current.name}` : "Add auto-send rule",
    content: [
      h(
        "p",
        { class: "px-muted" },
        "Fields: name, action, target (field to globs), jobs, until (ISO time), require.",
      ),
      text,
      error,
      h(
        "div",
        { class: "px-dialog-actions" },
        h(
          "button",
          {
            type: "button",
            "data-px-write": true,
            onclick: async () => {
              const others = rules
                .filter((_, i) => i !== index)
                .map((r) => r.name);
              const parsed = parseRule(text.value, actions, others);
              if ("error" in parsed) {
                error.textContent = parsed.error;
                return;
              }
              const save = async () => {
                try {
                  await ctx.api.write("policy.set", {
                    outlet: outlet.outlet,
                    auto_when: withRule(rules, index, parsed.rule),
                  });
                  dialog.close();
                  saved();
                } catch (err) {
                  if (err instanceof ApiError && err.status !== 401) {
                    showToast(errorText(err), { error: true });
                  }
                }
              };
              const line = ruleConfirmLine(outlet.outlet, parsed.rule);
              const looser = ruleLoosens(current ?? null, parsed.rule);
              if (!looser || (await askLoosening([line]))) await save();
            },
          },
          "Save",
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

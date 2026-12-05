// The prompts a status change asks for (ux/board.md sections 1.4 and 3.2):
// "Waiting on" for Waiting, and the outcome, with a confirm for Cancelled,
// for Done. The board and the card popup share them.

import { openDialog } from "../dialog.js";
import { h } from "../dom.js";
import { confirmDialog } from "./labels.js";

/**
 * The "Waiting on" prompt; null on Cancel.
 * @returns {Promise<string | null>}
 */
export function askWaiting() {
  return new Promise((resolve) => {
    /** @type {string | null} */
    let answer = null;
    const input = /** @type {HTMLInputElement} */ (
      h("input", { type: "text", "aria-label": "Waiting on" })
    );
    const ok = () => {
      if (!input.value.trim()) return;
      answer = input.value.trim();
      dialog.close();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") ok();
    });
    const dialog = openDialog({
      title: "Waiting on",
      onClose: () => resolve(answer),
      content: [
        input,
        h(
          "div",
          { class: "px-actions" },
          h("button", { type: "button", onclick: ok }, "Move"),
          h(
            "button",
            { type: "button", onclick: () => dialog.close() },
            "Cancel",
          ),
        ),
      ],
    });
  });
}

/**
 * The Done dialog: the outcome, with a confirm for Cancelled; null on
 * Cancel.
 * @param {string} id
 * @returns {Promise<string | null>}
 */
export async function askOutcome(id) {
  const name = `px-outcome-${id}`;
  /** @param {string} value @param {string} text */
  const radio = (value, text) =>
    h(
      "label",
      {},
      h("input", {
        type: "radio",
        name,
        value,
        checked: value === "completed",
      }),
      ` ${text}`,
    );
  /** @type {string | null} */
  const outcome = await new Promise((resolve) => {
    /** @type {string | null} */
    let answer = null;
    const dialog = openDialog({
      title: `Move ${id} to Done`,
      onClose: () => resolve(answer),
      content: [
        h(
          "fieldset",
          {},
          h("legend", {}, "Outcome"),
          radio("completed", "Completed"),
          radio("cancelled", "Cancelled"),
          radio("dismissed", "Dismissed"),
        ),
        h(
          "div",
          { class: "px-actions" },
          h(
            "button",
            {
              type: "button",
              onclick: () => {
                answer =
                  /** @type {HTMLInputElement | null} */ (
                    dialog.el.querySelector(`input[name="${name}"]:checked`)
                  )?.value ?? "completed";
                dialog.close();
              },
            },
            "Move",
          ),
          h(
            "button",
            { type: "button", onclick: () => dialog.close() },
            "Cancel",
          ),
        ),
      ],
    });
  });
  if (outcome !== "cancelled") return outcome;
  const sure = await confirmDialog(
    `Mark ${id} as cancelled?`,
    "Mark cancelled",
  );
  return sure ? outcome : null;
}

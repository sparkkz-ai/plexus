// The prompts a status change asks for (ux/board.md sections 1.4 and 3.2):
// "Waiting on" for Waiting, and the outcome, with a confirm for Cancelled,
// for Done. The board and the card popup share them.

import { openDialog } from "../dialog.js";
import { h } from "../dom.js";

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

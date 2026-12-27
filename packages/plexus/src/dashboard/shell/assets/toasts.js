// Toasts (ux/README.md section 7): bottom right, at most 3, closed after
// 6 s, or 10 s with a button, unless they report an error. One the pointer or
// focus is on stays. Announced through live regions.

import { h } from "./dom.js";

const MAX = 3;
const CLOSE_MS = 6000;
const CLOSE_ACTION_MS = 10_000;

/** @type {HTMLElement | null} */
let root = null;
/** @type {HTMLElement | null} */
let polite = null;
/** @type {HTMLElement | null} */
let assertive = null;

/** @param {HTMLElement} container */
export function mountToasts(container) {
  polite = h("div", { class: "px-sr", "aria-live": "polite" });
  assertive = h("div", { class: "px-sr", "aria-live": "assertive" });
  root = h(
    "div",
    { class: "px-toasts", "data-testid": "toasts" },
    polite,
    assertive,
  );
  container.append(root);
}

/**
 * @param {string} text
 * @param {{ error?: boolean, action?: { label: string, run: () => void } }} [options]
 *   `action`: a button (such as Undo) that runs once and closes the toast.
 */
export function showToast(text, options = {}) {
  if (!root) return;
  const error = options.error === true;
  const toast = h(
    "div",
    { class: error ? "px-toast px-toast-error" : "px-toast", "data-toast": "" },
    h("span", { "data-toast-text": "" }, text),
    options.action &&
      h(
        "button",
        {
          type: "button",
          class: "px-toast-action",
          onclick: () => {
            toast.remove();
            options.action?.run();
          },
        },
        options.action.label,
      ),
    h(
      "button",
      {
        type: "button",
        class: "px-toast-close",
        "aria-label": "Close notification",
        onclick: () => toast.remove(),
      },
      "×",
    ),
  );
  root.append(toast);
  const shown = root.querySelectorAll("[data-toast]");
  for (let i = 0; i < shown.length - MAX; i++) shown[i].remove();
  const region = error ? assertive : polite;
  if (region) region.textContent = text;
  if (error) return;
  const ms = options.action ? CLOSE_ACTION_MS : CLOSE_MS;
  let timer = setTimeout(() => toast.remove(), ms);
  const hold = () => clearTimeout(timer);
  const go = () => {
    hold();
    timer = setTimeout(() => toast.remove(), ms);
  };
  toast.addEventListener("pointerenter", hold);
  toast.addEventListener("focusin", hold);
  toast.addEventListener("pointerleave", go);
  toast.addEventListener("focusout", go);
}

// Dialogs (ux/README.md section 12.2): they trap focus, return focus to
// the control that opened them, and have a labelled close button. Esc
// closes the top one (`closeTop`).

import { h } from "./dom.js";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** @type {{ close: () => void }[]} */
const stack = [];
let seq = 0;

/**
 * Keeps Tab and Shift+Tab inside `el`.
 * @param {HTMLElement} el
 */
export function trapFocus(el) {
  el.addEventListener("keydown", (e) => {
    if (e.key !== "Tab") return;
    const items = /** @type {HTMLElement[]} */ ([
      ...el.querySelectorAll(FOCUSABLE),
    ]).filter((x) => x.offsetParent !== null);
    if (items.length === 0) {
      e.preventDefault();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });
}

/**
 * Opens a modal dialog over the page.
 * @param {{ title: string, content: (Node | string)[], className?: string, onClose?: () => void }} options
 * @returns {{ el: HTMLElement, close: () => void }}
 */
export function openDialog(options) {
  const opener = /** @type {HTMLElement | null} */ (document.activeElement);
  const titleId = `px-dialog-${++seq}`;
  const dialog = h(
    "div",
    {
      class: `px-dialog ${options.className ?? ""}`.trim(),
      role: "dialog",
      "aria-modal": "true",
      "aria-labelledby": titleId,
    },
    h(
      "button",
      {
        type: "button",
        class: "px-close",
        "aria-label": "Close",
        onclick: () => close(),
      },
      "×",
    ),
    h("h2", { id: titleId }, options.title),
    ...options.content,
  );
  const overlay = h("div", { class: "px-overlay" }, dialog);
  trapFocus(dialog);
  let open = true;
  const entry = { close };
  function close() {
    if (!open) return;
    open = false;
    overlay.remove();
    const i = stack.indexOf(entry);
    if (i >= 0) stack.splice(i, 1);
    options.onClose?.();
    if (opener?.isConnected) opener.focus();
  }
  stack.push(entry);
  document.body.append(overlay);
  const first =
    /** @type {HTMLElement | null} */ (
      dialog.querySelector('[role="menuitem"]')
    ) ?? /** @type {HTMLElement | null} */ (dialog.querySelector(FOCUSABLE));
  first?.focus();
  return { el: dialog, close };
}

/**
 * Asks before something is done; true when the user agrees.
 * @param {{ title: string, content: (Node | string)[], label: string }} options
 *   A string is a paragraph; `label` is the button that agrees.
 * @returns {Promise<boolean>}
 */
export function confirmDialog({ title, content, label }) {
  return new Promise((resolve) => {
    let agreed = false;
    const dialog = openDialog({
      title,
      content: [
        ...content.map((c) => (typeof c === "string" ? h("p", {}, c) : c)),
        h(
          "div",
          { class: "px-dialog-actions" },
          h(
            "button",
            {
              type: "button",
              class: "px-primary",
              "data-px-write": true,
              onclick: () => {
                agreed = true;
                dialog.close();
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
      onClose: () => resolve(agreed),
    });
  });
}

/** Closes the top dialog; false when none is open. */
export function closeTop() {
  const top = stack[stack.length - 1];
  if (!top) return false;
  top.close();
  return true;
}

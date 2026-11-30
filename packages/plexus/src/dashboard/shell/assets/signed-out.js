// The signed-out modal (ux/settings.md section 3.3): "You have been signed
// out" with the sign-in instructions of section 3.1, over the greyed page.
// It has no close button; signing in again reloads the page.

import { h } from "./dom.js";

/**
 * True when the page holds typed text not yet saved: an open section or
 * message editor, or a settings section marked `data-dirty`. Filter boxes
 * and password fields do not count.
 */
export function hasUnsavedEdits() {
  if (document.querySelector("[data-dirty]")) return true;
  for (const el of document.querySelectorAll('textarea, input[type="text"]')) {
    const box = /** @type {HTMLInputElement | HTMLTextAreaElement} */ (el);
    if (box.hasAttribute("data-px-filter")) continue;
    if (box.value.trim() !== "" && box.value !== box.defaultValue) return true;
  }
  return false;
}

/** Shows the modal once. */
export function showSignedOut() {
  if (document.querySelector(".px-signed-out")) return;
  const dialog = h(
    "div",
    {
      class: "px-dialog px-signed-out",
      role: "alertdialog",
      "aria-modal": "true",
      "aria-labelledby": "px-signed-out-title",
    },
    h("h2", { id: "px-signed-out-title" }, "You have been signed out"),
    h("p", {}, "To sign in, do one of these:"),
    h(
      "ul",
      {},
      h("li", {}, "In the tray app, choose Open dashboard."),
      h(
        "li",
        {},
        "In the tray app, choose Copy sign-in link and open it in this browser within 60 seconds.",
      ),
      h("li", {}, "In a terminal, run: ", h("code", {}, "plexus open")),
    ),
  );
  document.body.append(h("div", { class: "px-overlay" }, dialog));
  dialog.setAttribute("tabindex", "-1");
  dialog.focus();
}

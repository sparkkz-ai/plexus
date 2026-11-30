// Announcements for screen readers that are not toasts, such as a move
// made by keyboard (ux/README.md section 12.2).

import { h } from "./dom.js";

/** @type {HTMLElement | null} */
let region = null;

/** @param {HTMLElement} container */
export function mountAnnouncer(container) {
  region = h("div", {
    class: "px-sr",
    "aria-live": "polite",
    "data-testid": "announcer",
  });
  container.append(region);
}

/** @param {string} text */
export function announce(text) {
  if (region) region.textContent = text;
}

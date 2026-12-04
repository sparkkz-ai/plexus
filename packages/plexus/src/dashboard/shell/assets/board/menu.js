// The card menu: one dropdown that a tile's `⋯` button opens under the
// button and a right-click opens at the pointer. Arrows, Home and End move
// between items, Enter chooses, Escape and Tab close, a click elsewhere
// closes, and focus goes back to the control that opened it.

import { h } from "../dom.js";

const ITEM = '[role="menuitem"]:not(:disabled)';
const EDGE = 4;

/**
 * @typedef {{ label: string, run: () => void, write?: boolean }
 *   | { node: HTMLElement }
 *   | "-"} MenuItem
 */

/** @type {{ close: () => void } | null} */
let shown = null;

/** Closes the open menu, if any. */
export function closeMenu() {
  shown?.close();
}

/**
 * Opens a menu with its top left corner at `x`, `y` (viewport pixels),
 * moved in so it stays on screen.
 * @param {{ x: number, y: number, label: string, items: MenuItem[],
 *   returnFocus?: () => HTMLElement | null }} options
 * @returns {{ el: HTMLElement, close: () => void }}
 */
export function showMenu({ x, y, label, items, returnFocus }) {
  closeMenu();
  const el = h("div", {
    class: "px-dropdown",
    role: "menu",
    "aria-label": label,
  });
  for (const item of items) {
    if (item === "-") {
      el.append(h("hr", { role: "separator" }));
    } else if ("node" in item) {
      el.append(item.node);
    } else {
      el.append(
        h(
          "button",
          {
            type: "button",
            role: "menuitem",
            "data-px-write": item.write === false ? null : "",
            onclick: () => {
              close(false);
              item.run();
            },
          },
          item.label,
        ),
      );
    }
  }

  /** @param {boolean} [back] Whether focus returns to the opener. */
  function close(back = true) {
    if (shown !== entry) return;
    shown = null;
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", keys, true);
    window.removeEventListener("resize", closeMenu);
    for (const type of ["wheel", "touchmove"]) {
      window.removeEventListener(type, scrolled, true);
    }
    el.remove();
    if (back) returnFocus?.()?.focus();
  }
  const entry = { close };

  /** @param {Event} e */
  function outside(e) {
    if (!el.contains(/** @type {Node} */ (e.target))) close(false);
  }

  /** @param {Event} e */
  function scrolled(e) {
    if (!el.contains(/** @type {Node} */ (e.target))) close(false);
  }

  /** @param {KeyboardEvent} e */
  function keys(e) {
    if (!el.contains(/** @type {Node} */ (e.target))) return;
    const all = /** @type {HTMLElement[]} */ ([...el.querySelectorAll(ITEM)]);
    const at = all.indexOf(/** @type {HTMLElement} */ (document.activeElement));
    /** @type {HTMLElement | undefined} */
    let next;
    if (e.key === "ArrowDown") next = all[(at + 1) % all.length];
    else if (e.key === "ArrowUp") {
      next = all[(at < 0 ? 0 : at + all.length - 1) % all.length];
    } else if (e.key === "Home") next = all[0];
    else if (e.key === "End") next = all[all.length - 1];
    else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    } else if (e.key === "Tab") {
      close();
      return;
    } else {
      // Other keys act on the focused item; the page's shortcuts stay out.
      e.stopPropagation();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    next?.focus();
  }

  document.body.append(el);
  const box = el.getBoundingClientRect();
  const left = Math.max(EDGE, Math.min(x, innerWidth - box.width - EDGE));
  const top = Math.max(EDGE, Math.min(y, innerHeight - box.height - EDGE));
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  shown = entry;
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("keydown", keys, true);
  window.addEventListener("resize", closeMenu);
  // The user scrolling the page closes it; a scroll the browser makes to
  // show a focused item does not.
  for (const type of ["wheel", "touchmove"]) {
    window.addEventListener(type, scrolled, { capture: true, passive: true });
  }
  /** @type {HTMLElement | null} */ (el.querySelector(ITEM))?.focus();
  return { el, close };
}

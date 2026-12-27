// The card menu: one dropdown that a tile's `⋯` button opens under the
// button and a right-click opens at the pointer. Arrows, Home and End move
// between items, Enter chooses, Escape and Tab close, a click elsewhere
// closes, and focus goes back to the control that opened it. An item with
// `submenu` opens a second menu beside it when the pointer rests on it, or on
// Right, Enter, Space or a click; Left and Escape close that and return focus
// to the item.

import { h } from "../dom.js";

const ITEM = '[role="menuitem"]:not(:disabled)';
const EDGE = 4;
/** How long the pointer rests on an item before a submenu opens or closes. */
const HOVER_MS = 90;

/**
 * @typedef {{ label: string, run: () => void, write?: boolean }
 *   | { label: string, note: string }
 *   | { label: string, submenu: MenuItem[] }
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
  /** @type {{ trigger: HTMLElement, panel: HTMLElement } | null} */
  let open = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let resting;
  /** @param {() => void} [then] */
  const rest = (then) => {
    clearTimeout(resting);
    if (then) resting = setTimeout(then, HOVER_MS);
  };

  /** @param {HTMLElement} panel @param {MenuItem[]} list */
  function fill(panel, list) {
    for (const item of list) {
      if (item === "-") {
        panel.append(h("hr", { role: "separator" }));
      } else if ("node" in item) {
        panel.append(item.node);
      } else if ("submenu" in item) {
        const sub = h("div", {
          class: "px-dropdown px-submenu",
          role: "menu",
          "aria-label": item.label,
          hidden: "",
        });
        sub.addEventListener("pointerenter", () => rest());
        fill(sub, item.submenu);
        const trigger = h(
          "button",
          {
            type: "button",
            role: "menuitem",
            class: "px-has-submenu",
            "aria-haspopup": "menu",
            "aria-expanded": "false",
            "data-px-write": "",
            onclick: () => show(trigger, sub),
            onpointerenter: (/** @type {PointerEvent} */ e) => {
              if (e.pointerType !== "mouse") return;
              rest(() => {
                if (open?.trigger === trigger) return;
                shut();
                trigger.focus();
                show(trigger, sub, false);
              });
            },
          },
          item.label,
        );
        panel.append(trigger, sub);
      } else if ("note" in item) {
        panel.append(
          h(
            "button",
            { type: "button", role: "menuitem", disabled: true },
            item.label,
            h("span", { class: "px-menu-note" }, item.note),
          ),
        );
      } else {
        panel.append(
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
              onpointerenter: () => {
                if (panel === el) rest(() => open && shut());
              },
            },
            item.label,
          ),
        );
      }
    }
  }

  /**
   * Shows `panel` beside `trigger` and focuses its first item.
   * @param {HTMLElement} trigger
   * @param {HTMLElement} panel
   * @param {boolean} [enter] Whether focus goes to the first item.
   */
  function show(trigger, panel, enter = true) {
    rest();
    shut();
    panel.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    const t = trigger.getBoundingClientRect();
    const box = panel.getBoundingClientRect();
    const right = t.right + 2;
    const left =
      right + box.width + EDGE <= innerWidth
        ? right
        : Math.max(EDGE, t.left - box.width - 2);
    const top = Math.max(
      EDGE,
      Math.min(t.top, innerHeight - box.height - EDGE),
    );
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
    open = { trigger, panel };
    if (!enter) return;
    /** @type {HTMLElement | null} */ (panel.querySelector(ITEM))?.focus();
  }

  /** Closes the open submenu and focuses its item. */
  function shut() {
    if (!open) return;
    const { trigger, panel } = open;
    open = null;
    panel.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    trigger.focus();
  }

  fill(el, items);

  /** @param {boolean} [back] Whether focus returns to the opener. */
  function close(back = true) {
    if (shown !== entry) return;
    shown = null;
    rest();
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
    const panel = open?.panel.contains(document.activeElement)
      ? open.panel
      : el;
    const all = /** @type {HTMLElement[]} */ (
      [...panel.querySelectorAll(ITEM)].filter(
        (n) => n.closest('[role="menu"]') === panel,
      )
    );
    const active = /** @type {HTMLElement} */ (document.activeElement);
    const at = all.indexOf(active);
    /** @type {HTMLElement | undefined} */
    let next;
    const sub = active?.getAttribute?.("aria-haspopup") === "menu";
    if (
      sub &&
      (e.key === "ArrowRight" || e.key === "Enter" || e.key === " ") &&
      active.nextElementSibling instanceof HTMLElement
    ) {
      e.preventDefault();
      e.stopPropagation();
      show(active, active.nextElementSibling);
      return;
    } else if (open && e.key === "ArrowLeft") {
      e.preventDefault();
      e.stopPropagation();
      shut();
      return;
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation();
      shut();
      return;
    } else if (e.key === "ArrowDown") next = all[(at + 1) % all.length];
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
    if (panel === el) shut();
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

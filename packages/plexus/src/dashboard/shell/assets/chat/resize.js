// The Chat panel's left border: drag it, or use the arrow keys, to set the
// panel's width; a double-click sets it back. The width is kept in this
// browser. `chat.css` holds it to what the window has room for.

import { h } from "../dom.js";

export const WIDTH_KEY = "px.chat.width";
const WIDTH_VAR = "--px-chat-set";
const DEFAULT = 380;
export const MIN = 300;
const MAX = 1200;
const STEP = 20;

/**
 * A stored or dragged width, in whole pixels; null for none.
 * @param {unknown} value
 */
export function chatWidth(value) {
  const n = Math.round(Number(value ?? Number.NaN));
  if (!Number.isFinite(n) || value === "") return null;
  return Math.min(MAX, Math.max(MIN, n));
}

/**
 * @param {{ panel: HTMLElement, read: (key: string) => string | null,
 *   store: (key: string, value: string | null) => void }} deps
 */
export function createResize({ panel, read, store }) {
  const root = document.documentElement;
  const shown = () => Math.round(panel.getBoundingClientRect().width);

  /** @param {number | null} width Null for the default. */
  function set(width) {
    if (width === null) root.style.removeProperty(WIDTH_VAR);
    else root.style.setProperty(WIDTH_VAR, `${width}px`);
    el.setAttribute("aria-valuenow", String(width ?? DEFAULT));
  }

  /** Sets and keeps a width, as shown. @param {number | null} width */
  function keep(width) {
    set(width);
    const now = width === null ? null : chatWidth(shown());
    if (now !== null) set(now);
    store(WIDTH_KEY, now === null ? null : String(now));
  }

  const el = h("div", {
    class: "px-chat-resize",
    role: "separator",
    tabindex: "0",
    "aria-orientation": "vertical",
    "aria-label": "Chat width",
    "aria-valuemin": String(MIN),
    "aria-valuemax": String(MAX),
    title: "Drag to resize; double-click to reset",
    ondblclick: () => keep(null),
    onkeydown: (/** @type {KeyboardEvent} */ e) => {
      const by = { ArrowLeft: STEP, ArrowRight: -STEP }[e.key];
      if (!by) return;
      e.preventDefault();
      keep(chatWidth(shown() + by));
    },
    onpointerdown: (/** @type {PointerEvent} */ e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      // From where the border was taken, so it does not jump to the pointer.
      const from = e.clientX + shown();
      let moved = false;
      const move = (/** @type {PointerEvent} */ m) => {
        moved = true;
        set(chatWidth(from - m.clientX));
      };
      const end = () => {
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", end);
        el.removeEventListener("pointercancel", end);
        el.removeAttribute("data-dragging");
        if (moved) keep(chatWidth(shown()));
      };
      el.setAttribute("data-dragging", "");
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", end);
      el.addEventListener("pointercancel", end);
    },
  });
  set(chatWidth(read(WIDTH_KEY)));
  return el;
}

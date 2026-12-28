// A panel's border that sets its size: drag it, or use the arrow keys; a
// double-click sets it back. The size is kept in this browser and given to
// the style sheet as a custom property, which holds it to what the window
// has room for.

import { h } from "./dom.js";

const STEP = 20;

/** @param {string} key */
export function stored(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** @param {string} key @param {string | null} value */
export function store(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // The page works without localStorage.
  }
}

/**
 * @param {object} options
 * @param {() => Element} options.panel The panel the border is on.
 * @param {"width" | "height"} options.side `width` for a left border,
 *   `height` for a top border.
 * @param {string} options.label
 * @param {string} options.className
 * @param {string} options.key Where the browser keeps the size.
 * @param {string} options.property The custom property that takes it.
 * @param {number} options.min
 * @param {number} options.max
 * @param {number} options.usual About what the panel has with no size set.
 */
export function createResize(options) {
  const { panel, side, label, className, key, property, min, max, usual } =
    options;
  const wide = side === "width";
  const root = document.documentElement;
  const shown = () => Math.round(panel().getBoundingClientRect()[side]);
  const held = (/** @type {number} */ n) =>
    Math.min(max, Math.max(min, Math.round(n)));
  const at = (/** @type {PointerEvent} */ e) => (wide ? e.clientX : e.clientY);

  /** @param {number | null} size Null for the usual size. */
  function set(size) {
    if (size === null) root.style.removeProperty(property);
    else root.style.setProperty(property, `${size}px`);
    el.setAttribute("aria-valuenow", String(size ?? usual));
  }

  /** Sets and keeps a size, as shown. @param {number | null} size */
  function keep(size) {
    set(size);
    const now = size === null ? null : held(shown());
    if (now !== null) set(now);
    store(key, now === null ? null : String(now));
  }

  const el = h("div", {
    class: className,
    role: "separator",
    tabindex: "0",
    "aria-orientation": wide ? "vertical" : "horizontal",
    "aria-label": label,
    "aria-valuemin": String(min),
    "aria-valuemax": String(max),
    title: "Drag to resize; double-click to reset",
    ondblclick: () => keep(null),
    onkeydown: (/** @type {KeyboardEvent} */ e) => {
      const by = (
        wide
          ? { ArrowLeft: STEP, ArrowRight: -STEP }
          : { ArrowUp: STEP, ArrowDown: -STEP }
      )[e.key];
      if (!by) return;
      e.preventDefault();
      keep(held(shown() + by));
    },
    onpointerdown: (/** @type {PointerEvent} */ e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      // From where the border was taken, so it does not jump to the pointer.
      const from = at(e) + shown();
      let moved = false;
      const move = (/** @type {PointerEvent} */ m) => {
        moved = true;
        set(held(from - at(m)));
      };
      const end = () => {
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", end);
        el.removeEventListener("pointercancel", end);
        el.removeAttribute("data-dragging");
        if (moved) keep(held(shown()));
      };
      el.setAttribute("data-dragging", "");
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", end);
      el.addEventListener("pointercancel", end);
    },
  });
  const kept = Number(stored(key) ?? Number.NaN);
  set(kept > 0 ? held(kept) : null);
  return el;
}

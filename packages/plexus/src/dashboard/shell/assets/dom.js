// A small element builder. Text is always set as text, never as HTML
// (ux/README.md section 1, "Untrusted text").

/**
 * @typedef {Node | string | number | null | undefined | false} Child
 */

/**
 * Builds an element. An `on<event>` attribute holding a function adds a
 * listener; `true` sets an empty attribute; `null`, `undefined` and `false`
 * are skipped.
 * @param {string} tag
 * @param {Record<string, unknown>} [attrs]
 * @param {...(Child | Child[])} children
 * @returns {HTMLElement}
 */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith("on") && typeof value === "function") {
      el.addEventListener(key.slice(2), /** @type {EventListener} */ (value));
    } else {
      el.setAttribute(key, value === true ? "" : String(value));
    }
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

/** The short form of a ULID: its last 8 characters. @param {string} id */
export function shortId(id) {
  return id.slice(-8);
}

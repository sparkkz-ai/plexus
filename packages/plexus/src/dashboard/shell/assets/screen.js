// A screen's data states (ux/README.md section 5): loading after 150 ms,
// empty, error with Try again, and the revision rule of section 9 (a result
// older than the one shown is ignored). Offline is page-wide (shell.js).

import { ApiError, NetworkError } from "./api.js";
import { h } from "./dom.js";

const LOADING_AFTER_MS = 150;

/**
 * @typedef {object} ScreenOptions
 * @property {HTMLElement} container
 * @property {() => Promise<import("./api.js").Reply>} load
 * @property {(result: any) => (Node | string)[]} render
 * @property {(result: any) => boolean} [isEmpty]
 * @property {string} [emptyText]
 * @property {number} [skeletonRows]
 * @property {(error: ApiError) => (Node | string)[] | null} [failed] Draws
 *   an error itself (such as "Not found"); null for the default.
 * @property {() => boolean} [hold] True while the user is editing in the
 *   screen: a result that arrives then is not drawn, so it cannot wipe what
 *   they typed. The screen fetches again when the edit ends.
 */

/** @param {ScreenOptions} options */
export function createScreen(options) {
  const { container } = options;
  let shownRev = -1;
  let shown = false;
  let seq = 0;
  /** The result drawn as ready or empty; null after any other state. */
  let drawn = /** @type {string | null} */ (null);

  /**
   * @param {string} state
   * @param {(Node | string)[]} children
   */
  function show(state, children) {
    drawn = null;
    container.replaceChildren(h("div", { "data-state": state }, ...children));
  }

  /** @param {import("./api.js").Reply} reply */
  function apply(reply) {
    if (reply.rev < shownRev) return;
    shownRev = reply.rev;
    shown = true;
    if (options.isEmpty?.(reply.result)) {
      show("empty", [
        h("p", { class: "px-empty" }, options.emptyText ?? "Nothing here."),
      ]);
    } else {
      show("ready", options.render(reply.result));
    }
    drawn = JSON.stringify(reply.result);
  }

  /** @param {unknown} err */
  function fail(err) {
    if (err instanceof NetworkError) return;
    if (!(err instanceof ApiError)) {
      show("error", [h("p", {}, String(err))]);
      return;
    }
    if (err.status === 401) return;
    const own = options.failed?.(err);
    if (own) {
      show("error", own);
      return;
    }
    show("error", [
      h("p", { class: "px-error-message" }, err.message),
      h("p", { class: "px-error-code" }, h("code", {}, err.code)),
      h(
        "button",
        { type: "button", onclick: () => void refetch(true) },
        "Try again",
      ),
    ]);
  }

  /** @param {boolean} [again] From Try again: show loading again. */
  async function refetch(again = false) {
    const mine = ++seq;
    if (again) shown = false;
    const timer = shown
      ? null
      : setTimeout(() => {
          if (mine !== seq || shown) return;
          const rows = Array.from({ length: options.skeletonRows ?? 3 }, () =>
            h("div", { class: "px-skeleton", "aria-hidden": "true" }),
          );
          show("loading", [h("span", { class: "px-sr" }, "Loading"), ...rows]);
        }, LOADING_AFTER_MS);
    try {
      const reply = await options.load();
      if (mine !== seq || (shown && options.hold?.())) return;
      // Redrawing the same result would only reset what the user is doing
      // in it, such as an open menu or half-typed text.
      if (reply.rev >= shownRev && JSON.stringify(reply.result) === drawn) {
        shownRev = reply.rev;
      } else {
        apply(reply);
      }
    } catch (err) {
      if (mine === seq && !(shown && options.hold?.())) fail(err);
    } finally {
      clearTimeout(timer);
    }
  }

  return { refetch, apply };
}

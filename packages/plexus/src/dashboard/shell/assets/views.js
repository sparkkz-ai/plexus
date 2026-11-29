// The shell's own views: the Board, the card popup and the approval view as
// first, minimal versions, and a placeholder for every other route. The
// board, inbox, outbox, sessions and settings items replace them by calling
// `registerView` with the same route name.

import { ApiError } from "./api.js";
import { h } from "./dom.js";

/**
 * @typedef {import("./routes.js").Route} Route
 * @typedef {import("./api.js").Reply} Reply
 *
 * @typedef {object} ViewContext Services the shell gives a view.
 * @property {typeof import("./api.js")} api
 * @property {typeof import("./screen.js").createScreen} screen
 * @property {() => Promise<Reply>} board `board.show`, shared with the header.
 * @property {(listener: (reply: Reply) => void) => () => void} onBoard Each
 *   new `board.show` result; returns the unsubscribe function.
 * @property {(name: string, args?: Record<string, unknown>, options?: { thing?: string, read?: boolean }) => Promise<any>} run
 *   Runs a command and shows a failure as a toast.
 *
 * @typedef {object} Mounted
 * @property {() => void} refetch Fetch the screen's data again.
 * @property {(events: { type: string, job: string | null, id: string }[]) => void} [events]
 *   The events of a `change` frame.
 * @property {() => void} [unmount]
 *
 * @typedef {object} View
 * @property {string} title
 * @property {boolean} [overlay] Drawn over the current screen (card popup).
 * @property {(el: HTMLElement, route: Route, ctx: ViewContext) => Mounted} mount
 */

const EMPTY_BOARD =
  "No jobs yet. Create one with + in To do, or accept an item from the inbox.";

/** "Not found" with a link back to the Board (ux/README.md section 2). */
const notFound = () => [
  h("p", {}, "Not found"),
  h("a", { href: "#/board" }, "Back to the Board"),
];

/** @param {ApiError} err */
const missing = (err) => (err.code === "not_found" ? notFound() : null);

/** @type {View} */
export const boardView = {
  title: "Board",
  mount(el, _route, ctx) {
    const body = h("div");
    el.append(
      h(
        "section",
        { class: "px-board", "data-testid": "board", "aria-label": "Board" },
        body,
      ),
    );
    const screen = ctx.screen({
      container: body,
      load: ctx.board,
      isEmpty: (r) =>
        (r.columns ?? []).every(
          (/** @type {any} */ c) => (c.cards ?? []).length === 0,
        ),
      emptyText: EMPTY_BOARD,
      render: (r) =>
        r.columns.map((/** @type {any} */ col) =>
          h(
            "section",
            { class: "px-column", "aria-label": col.title },
            h("h2", {}, col.title),
            col.cards.length > 0
              ? h(
                  "ul",
                  {},
                  col.cards.map((/** @type {any} */ card) =>
                    h(
                      "li",
                      {},
                      h(
                        "a",
                        { href: `#/card/${encodeURIComponent(card.id)}` },
                        card.title,
                      ),
                    ),
                  ),
                )
              : h("p", { class: "px-muted" }, "Nothing here"),
          ),
        ),
    });
    const off = ctx.onBoard((reply) => screen.apply(reply));
    void screen.refetch();
    return { refetch: () => void screen.refetch(), unmount: off };
  },
};

/** @type {View} */
export const cardView = {
  title: "Card",
  overlay: true,
  mount(el, route, ctx) {
    const slug = route.param.startsWith("job:") ? route.param.slice(4) : null;
    const body = h("div");
    el.append(h("h2", { id: "px-popup-title" }, route.param), body);
    const screen = ctx.screen({
      container: body,
      load: () =>
        slug
          ? ctx.api.read("job.show", { id: slug })
          : Promise.reject(
              new ApiError({ code: "not_found", message: "Not found" }, 404),
            ),
      render: (job) => [h("p", {}, job.title ?? slug)],
      failed: missing,
    });
    void screen.refetch();
    return {
      refetch: () => void screen.refetch(),
      events(events) {
        if (
          events.some(
            (e) =>
              e.job === slug &&
              (e.type.startsWith("job.") || e.type === "doc.external_edit"),
          )
        ) {
          void screen.refetch();
        }
      },
    };
  },
};

/** @type {View} */
export const actionView = {
  title: "Approval",
  mount(el, route, ctx) {
    const body = h("div");
    el.append(
      h("section", { class: "px-action", "aria-label": "Approval" }, body),
    );
    const screen = ctx.screen({
      container: body,
      load: () => ctx.api.read("outbox.show", { id: route.param }),
      render: (action) => [
        h("h1", {}, action.summary ?? route.param),
        h("p", {}, `State: ${action.state}`),
      ],
      failed: missing,
    });
    void screen.refetch();
    return {
      refetch: () => void screen.refetch(),
      events(events) {
        if (
          events.some((e) => e.type === "action.state" && e.id === route.param)
        ) {
          void screen.refetch();
        }
      },
    };
  },
};

/**
 * A screen that a later item builds.
 * @param {string} title
 * @returns {View}
 */
export function placeholderView(title) {
  return {
    title,
    mount(el) {
      el.append(
        h(
          "section",
          { "aria-label": title },
          h("h1", {}, title),
          h("p", { class: "px-muted" }, "This screen is not built yet."),
        ),
      );
      return { refetch: () => {} };
    },
  };
}

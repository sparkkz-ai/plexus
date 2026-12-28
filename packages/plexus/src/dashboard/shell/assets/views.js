// The shell's own views: the Board (board.js), the card popup
// (packages/dashboard/src/popup), the approval view as a first, minimal version, and a
// placeholder for every other route. The board, inbox, outbox, sessions and settings items replace them by calling
// `registerView` with the same route name.

import { appView } from "./app-view.js";
import { h } from "./dom.js";

export { boardView } from "./board.js";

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
 * @property {(text: string) => void} chatAbout Opens the Chat panel with
 *   `text` added to the message box, to ask about a card.
 * @property {(question?: string) => void} openChat Opens the Chat panel;
 *   with a question's message id, opens that question's reply box.
 * @property {() => void} closePopup Closes the open popup and returns to
 *   the screen behind it.
 * @property {(hash: string) => void} replaceHash Replaces the open screen's
 *   hash (such as the board's filters) without mounting the screen again.
 *
 * @typedef {object} Mounted
 * @property {() => void} refetch Fetch the screen's data again.
 * @property {(events: { type: string, job: string | null, id: string }[]) => void} [events]
 *   The events of a `change` frame.
 * @property {() => void} [unmount]
 * @property {() => boolean} [unsaved] Whether it holds typed text that
 *   closing it would lose.
 *
 * @typedef {object} View
 * @property {string} title
 * @property {boolean | ((route: Route) => boolean)} [overlay] Drawn over
 *   the current screen (card popup); a function decides per route.
 * @property {(el: HTMLElement, route: Route, ctx: ViewContext) => Mounted} mount
 */

/** "Not found" with a link back to the Board (ux/README.md section 2). */
const notFound = () => [
  h("p", {}, "Not found"),
  h("a", { href: "#/board" }, "Back to the Board"),
];

/** @param {import("./api.js").ApiError} err */
const missing = (err) => (err.code === "not_found" ? notFound() : null);

/** @type {View} */
export const cardView = {
  title: "Card",
  overlay: true,
  mount(el, route, ctx) {
    if (/^(job|inbox):/.test(route.param)) {
      // At its own width from the start, before the screen is loaded.
      if (route.param.startsWith("job:")) {
        el.closest(".px-popup")?.setAttribute("data-card-popup", "");
      }
      return appView(el, "popup", (screen) =>
        screen.mount(el, route.param, ctx),
      );
    }
    el.append(
      h("h2", { id: "px-popup-title" }, route.param),
      h("div", { "data-state": "error" }, ...notFound()),
    );
    return { refetch: () => {} };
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

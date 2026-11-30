// Window mode of the approval and proposal views (ux/tray.md sections 4 and
// 5): the tray's windows load `#/action/<id>?window=1` and
// `#/proposal/<id>?window=1`. The page then hides the header, offers Open in
// dashboard, and closes the window when the user's decision succeeds.

import { h } from "./dom.js";

export const TOO_LONG = "too long to review here.";
export const CHANGED_ELSEWHERE = "Changed elsewhere.";

/** @param {import("./routes.js").Route} route */
export const isWindow = (route) => route.query.window === "1";

/**
 * Hides the page chrome while a window-mode view is mounted.
 * @returns {() => void} Restores it.
 */
export function enterWindow() {
  if (!document.querySelector('link[href="/assets/window.css"]')) {
    document.head.append(
      h("link", { rel: "stylesheet", href: "/assets/window.css" }),
    );
  }
  document.body.classList.add("px-window");
  return () => document.body.classList.remove("px-window");
}

/**
 * Opens the same route without window mode in a new window; the tray loads
 * it in its signed-in app window.
 * @param {import("./routes.js").Route} route
 */
export function openInDashboardButton(route) {
  return h(
    "button",
    {
      type: "button",
      onclick: () =>
        window.open(
          `${location.origin}/#/${route.name}/${encodeURIComponent(route.param)}`,
          "_blank",
        ),
    },
    "Open in dashboard",
  );
}

/** Closes the window after a decision succeeded. */
export function closeWindow() {
  window.close();
}

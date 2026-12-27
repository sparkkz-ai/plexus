// The approval screen in a tray window, `#/approvals/<item>?window=1`: one
// item without the page's header.

import { h } from "./dom.js";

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

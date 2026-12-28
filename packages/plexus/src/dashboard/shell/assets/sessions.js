// The Sessions route, `#/sessions` (`?job=<id>` shows one job's). The screen
// is built from packages/dashboard into app/ and loaded on first use.

import { appView } from "./app-view.js";

/** @type {import("./views.js").View} */
export const sessionsView = {
  title: "Sessions",
  mount: (el, route, ctx) =>
    appView(el, "sessions", (screen) => screen.mount(el, route.query, ctx)),
};

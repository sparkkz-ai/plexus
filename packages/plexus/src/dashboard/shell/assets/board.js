// The Board's route, `#/board`. The screen is built from packages/dashboard
// into app/ and loaded on first use.

import { appView } from "./app-view.js";

/** @type {import("./views.js").View} */
export const boardView = {
  title: "Board",
  mount: (el, route, ctx) =>
    appView(el, "board", (screen) => screen.mount(el, route.query, ctx)),
};

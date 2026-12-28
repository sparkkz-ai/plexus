// Settings, `#/settings/<tab>`: built in packages/dashboard/src/settings. The
// modules below give command links their previews.

import { appView } from "./app-view.js";
import "./compact-preview.js";
import "./packages.js";
import "./proposals.js";

/** @type {import("./views.js").View} */
export const settingsView = {
  title: "Settings",
  mount: (el, route, ctx) =>
    appView(el, "settings", (screen) =>
      screen.mount(el, route.param, route.query, ctx),
    ),
};

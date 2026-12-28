// Settings (ux/settings.md section 1): route `#/settings/<tab>`, a tab list
// on the left (a select on phones) and the open tab. Tabs that later items
// build show a placeholder until they call `registerSettingsTab`.

import { appearanceTab } from "./appearance.js";
import { backupTab } from "./backup.js";
import { boardSettingsTab } from "./board-settings.js";
import { configFilesTab } from "./config-files.js";
import { loadErrorList } from "./contributions.js";
import { credentialsTab } from "./credentials.js";
import { doctorTab } from "./doctor.js";
import { h } from "./dom.js";
import { hostTab } from "./host-settings.js";
import { pluginsTab } from "./plugins.js";
import { policyTab } from "./policy.js";
import { proposalsTab } from "./proposals.js";
import { SETTINGS_TABS } from "./routes.js";
import { storageTab } from "./storage.js";

/**
 * @typedef {import("./views.js").ViewContext} ViewContext
 * @typedef {import("./views.js").Mounted} Mounted
 * @typedef {{ title: string, mount: (el: HTMLElement, ctx: ViewContext, query?: Record<string, string>) => Mounted }} SettingsTab
 */

const TITLES = /** @type {Record<string, string>} */ ({
  policy: "Send policy",
  host: "Agent host",
  plugins: "Plugins and packages",
  credentials: "Credentials",
  storage: "Storage",
  backup: "Backup",
  doctor: "Doctor",
  board: "Board",
  files: "Config files",
  proposals: "Config proposals",
  appearance: "Appearance",
});

/** @type {Map<string, SettingsTab>} */
const tabs = new Map([
  ["policy", policyTab],
  ["host", hostTab],
  ["credentials", credentialsTab],
  ["plugins", pluginsTab],
  ["board", boardSettingsTab],
  ["files", configFilesTab],
  ["proposals", proposalsTab],
  ["appearance", appearanceTab],
  ["storage", storageTab],
  ["backup", backupTab],
  ["doctor", doctorTab],
]);

/**
 * Registers the content of a settings tab.
 * @param {string} name One of `SETTINGS_TABS`.
 * @param {SettingsTab} tab
 */
export function registerSettingsTab(name, tab) {
  tabs.set(name, tab);
}

function addStyles() {
  if (document.querySelector('link[href="/assets/settings.css"]')) return;
  document.head.append(
    h("link", { rel: "stylesheet", href: "/assets/settings.css" }),
  );
}

/** @type {SettingsTab} */
const notBuilt = {
  title: "",
  mount(el) {
    el.append(h("p", { class: "px-muted" }, "This screen is not built yet."));
    return { refetch: () => {} };
  },
};

/** @type {import("./views.js").View} */
export const settingsView = {
  title: "Settings",
  mount(el, route, ctx) {
    addStyles();
    const current = route.param;
    const nav = h(
      "nav",
      { class: "px-settings-tabs", "aria-label": "Settings" },
      h(
        "ul",
        {},
        SETTINGS_TABS.map((tab) =>
          h(
            "li",
            {},
            h(
              "a",
              {
                href: `#/settings/${tab}`,
                "aria-current": tab === current ? "page" : null,
              },
              TITLES[tab],
            ),
          ),
        ),
      ),
    );
    const select = h(
      "select",
      {
        class: "px-settings-select",
        "aria-label": "Settings tab",
        onchange: (/** @type {Event} */ e) => {
          location.hash = `#/settings/${/** @type {HTMLSelectElement} */ (e.target).value}`;
        },
      },
      SETTINGS_TABS.map((tab) =>
        h("option", { value: tab, selected: tab === current }, TITLES[tab]),
      ),
    );
    const body = h("div", { class: "px-settings-body" });
    el.append(
      h(
        "section",
        { class: "px-settings", "aria-label": "Settings" },
        nav,
        h(
          "div",
          { class: "px-settings-main" },
          select,
          h("h1", {}, TITLES[current]),
          body,
        ),
      ),
    );
    if (current === "plugins") body.append(loadErrorList());
    return (tabs.get(current) ?? notBuilt).mount(body, ctx, route.query);
  },
};

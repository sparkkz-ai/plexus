// Settings > Appearance (ux/settings.md section 1): the theme for this
// browser, System, Light or Dark (ux/README.md section 13).

import { h } from "./dom.js";
import { setTheme, storedTheme } from "./theme.js";

const CHOICES = /** @type {const} */ ([
  ["system", "System"],
  ["light", "Light"],
  ["dark", "Dark"],
]);

/** @type {import("./settings.js").SettingsTab} */
export const appearanceTab = {
  title: "Appearance",
  mount(el) {
    const current = storedTheme();
    el.append(
      h(
        "fieldset",
        { class: "px-theme" },
        h("legend", {}, "Theme"),
        CHOICES.map(([value, label]) =>
          h(
            "label",
            {},
            h("input", {
              type: "radio",
              name: "px-theme",
              value,
              checked: value === current,
              onchange: () => setTheme(value),
            }),
            ` ${label}`,
          ),
        ),
        h("p", { class: "px-muted" }, "Saved in this browser only."),
      ),
    );
    return { refetch: () => {} };
  },
};

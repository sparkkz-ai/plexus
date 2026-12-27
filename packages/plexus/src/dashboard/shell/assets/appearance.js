// Settings > Appearance: the theme for this browser.

import { h } from "./dom.js";
import { setTheme, storedTheme, THEMES, themeAttr } from "./theme.js";

const CHOICES = [["system", "Follow the system"], ...THEMES];

/** @type {import("./settings.js").SettingsTab} */
export const appearanceTab = {
  title: "Appearance",
  mount(el) {
    const current = themeAttr(storedTheme()) ?? "system";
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
            value === "system"
              ? null
              : h("span", {
                  class: "px-swatch",
                  "data-swatch": value,
                  "aria-hidden": "true",
                }),
            label,
          ),
        ),
        h("p", { class: "px-muted" }, "Saved in this browser only."),
      ),
    );
    return { refetch: () => {} };
  },
};

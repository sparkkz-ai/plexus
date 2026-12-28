// Settings > Appearance: light, dark or as the system for this browser, and
// which themes those two are, for every browser.

import { h } from "./dom.js";
import {
  MODES,
  reloadColours,
  setTheme,
  storedTheme,
  THEME_EVENT,
} from "./theme.js";

/** @typedef {{ id: string, name: string, dark: boolean, built_in: boolean }} Theme */

/**
 * @param {string} title
 * @param {string} name
 * @param {{ value: string, label: string, swatch?: string }[]} choices
 * @param {string} current
 * @param {(value: string) => unknown} pick
 */
const radios = (title, name, choices, current, pick) =>
  h(
    "fieldset",
    { class: "px-theme" },
    h("legend", {}, title),
    choices.map(({ value, label, swatch }) =>
      h(
        "label",
        {},
        h("input", {
          type: "radio",
          name,
          value,
          checked: value === current,
          onchange: () => pick(value),
        }),
        swatch
          ? h("span", {
              class: "px-swatch",
              "data-swatch": swatch,
              "aria-hidden": "true",
            })
          : null,
        label,
      ),
    ),
  );

/** @type {import("./settings.js").SettingsTab} */
export const appearanceTab = {
  title: "Appearance",
  mount(el, ctx) {
    const mode = h("div");
    const themes = h("div", { "aria-live": "polite" });
    const showMode = () =>
      mode.replaceChildren(
        radios(
          "Show",
          "px-mode",
          [...MODES].map(([value, label]) => ({ value, label })),
          storedTheme(),
          setTheme,
        ),
        h(
          "p",
          { class: "px-muted" },
          "Saved in this browser only. The switch at the top of the page is the same setting.",
        ),
      );
    showMode();
    window.addEventListener(THEME_EVENT, showMode);

    /** @param {"light" | "dark"} kind @param {string} id */
    async function choose(kind, id) {
      await ctx.run("config.set", { key: `themes.${kind}`, value: id });
      reloadColours();
      await refetch();
    }

    async function refetch() {
      const { result } = await ctx.api.read("theme.list");
      const of = (/** @type {boolean} */ dark) =>
        result.themes
          .filter((/** @type {Theme} */ t) => t.dark === dark)
          .map((/** @type {Theme} */ t) => ({
            value: t.id,
            label: t.name,
            swatch: t.id,
          }));
      themes.replaceChildren(
        radios("Light theme", "px-light", of(false), result.light, (id) =>
          choose("light", id),
        ),
        radios("Dark theme", "px-dark", of(true), result.dark, (id) =>
          choose("dark", id),
        ),
        ...(result.problems.length
          ? [
              h(
                "div",
                { class: "px-theme-problems", role: "status" },
                h("h2", {}, "To check in custom/themes.yaml"),
                h(
                  "ul",
                  {},
                  result.problems.map((/** @type {string} */ p) =>
                    h("li", {}, p),
                  ),
                ),
              ),
            ]
          : []),
      );
    }
    el.append(
      mode,
      themes,
      h(
        "p",
        {},
        h(
          "a",
          {
            class: "px-button",
            href: "#/settings/files?path=custom/themes.yaml",
          },
          "Edit your own themes",
        ),
      ),
    );
    const load = () =>
      void refetch().catch((err) =>
        themes.replaceChildren(
          h(
            "p",
            { role: "alert" },
            `The themes could not be read: ${err.message}`,
          ),
        ),
      );
    load();
    return {
      refetch: load,
      events(/** @type {{ type: string }[]} */ events) {
        if (events.some((e) => e.type === "config.changed")) load();
      },
      unmount: () => window.removeEventListener(THEME_EVENT, showMode),
    };
  },
};

// A row of tabs for a list screen (Inbox, Outbox): one pressed at a time,
// the first can carry a count ("New 3").

import { h } from "./dom.js";

/**
 * @param {[key: string, label: string][]} tabs
 * @param {(key: string) => void} onSelect
 */
export function tabBar(tabs, onSelect) {
  /** @type {Map<string, HTMLElement>} */
  const buttons = new Map();
  let selected = tabs[0][0];
  const el = h(
    "div",
    { class: "px-list-tabs", role: "tablist" },
    tabs.map(([key, label]) => {
      const button = h(
        "button",
        {
          type: "button",
          role: "tab",
          "aria-selected": String(key === selected),
          onclick: () => {
            if (key === selected) return;
            selected = key;
            for (const [k, b] of buttons) {
              b.setAttribute("aria-selected", String(k === key));
            }
            onSelect(key);
          },
        },
        h("span", {}, label),
        h("span", { class: "px-count", "data-tab-count": "" }),
      );
      buttons.set(key, button);
      return button;
    }),
  );
  return {
    el,
    /** @param {string} key @param {number} n */
    count(key, n) {
      const slot = buttons.get(key)?.querySelector("[data-tab-count]");
      if (slot) slot.textContent = n > 0 ? ` ${n}` : "";
    },
  };
}

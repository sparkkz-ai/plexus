// Light, dark or as the system: a choice kept in this browser that sets
// `data-theme` on `<html>`. Which themes are light and dark is a setting, and
// the server puts their colours in `/themes.css`.

/** The `localStorage` key of the choice. */
export const THEME_KEY = "px.theme";

/** The choices, as stored and as shown. @type {Map<string, string>} */
export const MODES = new Map([
  ["light", "Light"],
  ["dark", "Dark"],
  ["system", "Follow the system"],
]);

/** What a browser may still hold from when it chose a theme by name. */
const FORMER = /** @type {Record<string, string>} */ ({
  blueprint: "dark",
  aubergine: "dark",
  fern: "light",
});

/** Fired on `window` after the choice changes. */
export const THEME_EVENT = "px-theme";

/**
 * The `data-theme` value for a choice, or null to follow the system.
 * @param {unknown} choice
 * @returns {string | null}
 */
export function themeAttr(choice) {
  const mode = FORMER[String(choice)] ?? choice;
  return mode === "light" || mode === "dark" ? mode : null;
}

/** The choice: `light`, `dark` or `system`. */
export function storedTheme() {
  try {
    return themeAttr(localStorage.getItem(THEME_KEY)) ?? "system";
  } catch {
    return "system";
  }
}

/** Sets `data-theme` from the stored choice. */
export function applyTheme() {
  const attr = themeAttr(storedTheme());
  if (attr) document.documentElement.dataset.theme = attr;
  else delete document.documentElement.dataset.theme;
}

/**
 * Stores and applies a choice.
 * @param {string} choice `light`, `dark` or `system`
 */
export function setTheme(choice) {
  try {
    if (choice === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, choice);
  } catch {
    // The page works without localStorage.
  }
  applyTheme();
  window.dispatchEvent(new Event(THEME_EVENT));
}

/** Loads the colours again; the old ones stay until the new ones are here. */
export function reloadColours() {
  const links = () => [
    ...document.querySelectorAll('link[href^="/themes.css"]'),
  ];
  const last = links().at(-1);
  if (!last) return;
  const next = /** @type {HTMLLinkElement} */ (last.cloneNode());
  next.href = `/themes.css?at=${Date.now()}`;
  next.onload = () => {
    // A later one is here already.
    if (!next.isConnected) return;
    for (const link of links()) {
      if (link === next) break;
      link.remove();
    }
  };
  next.onerror = () => next.remove();
  last.after(next);
}

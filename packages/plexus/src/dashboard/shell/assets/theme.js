// Themes: the page follows the system between Daylight and Graphite; a choice
// kept in this browser sets `data-theme` on `<html>`. The colours are in
// `tokens.css`, one block for each theme.

/** The `localStorage` key of the theme choice. */
export const THEME_KEY = "px.theme";

/** The themes, as stored and as shown. @type {Map<string, string>} */
export const THEMES = new Map([
  ["light", "Daylight"],
  ["dark", "Graphite"],
  ["blueprint", "Blueprint"],
  ["aubergine", "Aubergine"],
  ["fern", "Fern"],
]);

/** Fired on `window` after the choice changes. */
export const THEME_EVENT = "px-theme";

/**
 * The `data-theme` value for a choice, or null to follow the system.
 * @param {unknown} choice `system` or a theme's id
 * @returns {string | null}
 */
export function themeAttr(choice) {
  return typeof choice === "string" && THEMES.has(choice) ? choice : null;
}

/** The theme in use, also when it follows the system. @returns {string} */
export function shownTheme() {
  return (
    themeAttr(storedTheme()) ??
    (window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light")
  );
}

/** The stored choice, or `system`. */
export function storedTheme() {
  try {
    return localStorage.getItem(THEME_KEY) ?? "system";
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
 * @param {string} choice `system` or a theme's id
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

// Themes (ux/README.md section 13): the page follows the system theme; a
// per-browser choice of Light or Dark sets `data-theme` on `<html>`.

/** The `localStorage` key of the theme choice. */
export const THEME_KEY = "px.theme";

/**
 * The `data-theme` value for a choice: `light`, `dark`, or null to follow
 * the system.
 * @param {unknown} choice `system`, `light` or `dark`
 * @returns {"light" | "dark" | null}
 */
export function themeAttr(choice) {
  return choice === "light" || choice === "dark" ? choice : null;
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
 * Stores and applies a choice (Settings > Appearance).
 * @param {"system" | "light" | "dark"} choice
 */
export function setTheme(choice) {
  try {
    if (choice === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, choice);
  } catch {
    // The page works without localStorage.
  }
  applyTheme();
}

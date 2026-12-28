// The user's own themes (`custom/themes.yaml`) and the page's colours. A
// mistake in the file never stops the dashboard: the entry it is in is left
// out or inherits, and the problem is listed in Settings > Appearance.

import fs from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import { type Env, loadSettings } from "../config/index.js";
import { BUILT_IN, COLOURS, type Colour, type Theme } from "./built-in.ts";

export { BUILT_IN, COLOURS, type Colour, type Theme };

/** In the config folder. */
export const THEMES_FILE = "custom/themes.yaml";

/** `themes` of the settings: the theme used as light, and as dark. */
export type Chosen = { light?: string; dark?: string };

export type ThemeSet = {
  themes: Theme[];
  light: Theme;
  dark: Theme;
  problems: string[];
};

const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const READABLE = 4.5;
const DARK_TEXT = "#101418";
const LIGHT_TEXT = "#ffffff";

/** Text colours, and what each is drawn on. */
const PLAIN_TEXT: Colour[] = [
  "text",
  "muted",
  "accent",
  "ok",
  "warning",
  "danger",
  "info",
];
const BACKGROUNDS: Colour[] = ["background", "surface", "panel", "card"];
/** A filled colour and the text on it, which follows it unless it is set. */
const FILLED: [Colour, Colour][] = [
  ["accent", "accent-text"],
  ["attention", "attention-text"],
  ["error", "error-text"],
];

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The WCAG contrast of two `#rrggbb` colours. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Every text that is hard to read, once, where it is worst. */
export function hardToRead(theme: Theme): string[] {
  const c = theme.colours;
  const worst = (text: Colour, on: Colour[]) => {
    const [at] = on
      .map((b) => ({ b, ratio: contrast(c[text], c[b]) }))
      .sort((x, y) => x.ratio - y.ratio);
    return at.ratio >= READABLE
      ? []
      : [
          `${theme.name}: "${text}" is hard to read on "${at.b}" (contrast ${(Math.floor(at.ratio * 10) / 10).toFixed(1)}; ${READABLE} or more is readable).`,
        ];
  };
  return [
    ...PLAIN_TEXT.flatMap((t) => worst(t, BACKGROUNDS)),
    ...FILLED.flatMap(([fill, text]) => worst(text, [fill])),
  ];
}

const isMap = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const list = (words: string[]) => words.join(", ");

function readTheme(id: string, entry: unknown, problems: string[]): Theme {
  const say = (text: string) => problems.push(`${id}: ${text}`);
  const value = isMap(entry) ? entry : {};
  if (!isMap(entry)) say("a theme needs a parent and colours.");
  const parent = BUILT_IN.find((t) => t.id === value.parent);
  if (!parent) {
    say(
      `the parent must be one of ${list(BUILT_IN.map((t) => t.id))}. Light is used.`,
    );
  }
  const from = parent ?? BUILT_IN[0];
  for (const key of Object.keys(value)) {
    if (!["name", "parent", "colours", "colors"].includes(key)) {
      say(`"${key}" is not known here. Use name, parent and colours.`);
    }
  }
  const given = value.colours ?? value.colors ?? {};
  if (!isMap(given)) say('"colours" must list colours, one on each line.');
  const own: Partial<Record<Colour, string>> = {};
  for (const [key, raw] of Object.entries(isMap(given) ? given : {})) {
    if (!Object.hasOwn(COLOURS, key)) {
      say(
        `there is no colour "${key}". The colours are ${list(Object.keys(COLOURS))}.`,
      );
    } else if (typeof raw !== "string" || !HEX.test(raw)) {
      // YAML reads an unquoted # as the start of a comment.
      say(`write "${key}" in quotes, such as "#1f4fd8".`);
    } else {
      own[key as Colour] = (
        raw.length === 4 ? raw.replace(/[0-9a-f]/gi, "$&$&") : raw
      ).toLowerCase();
    }
  }
  const colours = { ...from.colours, ...own };
  if (own.accent && !own.focus) colours.focus = own.accent;
  for (const [fill, text] of FILLED) {
    if (!own[fill] || own[text]) continue;
    if (contrast(colours[text], colours[fill]) >= READABLE) continue;
    colours[text] = [LIGHT_TEXT, DARK_TEXT].sort(
      (a, b) => contrast(b, colours[fill]) - contrast(a, colours[fill]),
    )[0];
  }
  const name =
    typeof value.name === "string" && value.name.trim() !== ""
      ? value.name.trim().slice(0, 40)
      : id;
  return { id, name, dark: from.dark, builtIn: false, colours };
}

/** The themes a `themes.yaml` adds, and what is wrong with it. */
export function readThemes(text: string): {
  themes: Theme[];
  problems: string[];
} {
  const problems: string[] = [];
  const doc = YAML.parseDocument(text, { version: "1.2", prettyErrors: true });
  for (const e of doc.errors) problems.push(e.message.split("\n")[0]);
  let value: unknown = null;
  try {
    value = doc.toJS();
  } catch (err) {
    problems.push((err as Error).message);
  }
  if (value !== null && !isMap(value)) {
    problems.push("Start each theme with its id and a colon, such as ocean:");
  }
  const themes: Theme[] = [];
  for (const [id, entry] of Object.entries(isMap(value) ? value : {})) {
    if (!ID.test(id)) {
      problems.push(
        `${id}: use small letters, digits and hyphens for a theme's id.`,
      );
    } else if (BUILT_IN.some((t) => t.id === id)) {
      problems.push(`${id}: a built-in theme has this id. Use another.`);
    } else {
      const theme = readTheme(id, entry, problems);
      themes.push(theme);
      problems.push(...hardToRead(theme));
    }
  }
  return { themes, problems };
}

/**
 * The themes as the config folder has them now. The settings are read from
 * their file: an open page asks as soon as it hears of a change, which can be
 * before the running server has taken it in.
 */
export async function currentThemes(
  configDir: string,
  env: Env = {},
): Promise<ThemeSet> {
  const chosen = await loadSettings({ configDir, env })
    .then(({ settings }) => settings.themes)
    // `doctor` reports a broken settings file; the page keeps its colours.
    .catch(() => undefined);
  return loadThemes(configDir, chosen);
}

/** The built-in themes and the user's, and which two are in use. */
export async function loadThemes(
  configDir: string,
  chosen: Chosen = {},
): Promise<ThemeSet> {
  const text = await fs
    .readFile(path.join(configDir, ...THEMES_FILE.split("/")), "utf8")
    .catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") return "";
      throw err;
    });
  const own = readThemes(text);
  const themes = [...BUILT_IN, ...own.themes];
  const problems = [...own.problems];
  const pick = (dark: boolean) => {
    const standard = BUILT_IN[dark ? 1 : 0];
    const id = (dark ? chosen.dark : chosen.light) ?? standard.id;
    const found = themes.find((t) => t.id === id && t.dark === dark);
    if (!found) {
      problems.push(
        `There is no ${dark ? "dark" : "light"} theme "${id}", so ${standard.name} is used.`,
      );
    }
    return found ?? standard;
  };
  return { themes, light: pick(false), dark: pick(true), problems };
}

/**
 * The stylesheet: the chosen two under `data-theme` light and dark, the
 * system's choice without one, and each theme on `data-swatch`.
 */
export function themeCss({ themes, light, dark }: ThemeSet): string {
  const block = (selector: string, t: Theme) =>
    `${selector} {\n  color-scheme: ${t.dark ? "dark" : "light"};\n${(
      Object.keys(COLOURS) as Colour[]
    )
      .map((c) => `  ${COLOURS[c]}: ${t.colours[c]};\n`)
      .join("")}}\n`;
  return [
    block(":root", light),
    `@media (prefers-color-scheme: dark) {\n${block(":root:not([data-theme])", dark)}}\n`,
    block(':root[data-theme="dark"]', dark),
    ...themes.map((t) => block(`[data-swatch="${t.id}"]`, t)),
  ].join("");
}

/** The command of this module. */
export const THEME_COMMANDS = ["theme.list"] as const;

export function createThemeCommands(load: () => Promise<ThemeSet>) {
  return {
    async "theme.list"() {
      const { themes, light, dark, problems } = await load();
      return {
        light: light.id,
        dark: dark.id,
        themes: themes.map((t) => ({
          id: t.id,
          name: t.name,
          dark: t.dark,
          built_in: t.builtIn,
        })),
        problems,
      };
    },
  };
}

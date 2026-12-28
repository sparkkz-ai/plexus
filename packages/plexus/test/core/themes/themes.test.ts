import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  BUILT_IN,
  COLOURS,
  contrast,
  hardToRead,
  loadThemes,
  readThemes,
  themeCss,
} from "../../../src/core/themes/index.ts";

const OCEAN = `ocean:
  name: Ocean
  parent: dark
  colours:
    background: "#06202b"
    accent: "#4fd1c5"
`;
const [light, dark] = BUILT_IN;

test("plan:DB-1b-1 every built-in theme sets every colour, and its text has 4.5:1 contrast", () => {
  assert.deepEqual(
    BUILT_IN.map((t) => [t.name, t.dark]),
    [
      ["Light", false],
      ["Dark", true],
      ["Blueprint", true],
      ["Aubergine", true],
      ["Fern", false],
    ],
  );
  for (const t of BUILT_IN) {
    assert.deepEqual(Object.keys(t.colours), Object.keys(COLOURS), t.id);
    assert.deepEqual(hardToRead(t), []);
  }
  assert.equal(Object.keys(COLOURS).length, 19);
});

test("iter:THEMES-1 a theme inherits what it does not set, and what follows a colour follows it", () => {
  const { themes, problems } = readThemes(OCEAN);
  assert.deepEqual(problems, []);
  assert.deepEqual(themes, [
    {
      id: "ocean",
      name: "Ocean",
      dark: true,
      builtIn: false,
      colours: {
        ...dark.colours,
        background: "#06202b",
        accent: "#4fd1c5",
        focus: "#4fd1c5",
      },
    },
  ]);
  // Dark text on the parent's accent would be unreadable on a dark one.
  const [deep] = readThemes(
    'deep: { parent: dark, colours: { accent: "#123" } }',
  ).themes;
  assert.equal(deep.colours.accent, "#112233");
  assert.equal(deep.colours["accent-text"], "#ffffff");
  // A text colour the user sets stays theirs, and is reported.
  const own = readThemes(
    'own: { parent: light, colours: { accent: "#1f4fd8", accent-text: "#1f4fd9" } }',
  );
  assert.equal(own.themes[0].colours["accent-text"], "#1f4fd9");
  assert.deepEqual(own.problems, [
    'own: "accent-text" is hard to read on "accent" (contrast 1.0; 4.5 or more is readable).',
  ]);
});

test("iter:THEMES-2 a mistake is reported and the rest of the file still works", () => {
  const { themes, problems } = readThemes(`dark:
  parent: dark
Bad Id:
  parent: dark
lost:
  parent: ocean
  colours:
    accent: #1f4fd8
    backgrond: "#ffffff"
    card: red
  size: 3
${OCEAN}`);
  assert.deepEqual(
    themes.map((t) => t.id),
    ["lost", "ocean"],
  );
  assert.deepEqual(themes[0].colours, light.colours);
  assert.deepEqual(problems, [
    "dark: a built-in theme has this id. Use another.",
    "Bad Id: use small letters, digits and hyphens for a theme's id.",
    "lost: the parent must be one of light, dark, blueprint, aubergine, fern. Light is used.",
    'lost: "size" is not known here. Use name, parent and colours.',
    'lost: write "accent" in quotes, such as "#1f4fd8".',
    `lost: there is no colour "backgrond". The colours are ${Object.keys(COLOURS).join(", ")}.`,
    'lost: write "card" in quotes, such as "#1f4fd8".',
  ]);
  for (const text of ["- a\n", "just words", "a: [1,", "a: *b\n", ""]) {
    const read = readThemes(text);
    assert.equal(read.problems.length > 0, text !== "", text);
  }
});

test("iter:THEMES-3 the stylesheet holds only checked colours, with the chosen themes as light and dark", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "px-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  assert.equal((await loadThemes(dir)).dark.id, "dark");
  await fs.mkdir(path.join(dir, "custom"));
  await fs.writeFile(
    path.join(dir, "custom", "themes.yaml"),
    `${OCEAN}evil:
  name: "</style><script>"
  parent: light
  colours:
    accent: "red;} body{display:none"
`,
  );
  const set = await loadThemes(dir, { light: "fern", dark: "ocean" });
  const css = themeCss(set);
  assert.doesNotMatch(css, /script|display/);
  const fern = BUILT_IN[4].colours.background;
  assert.ok(
    css.startsWith(`:root {\n  color-scheme: light;\n  --px-bg: ${fern};`),
  );
  assert.equal(css.split("--px-bg: #06202b;").length - 1, 3);
  for (const theme of set.themes) {
    assert.ok(css.includes(`[data-swatch="${theme.id}"] {`));
  }
  // One that is not there, or is of the other kind.
  const lost = await loadThemes(dir, { light: "ocean", dark: "gone" });
  assert.deepEqual([lost.light.id, lost.dark.id], ["light", "dark"]);
  assert.deepEqual(lost.problems.slice(-2), [
    'There is no light theme "ocean", so Light is used.',
    'There is no dark theme "gone", so Dark is used.',
  ]);
});

test("iter:THEMES-4 contrast is WCAG's", () => {
  assert.equal(contrast("#000000", "#ffffff"), 21);
  assert.equal(contrast("#ffffff", "#ffffff"), 1);
});

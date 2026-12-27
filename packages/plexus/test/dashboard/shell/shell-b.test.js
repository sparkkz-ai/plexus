// Unit tests for the page shell's pure modules, second part (plan DB-1b):
// tokens and themes, shortcuts, moves and the in-flight guard.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  globalAction,
  tileAction,
} from "../../../src/dashboard/shell/assets/keys.js";
import {
  menuMoves,
  planMove,
  stepTarget,
} from "../../../src/dashboard/shell/assets/moves.js";
import {
  THEME_KEY,
  THEMES,
  themeAttr,
} from "../../../src/dashboard/shell/assets/theme.js";
import { inFlight } from "../../../src/dashboard/shell/assets/write.js";

const ASSETS = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "src",
  "dashboard",
  "shell",
  "assets",
);

/**
 * The custom properties of the first block that starts with `selector {`.
 * @param {string} css
 * @param {string} selector
 */
function block(css, selector) {
  const at = css.indexOf(`${selector} {`);
  assert.ok(at >= 0, `tokens.css has a ${selector} block`);
  const body = css.slice(at, css.indexOf("}", at));
  /** @type {Record<string, string>} */
  const out = {};
  for (const m of body.matchAll(/(--px-[a-z-]+)\s*:\s*(#[0-9a-f]{6})/g)) {
    out[m[1]] = m[2];
  }
  return out;
}

/** @param {string} hex */
function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** @param {string} a @param {string} b */
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const TEXT = ["ink", "muted", "accent", "ok", "warn", "danger", "info"];
const BACKGROUNDS = ["bg", "surface", "panel", "card"];
/** Text drawn on a colour of its own. */
const PAIRS = [
  ["on-accent", "accent"],
  ["attn-ink", "attn-bg"],
  ["attn-error-ink", "attn-error-bg"],
];

test("plan:DB-1b-1 every theme sets every colour, and its text has 4.5:1 contrast", () => {
  const css = fs.readFileSync(path.join(ASSETS, "tokens.css"), "utf8");
  const light = block(css, ":root");
  const names = Object.keys(light).sort();
  assert.equal(names.length, 19);
  assert.match(css, /@media \(prefers-color-scheme: dark\)/);
  assert.deepEqual(
    block(css, ":root:not([data-theme])"),
    block(css, ':root[data-theme="dark"]'),
    "the system's dark theme is Graphite",
  );
  for (const id of THEMES.keys()) {
    const theme =
      id === "light" ? light : block(css, `:root[data-theme="${id}"]`);
    assert.deepEqual(Object.keys(theme).sort(), names, id);
    assert.ok(css.includes(`[data-swatch="${id}"]`), `${id} has a swatch`);
    const pairs = [
      ...TEXT.flatMap((t) => BACKGROUNDS.map((b) => [t, b])),
      ...PAIRS,
    ];
    for (const [t, b] of pairs) {
      const ratio = contrast(theme[`--px-${t}`], theme[`--px-${b}`]);
      assert.ok(ratio >= 4.5, `${id}: ${t} on ${b}: ${ratio.toFixed(2)}`);
    }
  }
});

test("plan:DB-1b-2 the theme preference maps to data-theme: System sets none", () => {
  assert.equal(THEME_KEY, "px.theme");
  assert.equal(themeAttr("light"), "light");
  assert.equal(themeAttr("dark"), "dark");
  assert.equal(themeAttr("fern"), "fern");
  assert.equal(themeAttr("system"), null);
  assert.equal(themeAttr(null), null);
  assert.equal(themeAttr("purple"), null);
});

/** @param {string} k @param {Partial<import("../../../src/dashboard/shell/assets/keys.js").Key>} [more] */
const key = (k, more = {}) => ({
  key: k,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  inText: false,
  ...more,
});

test("plan:DB-1b-3 global shortcuts: g sequences, / c n ?, and nothing in a text field", () => {
  let step = globalAction(null, key("g"));
  assert.equal(step.action, null);
  assert.equal(step.pending, "g");
  for (const [k, action] of [
    ["b", "go:board"],
    ["i", "go:inbox"],
    ["o", "go:outbox"],
    ["s", "go:sessions"],
  ]) {
    step = globalAction("g", key(k));
    assert.deepEqual(step, { action, pending: null });
  }
  assert.deepEqual(globalAction("g", key("x")), {
    action: null,
    pending: null,
  });
  assert.equal(globalAction(null, key("/")).action, "filter");
  assert.equal(globalAction(null, key("c")).action, "chat");
  assert.equal(globalAction(null, key("n")).action, "needs-you");
  assert.equal(globalAction(null, key("?")).action, "help");
  assert.equal(globalAction(null, key("b")).action, null);
  assert.deepEqual(globalAction(null, key("g", { inText: true })), {
    action: null,
    pending: null,
  });
  assert.equal(globalAction(null, key("n", { ctrlKey: true })).action, null);
  assert.equal(
    globalAction(null, key("a")).action,
    null,
    "no single-key approve",
  );
});

test("plan:DB-1b-4 tile keys: arrows move focus, Alt+arrows move the card, Enter m e", () => {
  assert.equal(tileAction(key("ArrowUp")), "focus:up");
  assert.equal(tileAction(key("ArrowDown")), "focus:down");
  assert.equal(tileAction(key("ArrowLeft")), "focus:left");
  assert.equal(tileAction(key("ArrowRight")), "focus:right");
  assert.equal(tileAction(key("ArrowUp", { altKey: true })), "move:up");
  assert.equal(tileAction(key("ArrowDown", { altKey: true })), "move:down");
  assert.equal(tileAction(key("ArrowLeft", { altKey: true })), "move:prev");
  assert.equal(tileAction(key("ArrowRight", { altKey: true })), "move:next");
  assert.equal(tileAction(key("Enter")), "open");
  assert.equal(tileAction(key("m")), "menu");
  assert.equal(tileAction(key("e")), "file");
  assert.equal(tileAction(key("x")), null);
});

/** @param {string} id @param {string} status */
const card = (id, status) => ({ id: `job:${id}`, title: id, status });
const columns = () => [
  { id: "todo", title: "To do", kind: "status", cards: [card("a", "todo")] },
  {
    id: "active",
    title: "Active",
    kind: "status",
    cards: [card("b", "active"), card("c", "active"), card("d", "active")],
  },
  { id: "waiting", title: "Waiting", kind: "status", cards: [] },
  { id: "parked", title: "Parked", kind: "status", cards: [] },
  { id: "done", title: "Done", kind: "status", cards: [] },
];

test("plan:DB-1b-5 planMove sends one neighbour at most, the status for another column, and the new place", () => {
  const cols = columns();
  const down = planMove(cols, "job:b", { column: "active", index: 1 });
  assert.ok(down);
  assert.deepEqual(down.args, { id: "b", before: "d" });
  assert.deepEqual(
    down.columns[1].cards.map((c) => c.id),
    ["job:c", "job:b", "job:d"],
  );
  assert.equal(down.column, "Active");
  assert.equal(down.position, 2);
  assert.equal(down.total, 3);
  assert.equal(cols[1].cards[0].id, "job:b", "the input is not changed");

  const bottom = planMove(cols, "job:b", { column: "active", index: 2 });
  assert.deepEqual(bottom?.args, { id: "b", after: "d" });

  const across = planMove(cols, "job:a", { column: "active", index: 0 });
  assert.deepEqual(across?.args, { id: "a", status: "active", before: "b" });
  assert.equal(across?.position, 1);
  assert.equal(across?.total, 4);
  assert.equal(across?.columns[0].cards.length, 0);
  assert.equal(across?.columns[1].cards[0].status, "active");

  const empty = planMove(cols, "job:a", { column: "parked", index: 0 });
  assert.deepEqual(empty?.args, { id: "a", status: "parked" });

  assert.equal(planMove(cols, "job:a", { column: "waiting", index: 0 }), null);
  assert.equal(planMove(cols, "job:a", { column: "done", index: 0 }), null);
  assert.equal(
    planMove(cols, "job:a", { column: "todo", index: 0 }),
    null,
    "no change",
  );
});

test("plan:DB-1b-6 steps and the Move menu offer the allowed moves only", () => {
  const cols = columns();
  assert.deepEqual(stepTarget(cols, "job:c", "up"), {
    column: "active",
    index: 0,
  });
  assert.deepEqual(stepTarget(cols, "job:c", "down"), {
    column: "active",
    index: 2,
  });
  assert.deepEqual(stepTarget(cols, "job:c", "top"), {
    column: "active",
    index: 0,
  });
  assert.deepEqual(stepTarget(cols, "job:c", "bottom"), {
    column: "active",
    index: 2,
  });
  assert.equal(stepTarget(cols, "job:b", "up"), null);
  assert.equal(stepTarget(cols, "job:d", "down"), null);
  assert.deepEqual(stepTarget(cols, "job:a", "next"), {
    column: "active",
    index: 3,
  });
  assert.equal(stepTarget(cols, "job:a", "prev"), null);
  assert.deepEqual(
    stepTarget(cols, "job:b", "next"),
    { column: "parked", index: 0 },
    "Waiting is skipped: it needs the full board's prompt",
  );

  assert.deepEqual(
    menuMoves(cols, "job:c").map((m) => m.label),
    [
      "Move to To do",
      "Move to Parked",
      "Move to top",
      "Move up",
      "Move down",
      "Move to bottom",
    ],
  );
  assert.deepEqual(
    menuMoves(cols, "job:a").map((m) => m.label),
    ["Move to Active", "Move to Parked"],
  );
});

test("plan:DB-1b-7 inFlight ignores calls while the first is pending", async () => {
  let calls = 0;
  /** @type {() => void} */
  let finish = () => {};
  const guarded = inFlight(async () => {
    calls++;
    await new Promise((resolve) => {
      finish = () => resolve(undefined);
    });
    return "done";
  });
  const first = guarded();
  assert.equal(guarded.busy(), true);
  assert.equal(await guarded(), undefined);
  assert.equal(calls, 1);
  finish();
  assert.equal(await first, "done");
  assert.equal(guarded.busy(), false);
  const again = guarded();
  assert.equal(calls, 2);
  finish();
  await again;
});

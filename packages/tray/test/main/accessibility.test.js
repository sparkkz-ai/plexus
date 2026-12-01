// TR-3: accessibility of the tray menu and icon (spec/ux/tray.md section 8).
// The window rules (Tab order, light and dark) are checked in the
// renderer in ../windows/windows.ux.js.

import assert from "node:assert/strict";
import test from "node:test";
import { createMenu } from "../../src/main/menu.js";
import { statusLine } from "../../src/main/states.js";

/** @param {string} kind @param {string | null} id @param {string} text */
const item = (kind, id, text) => ({ kind, id, text, command: null });

/**
 * @param {{ state: string, needsYou?: any[], version?: string }} s
 */
function menuFor(s) {
  const needsYou = s.needsYou ?? [];
  const tray = /** @type {any} */ ({
    snapshot: () => ({
      state: s.state,
      status: statusLine(/** @type {any} */ (s.state), {
        version: s.version ?? "1.0.0",
        needsYou: needsYou.length,
      }),
      needsYou,
    }),
    call: async () => ({ status: 200, json: { ok: true, result: {} } }),
  });
  return createMenu({
    tray,
    data: "x",
    open: async () => {},
    copy: () => {},
    confirm: async () => true,
    openPath: async () => {},
    quit: () => {},
    notify: () => {},
    log: () => {},
  });
}

/** @param {any[]} items @returns {any[]} */
const flat = (items) =>
  items.flatMap((i) => [i, ...(i.submenu ? flat(i.submenu) : [])]);

const NEEDS = [
  item("approval", "a1", "github pr.create: Open the PR"),
  item("failed_send", "a2", "github pr.create failed: Open the PR"),
  item("question", "m1", "Which branch?"),
  item("backup", null, "No backup has been made."),
];

test("plan:TR-3-11 every menu item, in every state, has an accessible label in words, and a needs-you entry's label does not rely on its symbol", () => {
  for (const state of [
    "Starting",
    "Running",
    "Needs you",
    "Stopped",
    "Crashed",
    "Not signed in",
    "Upgrade needed",
  ]) {
    const menu = menuFor({
      state,
      needsYou: state === "Needs you" ? NEEDS : [],
    });
    for (const i of flat(menu.template())) {
      if (i.type === "separator") continue;
      assert.equal(typeof i.accessibleLabel, "string", `${state} ${i.id}`);
      assert.ok(i.accessibleLabel.length > 0, `${state} ${i.id}`);
      assert.doesNotMatch(i.accessibleLabel, /[✕⚑⚠]/u, `${state} ${i.id}`);
    }
  }
  const items = flat(
    menuFor({ state: "Needs you", needsYou: NEEDS }).template(),
  );
  const label = (/** @type {string} */ id) =>
    items.find((i) => i.id === id)?.accessibleLabel;
  assert.equal(label("needs:0"), "Needs you: github pr.create: Open the PR");
  assert.equal(label("needs:1"), "Error: github pr.create failed: Open the PR");
  assert.equal(label("needs:3"), "Warning: No backup has been made.");
  assert.equal(label("dashboard"), "Open dashboard");
});

test("plan:TR-3-12 the icon's accessible label is the status line text", () => {
  for (const [state, needsYou] of [
    ["Running", []],
    ["Needs you", NEEDS],
    ["Stopped", []],
    ["Crashed", []],
  ]) {
    const menu = menuFor({
      state: /** @type {string} */ (state),
      needsYou: /** @type {any[]} */ (needsYou),
    });
    const status = flat(menu.template()).find((i) => i.id === "status");
    assert.equal(menu.iconLabel(), status.label);
    assert.ok(menu.iconLabel().length > 0);
  }
  assert.equal(
    menuFor({ state: "Needs you", needsYou: NEEDS }).iconLabel(),
    "Plexus is running · 4 need you",
  );
});

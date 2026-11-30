// Unit tests for the pure rules of Settings > Plugins and packages, Board and
// Appearance (ux/settings.md section 1, plan DB-7b): the YAML editor's
// reading and writing, the `board-config.schema.json` check, and the plugin
// row texts.

import assert from "node:assert/strict";
import test from "node:test";
import {
  columnErrors,
  dumpYaml,
  parseYaml,
} from "../../../src/dashboard/shell/assets/board-columns.js";
import {
  logPath,
  pluginNote,
  timing,
} from "../../../src/dashboard/shell/assets/package-plan.js";

const EXAMPLE = [
  {
    id: "reviews",
    title: "Reviews",
    match: { type: ["review"], status: ["todo", "active"] },
  },
  {
    id: "build",
    title: "Build work",
    match: { status: ["active"], labels_all: ["project:build"] },
  },
];

test("plan:DB-7b-1 the YAML editor reads block and flow lists and writes text it reads back", () => {
  const text = [
    "# Work columns",
    "- id: reviews",
    "  title: Reviews",
    "  match:",
    "    type: [review]",
    "    status:",
    "      - todo",
    "      - active",
    "",
    "- id: build",
    '  title: "Build work"',
    "  match: {status: [active], labels_all: ['project:build']}",
  ].join("\n");
  assert.deepEqual(parseYaml(text), EXAMPLE);
  assert.deepEqual(parseYaml(dumpYaml(EXAMPLE)), EXAMPLE);
  assert.deepEqual(parseYaml(""), null);
  assert.deepEqual(parseYaml("[]"), []);
  assert.deepEqual(parseYaml(dumpYaml([])), []);
  assert.deepEqual(parseYaml("- 3\n- true\n- null\n- '2'"), [
    3,
    true,
    null,
    "2",
  ]);
  assert.throws(() => parseYaml("- id: a\n   title: b\n  - x"), /line/);
});

test("plan:DB-7b-2 board.columns are checked against board-config.schema.json", () => {
  assert.deepEqual(columnErrors(EXAMPLE), []);
  assert.deepEqual(columnErrors([]), []);
  assert.ok(columnErrors(null).length > 0);
  assert.ok(columnErrors({ columns: EXAMPLE }).length > 0);
  /** @param {any} column */
  const bad = (column) => columnErrors([column]);
  assert.ok(bad({ id: "done", title: "Done", match: { status: ["done"] } })[0]);
  assert.ok(bad({ id: "Bad Id", title: "X", match: { status: ["done"] } })[0]);
  assert.ok(bad({ id: "x", title: "", match: { status: ["done"] } })[0]);
  assert.ok(bad({ id: "x", title: "x".repeat(41), match: { type: ["a"] } })[0]);
  assert.ok(bad({ id: "x", title: "X" })[0]);
  assert.ok(bad({ id: "x", title: "X", match: {} })[0]);
  assert.ok(bad({ id: "x", title: "X", match: { status: ["later"] } })[0]);
  assert.ok(bad({ id: "x", title: "X", match: { status: [] } })[0]);
  assert.ok(
    bad({ id: "x", title: "X", match: { status: ["todo", "todo"] } })[0],
  );
  assert.ok(bad({ id: "x", title: "X", match: { colour: ["red"] } })[0]);
  assert.ok(bad({ id: "x", title: "X", match: { type: "review" } })[0]);
  assert.ok(bad({ id: "x", title: "X", match: { labels_any: ["A B"] } })[0]);
  assert.ok(bad({ id: "x", title: "X", match: { type: ["a"] }, extra: 1 })[0]);
  const many = Array.from({ length: 21 }, (_, i) => ({
    id: `c${i}`,
    title: `C${i}`,
    match: { type: ["a"] },
  }));
  assert.ok(columnErrors(many).length > 0);
  assert.deepEqual(columnErrors(many.slice(0, 20)), []);
});

test("plan:DB-7b-3 a plugin row names its crashes, its log path and a schedule's timing", () => {
  /** @type {any} */
  const plugin = {
    id: "integration-github",
    interface: "integration",
    package: "integration-github",
    version: "1.0.0",
    protocol: 1,
    state: "disabled",
    crashes_10m: 3,
    last_error: "spawn failed",
  };
  assert.equal(pluginNote(plugin), "3 crashes in 10 min");
  assert.equal(pluginNote({ ...plugin, crashes_10m: 1 }), "1 crash in 10 min");
  assert.equal(
    pluginNote({ ...plugin, crashes_10m: 0, protocol: 1 }),
    "protocol 1",
  );
  assert.equal(
    logPath("integration-github"),
    ".plexus/logs/plugins/integration-github.log",
  );
  assert.equal(timing({ interval: "1h", cron: null }), "every 1h");
  assert.equal(timing({ interval: null, cron: "0 9 * * 1" }), "cron 0 9 * * 1");
});

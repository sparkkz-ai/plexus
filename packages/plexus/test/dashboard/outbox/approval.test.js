// Unit tests for the approval view's pure helpers (plan DB-5;
// ux/inbox-outbox.md section 3).

import assert from "node:assert/strict";
import test from "node:test";
import {
  canonicalize,
  sha256Hex as nodeSha,
} from "../../../src/core/jcs/index.js";
import {
  buttonsFor,
  currentMode,
  deepEqual,
  exactText,
  LONG_CONTENT,
  modeText,
  sha256Hex,
  shortHash,
  stricter,
  targetRows,
  verifyAction,
} from "../../../src/dashboard/shell/assets/approval-data.js";

/** @param {Record<string, any>} over */
function action(over = {}) {
  const base = {
    integration: "github",
    action: "comment",
    target: { repo: "example-org/app", number: 412 },
    content: "Rebased on main; CI is green.",
    ...over,
  };
  const canonical = canonicalize({
    integration: base.integration,
    action: base.action,
    target: base.target,
    content: base.content,
  });
  return {
    content_sha256: nodeSha(Buffer.from(String(canonical), "utf8")),
    canonical,
    ...base,
    ...over,
  };
}

test("plan:DB-5-1 the hash is shown as its first 6 and last 4 characters", () => {
  const hex = `9f2c41${"0".repeat(54)}a07e`;
  assert.equal(shortHash(hex), "9f2c41…a07e");
});

test("plan:DB-5-2 sha256Hex hashes UTF-8 text as the server does", async () => {
  const text = '{"content":"Größe ✓","integration":"x"}';
  assert.equal(await sha256Hex(text), nodeSha(Buffer.from(text, "utf8")));
  // The README.md section 3 test vector.
  assert.equal(
    await sha256Hex(
      '{"action":"comment","content":"Rebased on main; CI is green.","integration":"github","target":{"number":412,"repo":"example-org/app"}}',
    ),
    "295b0256cf4e6515a0cee27752aa63c1258610a0bae3250f3f972fcb3bae3944",
  );
});

test("plan:DB-5-3 verifyAction passes only when the hash and the parsed canonical match what is shown", async () => {
  const good = action();
  assert.deepEqual(await verifyAction(good), {
    ok: true,
    hash: good.content_sha256,
  });
  const wrongHash = { ...good, content_sha256: "0".repeat(64) };
  assert.equal((await verifyAction(wrongHash)).ok, false);
  const otherContent = { ...good, content: "Something else" };
  assert.equal((await verifyAction(otherContent)).ok, false);
  const otherTarget = {
    ...good,
    target: { repo: "example-org/app", number: 413 },
  };
  assert.equal((await verifyAction(otherTarget)).ok, false);
  const notJson = {
    ...good,
    canonical: "{",
    content_sha256: await sha256Hex("{"),
  };
  assert.equal((await verifyAction(notJson)).ok, false);
  const json = action({ content: { b: [1, { y: 2, x: null }], a: true } });
  assert.equal((await verifyAction(json)).ok, true);
});

test("plan:DB-5-4 deepEqual compares JSON values structurally", () => {
  assert.equal(deepEqual({ a: [1, { b: "c" }] }, { a: [1, { b: "c" }] }), true);
  assert.equal(deepEqual({ a: 1, b: 2 }, { b: 2, a: 1 }), true);
  assert.equal(deepEqual({ a: 1 }, { a: 1, b: undefined }), false);
  assert.equal(deepEqual([1, 2], [2, 1]), false);
  assert.equal(deepEqual("1", 1), false);
  assert.equal(deepEqual(null, {}), false);
});

test("plan:DB-5-5 exact text keeps a string and shows JSON indented with sorted keys", () => {
  assert.equal(exactText("a\n  b\t\n"), "a\n  b\t\n");
  assert.equal(
    exactText({ b: 1, a: { d: [3], c: null } }),
    '{\n  "a": {\n    "c": null,\n    "d": [\n      3\n    ]\n  },\n  "b": 1\n}',
  );
  assert.equal(LONG_CONTENT, 200000);
});

test("plan:DB-5-6 modes: the stricter mode, the mode text and the outlet's current mode", () => {
  assert.equal(stricter("auto", "ask"), "ask");
  assert.equal(stricter("review", "auto"), "review");
  assert.equal(stricter("review", "ask"), "ask");
  assert.equal(modeText("ask"), "you approve");
  assert.equal(
    modeText("review", "code-reviewer"),
    "the reviewer code-reviewer approves; you may decide first",
  );
  assert.equal(modeText("auto"), "sent without approval");
  const outlet = {
    outlet: "github",
    mode: "ask",
    actions: { comment: "auto" },
    reviewer: null,
    chat_approval: false,
  };
  assert.equal(currentMode(outlet, "comment"), "auto");
  assert.equal(currentMode(outlet, "pr.create"), "ask");
  assert.equal(currentMode(null, "pr.create"), null);
});

test("plan:DB-5-7 the buttons of each state follow section 3.5", () => {
  assert.deepEqual(buttonsFor("draft"), ["submit", "edit", "discard"]);
  assert.deepEqual(buttonsFor("submitted"), [
    "approve",
    "reject",
    "edit",
    "discard",
  ]);
  assert.deepEqual(buttonsFor("sending"), []);
  assert.deepEqual(buttonsFor("sent"), ["open"]);
  assert.deepEqual(buttonsFor("failed"), ["retry", "discard"]);
  assert.deepEqual(buttonsFor("rejected"), ["edit", "discard"]);
  assert.deepEqual(buttonsFor("discarded"), []);
});

test("plan:DB-5-8 target rows follow the target_schema order, then any other field", () => {
  const schema = {
    properties: { repo: {}, head: {}, base: {} },
    required: ["repo", "head", "base"],
  };
  assert.deepEqual(
    targetRows({ base: "main", extra: 1, repo: "r", head: "h" }, schema),
    [
      ["repo", "r"],
      ["head", "h"],
      ["base", "main"],
      ["extra", "1"],
    ],
  );
  assert.deepEqual(targetRows({ b: { x: 1 }, a: true }, null), [
    ["b", '{"x":1}'],
    ["a", "true"],
  ]);
});

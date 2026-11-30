// Unit tests for the contribution helpers (plan DB-10; ux/contributions.md):
// kind matching for actions, `$from` pointers, `$ask` prompts and the
// arguments an action sends.

import assert from "node:assert/strict";
import test from "node:test";
import {
  actionsFor,
  askList,
  buildArgs,
  fromValue,
  kindMatches,
  missingFrom,
} from "../../../src/dashboard/shell/assets/contributions-model.js";

const model = Object.freeze({
  kind: "job:review",
  id: "job:pr-418",
  title: "Review PR 418",
  refs: [{ system: "github", kind: "pr", id: "example-org/app#418" }],
  ext: { "integration-github": { "a/b": "slash", "t~x": "tilde" } },
});

test("plan:DB-10-1 an action kind matches a bare type, its job: form and any more specific card kind", () => {
  assert.equal(kindMatches("job:review", "review"), true);
  assert.equal(kindMatches("job:review", "job:review"), true);
  assert.equal(kindMatches("job:reviewer", "review"), false);
  assert.equal(kindMatches("inbox:github/pr", "inbox:github"), true);
  assert.equal(kindMatches("inbox:github", "inbox:github/pr"), false);
  assert.equal(kindMatches("action:github/pr.create", "action:github"), true);
  assert.equal(kindMatches("job:review", "inbox:review"), false);
});

test("plan:DB-10-2 actionsFor offers every matching enabled action in list order, not only the most specific", () => {
  const list = [
    { type: "cardRenderer", kind: "review", module: "ui/r.js" },
    { type: "action", kind: "review", label: "A", command: "run.create" },
    { type: "action", kind: "job:review", label: "B", command: "job.move" },
    { type: "action", kind: "task", label: "C", command: "job.move" },
    {
      type: "action",
      kind: "review",
      label: "D",
      command: "secret.set",
      disabled: true,
    },
  ];
  assert.deepEqual(
    actionsFor("job:review", list).map((a) => a.label),
    ["A", "B"],
  );
  assert.deepEqual(actionsFor("job:review", undefined), []);
});

test("plan:DB-10-3 $from reads a JSON Pointer; /id drops the card id's kind prefix", () => {
  assert.equal(fromValue(model, "/id"), "pr-418");
  assert.equal(fromValue({ id: "inbox:01ABC" }, "/id"), "01ABC");
  assert.equal(fromValue({ id: "action:01ABC" }, "/id"), "01ABC");
  assert.equal(fromValue({ id: "reminder:01ABC" }, "/id"), "01ABC");
  assert.equal(fromValue(model, "/title"), "Review PR 418");
  assert.equal(fromValue(model, "/refs/0/id"), "example-org/app#418");
  assert.equal(fromValue(model, "/ext/integration-github/a~1b"), "slash");
  assert.equal(fromValue(model, "/ext/integration-github/t~0x"), "tilde");
  assert.equal(fromValue(model, "/ext/integration-github/none"), undefined);
  assert.equal(fromValue(model, "/refs/5/id"), undefined);
});

test("plan:DB-10-4 missingFrom is true when any $from, nested too, resolves to nothing", () => {
  assert.equal(missingFrom({ job: { $from: "/id" }, n: 2 }, model), false);
  assert.equal(missingFrom({ job: { $from: "/nope" } }, model), true);
  assert.equal(
    missingFrom({ fields: { pr: { $from: "/ext/x/y" } } }, model),
    true,
  );
  assert.equal(missingFrom(undefined, model), false);
});

test("plan:DB-10-5 askList lists each $ask in order; buildArgs fills literals, $from and answers", () => {
  const params = {
    job: { $from: "/id" },
    brief: { $ask: "What should the reviewer look at?", multiline: true },
    status: "waiting",
    fields: { note: { $ask: "Note" }, n: 3, list: ["a", "b"] },
  };
  assert.deepEqual(askList(params), [
    { label: "What should the reviewer look at?", multiline: true },
    { label: "Note", multiline: false },
  ]);
  assert.deepEqual(buildArgs(params, model, ["Check the tests", "hi"]), {
    job: "pr-418",
    brief: "Check the tests",
    status: "waiting",
    fields: { note: "hi", n: 3, list: ["a", "b"] },
  });
  assert.deepEqual(buildArgs(undefined, model, []), {});
});

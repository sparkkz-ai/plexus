// What a card's pill says for each kind of reference, and without one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { rememberUrls } from "../../../src/dashboard/shell/assets/card/links.js";
import {
  cardRef,
  refName,
} from "../../../src/dashboard/shell/assets/card/refs.js";

/** @param {string} system @param {string} kind @param {string} id */
const ref = (system, kind, id, role = "primary") => ({
  system,
  kind,
  id,
  role,
});

test("iter:CARD-REF-1 a reference is named so it reads as a ticket, an issue or a pull request", () => {
  const text = (/** @type {any} */ r) => refName(r).text;
  assert.equal(text(ref("jira", "issue", "PAY-1482")), "PAY-1482");
  assert.equal(
    text(ref("github", "issue", "example-org/web-app#214")),
    "web-app#214",
  );
  assert.equal(
    text(ref("github", "pr", "example-org/web-app#231")),
    "PR web-app#231",
  );
  assert.equal(text(ref("slack", "message", "C01:17.2")), "Slack message");
  assert.equal(
    refName(ref("github", "pr", "example-org/web-app#231")).title,
    "GitHub pull request: example-org/web-app#231",
  );
});

test("iter:CARD-REF-2 a card shows its main reference and counts the rest; without one it shows its type", () => {
  const pr = ref("github", "pr", "example-org/web-app#231");
  const more = ref("jira", "issue", "PAY-1", "related");
  rememberUrls([{ ref: pr, url: "https://example.com/pull/231" }]);
  const shown = cardRef({ id: "job:a", kind: "job:task", refs: [more, pr] });
  assert.equal(shown.text, "PR web-app#231");
  assert.equal(shown.url, "https://example.com/pull/231");
  assert.deepEqual(shown.more, [more]);

  const plain = cardRef({ id: "job:b", kind: "job:task", refs: [] });
  assert.deepEqual([plain.text, plain.url, plain.ref], ["Task", null, null]);
  const project = cardRef({ id: "job:p", kind: "job:project", refs: [] });
  assert.equal(project.icon, "project");
});

test("iter:CARD-REF-3 an inbox item links to its own address, and has none when that is missing", () => {
  const item = { id: "inbox:01JQ9D0000000000000000000A", refs: [] };
  assert.equal(cardRef({ ...item, url: null }).url, null);
  assert.equal(
    cardRef({ ...item, url: "https://example.com/x" }).url,
    "https://example.com/x",
  );
});

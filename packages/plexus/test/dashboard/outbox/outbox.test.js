// Unit tests for the outbox list's pure helpers (plan DB-4;
// ux/inbox-outbox.md sections 2 and 3.4).

import assert from "node:assert/strict";
import test from "node:test";
import {
  GROUPS,
  indicator,
  needsYou,
  sortOutbox,
  targetText,
} from "../../../src/dashboard/shell/assets/outbox.js";

const NOW = new Date(2027, 2, 3, 12, 0, 0);

/** @param {Record<string, any>} over */
function action(over) {
  return {
    id: "01JQ9D00000000000000000001",
    job: null,
    integration: "github",
    action: "comment",
    target: {},
    content: "x",
    summary: "A comment",
    content_sha256: "0".repeat(64),
    canonical: '"x"',
    state: "draft",
    policy: null,
    chat_approval: false,
    preview: null,
    awaiting: null,
    approval: null,
    rejection: null,
    result: null,
    error: null,
    drafted_by: { credential: "agent" },
    review_session: null,
    created: NOW.toISOString(),
    updated: NOW.toISOString(),
    rev: 1,
    ...over,
  };
}

test("plan:DB-4-5 the outbox groups hold the states of section 2", () => {
  assert.deepEqual(GROUPS.open, [
    "draft",
    "submitted",
    "sending",
    "failed",
    "rejected",
  ]);
  assert.deepEqual(GROUPS.sent, ["sent"]);
  assert.deepEqual(GROUPS.closed, ["discarded"]);
});

test("plan:DB-4-6 needs-you rows come first, then updated descending", () => {
  const at = (/** @type {number} */ min) =>
    new Date(NOW.getTime() - min * 60000).toISOString();
  const rows = [
    action({ id: "A", state: "draft", updated: at(1) }),
    action({
      id: "B",
      state: "submitted",
      awaiting: "user",
      policy: "ask",
      updated: at(30),
    }),
    action({
      id: "C",
      state: "submitted",
      awaiting: "reviewer",
      policy: "review",
      updated: at(2),
    }),
    action({
      id: "D",
      state: "submitted",
      awaiting: "user",
      policy: "review",
      updated: at(10),
    }),
  ];
  assert.equal(needsYou(rows[0]), false);
  assert.equal(needsYou(rows[1]), true);
  assert.equal(needsYou(rows[2]), false);
  assert.deepEqual(
    sortOutbox(rows).map((a) => a.id),
    ["D", "B", "A", "C"],
  );
});

test("plan:DB-4-7 each row indicator of section 3.4", () => {
  const since = new Date(2027, 2, 3, 10, 52).toISOString();
  assert.equal(
    indicator(action({ state: "submitted", awaiting: "user", policy: "ask" })),
    "⚑ Needs you",
  );
  assert.equal(
    indicator(
      action({ state: "submitted", awaiting: "user", policy: "review" }),
    ),
    "⚑ The reviewer did not decide: you decide",
  );
  assert.equal(
    indicator(
      action({
        state: "submitted",
        awaiting: "reviewer",
        policy: "review",
        updated: since,
      }),
      "code-reviewer",
    ),
    "◔ In review by code-reviewer since 10:52",
  );
  assert.equal(
    indicator(
      action({
        state: "rejected",
        rejection: { by: "code-reviewer", at: since, note: "Too long" },
      }),
    ),
    "✕ Rejected by code-reviewer: Too long",
  );
  assert.equal(
    indicator(
      action({
        state: "rejected",
        rejection: { by: "user", at: since, note: "No" },
      }),
    ),
    "✕ Rejected by you: No",
  );
  assert.equal(indicator(action({ state: "sending" })), "◌ Sending…");
  assert.equal(
    indicator(
      action({
        state: "failed",
        error: { code: "rate_limited", reason: "Slow down" },
      }),
    ),
    "✕ rate_limited: Slow down",
  );
  assert.equal(indicator(action({ state: "draft" })), null);
  assert.equal(indicator(action({ state: "sent" })), null);
});

test("plan:AUTO-WHEN-5 an auto send names the rule that matched", () => {
  /** @param {any} approval */
  const sent = (approval) =>
    indicator(action({ state: "sent", policy: "auto", approval }));
  assert.equal(
    sent({ by: "policy", via: "auto", rule: "push-own-branch" }),
    "Sent without approval (auto: push-own-branch)",
  );
  assert.equal(
    sent({ by: "policy", via: "auto", rule: null }),
    "Sent without approval (auto)",
  );
  assert.equal(
    sent({ by: "policy", via: "auto" }),
    "Sent without approval (auto)",
  );
});

test("plan:DB-4-8 the target line is preview.target_label, else the target fields joined by spaces", () => {
  assert.equal(
    targetText(
      action({
        preview: { title: "t", target_label: "example-org/lib#77" },
        target: { repo: "x" },
      }),
    ),
    "example-org/lib#77",
  );
  assert.equal(
    targetText(
      action({
        target: { repo: "example-org/app", head: "feature/node22", number: 4 },
      }),
    ),
    "example-org/app feature/node22 4",
  );
});

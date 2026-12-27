// Unit tests for the chat panel's pure rules and its Markdown parser
// (ux/sessions-chat.md section 2, plan DB-6b).

import assert from "node:assert/strict";
import test from "node:test";
import {
  counterText,
  holderText,
  isSendKey,
  lastSeq,
  mergeMessages,
  replyArgs,
  sendArgs,
  statusText,
} from "../../../src/dashboard/shell/assets/chat/chat-data.js";
import {
  parseBlocks,
  parseInline,
} from "../../../src/dashboard/shell/assets/chat/markdown.js";
import { replaceErrorText } from "../../../src/dashboard/shell/assets/chat/replace-orchestrator.js";
import { startErrorText } from "../../../src/dashboard/shell/assets/chat/start-orchestrator.js";

const ORCH = "01JQ7Y00000000000000000000";
const WORKER = "01JQ8M4RXT2M8B5K7Q3W1Z6Y0D";

/**
 * @param {Record<string, unknown>} fields
 * @returns {any}
 */
const m = (fields) => ({
  id: "01JQA000000000000000000000",
  box: "user",
  seq: 1,
  from: "user",
  kind: "chat",
  created: "2026-01-01T10:40:00Z",
  acked: false,
  ...fields,
});

test("plan:DB-6b-1 the panel merges chat from the orchestrator box with question, answer and notice from the user box by created", () => {
  const chat = m({
    box: "role:orchestrator",
    seq: 1,
    created: "2026-01-01T10:40:00Z",
  });
  const request = m({ box: "role:orchestrator", seq: 2, kind: "request" });
  const answer = m({ seq: 3, kind: "answer", created: "2026-01-01T10:41:00Z" });
  const question = m({
    seq: 1,
    kind: "question",
    created: "2026-01-01T10:39:00Z",
  });
  const done = m({ seq: 2, kind: "worker_done" });
  const notice = m({ seq: 4, kind: "notice", created: "2026-01-01T10:42:00Z" });
  assert.deepEqual(
    mergeMessages([chat, request], [question, done, answer, notice]),
    [question, chat, answer, notice],
  );
});

test("plan:DB-6b-2 send and reply arguments never carry from", () => {
  assert.deepEqual(sendArgs("hi"), {
    to: "role:orchestrator",
    kind: "chat",
    body: "hi",
  });
  assert.deepEqual(
    replyArgs(
      m({ id: "Q1", kind: "question", from: `session:${WORKER}` }),
      "22.x",
    ),
    { to: `session:${WORKER}`, kind: "answer", reply_to: "Q1", body: "22.x" },
  );
});

test("plan:DB-6b-3 a user message is waiting, read, or overdue", () => {
  assert.equal(statusText(m({ acked: false }), null), "◌ waiting");
  assert.equal(statusText(m({ acked: true }), null), "✓ read");
  assert.equal(
    statusText(m({ acked: false }), "15m"),
    "✕ not read after 15 min",
  );
  assert.equal(statusText(m({ acked: true }), "15m"), "✓ read");
});

test("plan:DB-6b-4 the header names a live orchestrator holder, else says messages wait", () => {
  /** @type {any[]} */
  const leases = [
    { id: WORKER, lease: "job_orchestrator:node22", state: "live" },
    { id: ORCH, lease: "orchestrator", state: "live" },
  ];
  assert.deepEqual(holderText(leases), {
    live: true,
    text: "● 00000000 live",
    holder: leases[1],
  });
  const none = {
    live: false,
    text: "Orchestrator not running. Messages wait in its mailbox.",
    holder: null,
  };
  assert.deepEqual(holderText([]), none);
  assert.deepEqual(
    holderText([{ id: ORCH, lease: "orchestrator", state: "lost" }]),
    none,
  );
});

test("plan:DB-6b-5 the counter shows after 7,000 characters; send keys are Ctrl+Enter and Cmd+Enter", () => {
  assert.equal(counterText(7000), null);
  assert.equal(counterText(7001), "7001 / 8000");
  assert.equal(
    isSendKey({ key: "Enter", ctrlKey: true, metaKey: false }),
    true,
  );
  assert.equal(
    isSendKey({ key: "Enter", ctrlKey: false, metaKey: true }),
    true,
  );
  assert.equal(
    isSendKey({ key: "Enter", ctrlKey: false, metaKey: false }),
    false,
  );
  assert.equal(lastSeq([m({ seq: 3 }), m({ seq: 9 }), m({ seq: 4 })]), 9);
  assert.equal(lastSeq([]), null);
});

test("plan:DB-6b-6 Markdown blocks: paragraphs, fenced code, lists and headings", () => {
  assert.deepEqual(
    parseBlocks("# Title\n\none\ntwo\n\n- a\n- b\n\n```\n<b>x</b>\n```"),
    [
      { type: "heading", text: "Title" },
      { type: "para", lines: ["one", "two"] },
      { type: "list", ordered: false, items: ["a", "b"] },
      { type: "code", text: "<b>x</b>" },
    ],
  );
  assert.deepEqual(parseBlocks("1. a\n2. b"), [
    { type: "list", ordered: true, items: ["a", "b"] },
  ]);
});

test("plan:DB-6b-7 Markdown inline: code, strong, em, safe links and job and action references", () => {
  const action = "01JQ8M4RXT2M8B5K7Q3W1Z6Y0D";
  assert.deepEqual(
    parseInline(
      `<i>x</i> \`c\` **b** *e* [t](https://e.x) [bad](javascript:x) job:node22 action:${action}`,
    ),
    [
      { type: "text", text: "<i>x</i> " },
      { type: "code", text: "c" },
      { type: "text", text: " " },
      { type: "strong", text: "b" },
      { type: "text", text: " " },
      { type: "em", text: "e" },
      { type: "text", text: " " },
      { type: "link", text: "t", href: "https://e.x" },
      { type: "text", text: " [bad](javascript:x) " },
      { type: "ref", text: "job:node22", href: "#/card/job:node22" },
      { type: "text", text: " " },
      {
        type: "ref",
        text: `action:${action}`,
        href: `#/approvals/action:${action}`,
      },
    ],
  );
});

test("ui:UX-attention-link a question:<id> reference links to the attention popup", () => {
  const id = "01JQ8M4RXT2M8B5K7Q3W1Z6Y0D";
  assert.deepEqual(parseInline(`Re: question:${id} (Branch?): yes`), [
    { type: "text", text: "Re: " },
    { type: "ref", text: `question:${id}`, href: `#/attention/${id}` },
    { type: "text", text: " (Branch?): yes" },
  ]);
  assert.deepEqual(parseInline("question:short"), [
    { type: "text", text: "question:short" },
  ]);
});

test("ui:startErrorText names the cause of a failed orchestrator start", () => {
  assert.equal(
    startErrorText({
      code: "unavailable",
      message:
        "host-orca spawn failed: unavailable: orca orchestration worker-start: runtime_unavailable: Orca is not running. Nothing was started; no effects were applied.",
    }),
    "Could not start the orchestrator: Orca is not running.",
  );
  assert.equal(
    startErrorText({
      code: "conflict",
      message: "A live session holds orchestrator.",
    }),
    "An orchestrator is already running.",
  );
  assert.match(
    startErrorText({ code: "unsupported", message: "x" }),
    /cannot start sessions/,
  );
  assert.match(
    startErrorText({ code: "internal", message: "x" }),
    /server log/,
  );
});

test("ui:replaceErrorText names the cause of a failed replace", () => {
  assert.equal(
    replaceErrorText({
      code: "unavailable",
      message: "host-orca spawn failed: unavailable: Orca is not running.",
    }),
    "Could not start the orchestrator: Orca is not running.",
  );
  assert.equal(
    replaceErrorText({ code: "conflict", message: "x" }),
    "A replacement is already starting.",
  );
});

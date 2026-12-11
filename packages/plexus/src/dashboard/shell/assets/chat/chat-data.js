// The chat panel's rules (ux/sessions-chat.md section 2), kept free of the
// DOM so they can be tested in Node.

import { shortId } from "../dom.js";
import { durationText } from "../sessions-data.js";

/** The orchestrator's role box, where the user's chat goes. */
export const CHAT_BOX = "role:orchestrator";
/** The user's box: replies, questions and notices. */
export const USER_BOX = "user";
/** The longest message the panel sends. */
export const MAX_CHARS = 8000;
/** The counter appears after this many characters. */
export const COUNTER_AFTER = 7000;
/** The `localStorage` key of the draft. */
export const DRAFT_KEY = "px.chat.draft";
/** The `localStorage` key of the open state. */
export const OPEN_KEY = "px.chat.open";

const FROM_USER_BOX = new Set(["question", "answer", "notice"]);

/**
 * @typedef {object} Message A `Message` as `mail.read` returns it.
 * @property {string} id
 * @property {string} box
 * @property {number} seq
 * @property {string} from
 * @property {string} kind
 * @property {string | null} [subject]
 * @property {string} body
 * @property {string | null} [job]
 * @property {string | null} [run]
 * @property {string} created
 * @property {boolean} acked
 * @property {string | null} [reply_to]
 * @property {string | null} [resolution] For a question: `answered`,
 *   `dismissed`, `withdrawn` or null while open.
 * @property {string | null} [resolved_by]
 * @property {Record<string, any>} [data] Structured content by kind; a
 *   permission question has `about`.
 */

/**
 * The panel's messages: `chat` from the orchestrator box, and `question`,
 * `answer` and `notice` from the user box, merged by `created`.
 * @param {Message[]} orchestrator
 * @param {Message[]} user
 * @returns {Message[]}
 */
export function mergeMessages(orchestrator, user) {
  return [
    ...orchestrator.filter((m) => m.kind === "chat"),
    ...user.filter((m) => FROM_USER_BOX.has(m.kind)),
  ].sort((a, b) => a.created.localeCompare(b.created));
}

/**
 * `mail.send` for a chat message; the server sets `from`.
 * @param {string} body
 */
export function sendArgs(body) {
  return { to: CHAT_BOX, kind: "chat", body };
}

/**
 * `mail.send` answering a question, to the session that asked.
 * @param {Message} question
 * @param {string} body
 */
export function replyArgs(question, body) {
  return { to: question.from, kind: "answer", reply_to: question.id, body };
}

/**
 * A user message's delivery mark. `overdueAfter` is
 * `delivery.overdue_after` when the orchestrator's mail is overdue, else null.
 * @param {Message} message
 * @param {string | null} overdueAfter
 */
export function statusText(message, overdueAfter) {
  if (message.acked) return "✓ read";
  if (overdueAfter) return `✕ not read after ${durationText(overdueAfter)}`;
  return "◌ waiting";
}

/**
 * The header's holder line from the lease holders (`session.list {lease}`).
 * @template {{ id: string, lease: string | null, state: string, delivery_overdue?: boolean }} S
 * @param {S[]} leases
 */
export function holderText(leases) {
  const holder =
    leases.find((s) => s.lease === "orchestrator" && s.state === "live") ??
    null;
  if (!holder) {
    return {
      live: false,
      text: "Orchestrator not running. Messages wait in its mailbox.",
      holder: null,
    };
  }
  return { live: true, text: `● ${shortId(holder.id)} live`, holder };
}

/**
 * The length counter, shown after 7,000 characters.
 * @param {number} length
 */
export function counterText(length) {
  return length > COUNTER_AFTER ? `${length} / ${MAX_CHARS}` : null;
}

/**
 * `Ctrl+Enter` or `Cmd+Enter`.
 * @param {{ key: string, ctrlKey: boolean, metaKey: boolean }} e
 */
export function isSendKey(e) {
  return e.key === "Enter" && (e.ctrlKey || e.metaKey);
}

/**
 * The questions still open: not acknowledged and not resolved.
 * @param {Message[]} messages
 */
export function openQuestions(messages) {
  return messages.filter(
    (m) => m.kind === "question" && !m.acked && !m.resolution,
  );
}

/**
 * The confirm before Mark all read dismisses open questions, or null when
 * none is open.
 * @param {Message[]} open
 */
export function dismissAllText(open) {
  if (open.length === 0) return null;
  const askers = new Set(open.map((m) => m.from)).size;
  const qs =
    open.length === 1 ? "1 open question" : `${open.length} open questions`;
  const told =
    askers === 1 ? "1 asker will be told" : `${askers} askers will be told`;
  return `Dismiss ${qs}? ${told}.`;
}

/**
 * The line a resolved question shows instead of Reply, or null.
 * @param {Message} question
 * @param {Message[]} messages The panel's messages, for a withdrawal's reason.
 */
export function resolutionText(question, messages) {
  const by = question.resolved_by === "user" ? "you" : question.resolved_by;
  switch (question.resolution) {
    case "answered":
      return `Answered by ${by}`;
    case "dismissed":
      return `Dismissed by ${by}`;
    case "withdrawn": {
      const notice = messages.find(
        (m) => m.kind === "notice" && m.reply_to === question.id,
      );
      return notice ? `Withdrawn: ${notice.body}` : "Withdrawn";
    }
    default:
      return null;
  }
}

/** A question's subject, else the first line of its body. @param {Message} m */
export function subjectOf(m) {
  return m.subject || m.body.split("\n", 1)[0].trim();
}

/**
 * The highest `seq`, or null for no messages.
 * @param {{ seq: number }[]} messages
 */
export function lastSeq(messages) {
  if (messages.length === 0) return null;
  return Math.max(...messages.map((m) => m.seq));
}

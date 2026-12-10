// The API `Action` view of an `actions` row (registry `$defs/Action`), with
// the reviewer's `<external>` envelope (API README section 4.4).

import { canonicalizeActionContent } from "../jcs/index.js";
import { isoWithOffset } from "../render/time.js";

/**
 * @typedef {import("../render/snapshot.js").ActionRow & { updated_at: number, review_session: string | null, rev: number }} ActionRow
 */

/** @param {string | null} text */
const json = (text) => (text === null ? null : JSON.parse(text));

/**
 * The API `Actor` of a stored actor (data `common.schema.json` `actor`).
 * @param {string} actor
 */
export function actorView(actor) {
  const [kind, session] = actor.split(":");
  if (kind === "session") return { credential: "agent", session };
  if (kind === "reviewer") return { credential: "reviewer", session };
  if (kind === "user" || kind === "agent") return { credential: kind };
  return { credential: "server" };
}

/**
 * Wraps external text so it cannot close its envelope.
 * @param {string} id
 * @param {string} text
 */
export function wrapExternal(id, text) {
  const safe = text.replaceAll("</external", "<\\/external");
  return `<external source="action" id="${id}">${safe}</external>`;
}

/**
 * @param {string} id
 * @param {Record<string, any> | null} preview
 */
function wrapPreview(id, preview) {
  if (!preview) return preview;
  /** @param {unknown} v */
  const w = (v) => (typeof v === "string" ? wrapExternal(id, v) : v);
  /** @type {Record<string, any>} */
  const out = { ...preview };
  for (const key of ["title", "target_label", "text"]) {
    if (key in out) out[key] = w(out[key]);
  }
  for (const key of ["lines", "warnings"]) {
    if (Array.isArray(out[key])) out[key] = out[key].map(w);
  }
  return out;
}

/**
 * A stored record whose `at` is epoch milliseconds, with `at` as a timestamp.
 * @param {Record<string, any> | null} record
 * @param {string} timezone
 */
function timed(record, timezone) {
  if (!record || typeof record.at !== "number") return record;
  return { ...record, at: isoWithOffset(record.at, timezone) };
}

/**
 * A stored approval with the optional keys the API `Approval` requires set
 * to null.
 * @param {Record<string, any> | null} approval
 */
function approvalView(approval) {
  if (!approval) return approval;
  return {
    reviewer: null,
    session: null,
    words: null,
    note: null,
    rule: null,
    ...approval,
  };
}

/**
 * The latest preview an action's log holds, or null.
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {string} id
 */
export function storedPreview(db, id) {
  const row = db
    .prepare(
      `SELECT json_extract(data, '$.preview') AS preview FROM actions_log
       WHERE action_id = ? AND json_type(data, '$.preview') IS NOT NULL
       ORDER BY seq DESC LIMIT 1`,
    )
    .get(id);
  return row?.preview ? JSON.parse(String(row.preview)) : null;
}

/**
 * The `auto_when` rules the submit of a still-submitted action skipped
 * (`{rule, reason}`), else an empty list.
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {ActionRow} row
 */
export function storedAutoSkipped(db, row) {
  if (row.state !== "submitted") return [];
  const found = db
    .prepare(
      `SELECT json_extract(data, '$.auto_skipped') AS skipped FROM actions_log
       WHERE action_id = ? AND to_state = 'submitted'
       ORDER BY seq DESC LIMIT 1`,
    )
    .get(row.id);
  return found?.skipped ? JSON.parse(String(found.skipped)) : [];
}

/**
 * @param {ActionRow} row
 * @param {object} o
 * @param {Record<string, any> | null} o.preview
 * @param {{ rule: string | null, reason: string }[]} [o.autoSkipped]
 * @param {string} o.timezone
 * @param {boolean} o.wrap Wrap content and preview (reviewer credential).
 */
export function actionView(row, o) {
  const target = json(row.target);
  const content = json(row.content);
  const canonical = canonicalizeActionContent({
    integration: row.integration,
    action: row.action,
    target,
    content,
  });
  const time = (/** @type {number} */ ms) => isoWithOffset(ms, o.timezone);
  return {
    id: row.id,
    job: row.job ?? null,
    integration: row.integration,
    action: row.action,
    target,
    content: o.wrap
      ? wrapExternal(
          row.id,
          typeof content === "string" ? content : JSON.stringify(content),
        )
      : content,
    summary: row.summary,
    content_sha256: row.content_sha256,
    canonical,
    state: row.state,
    policy: row.policy ?? null,
    chat_approval: Number(row.chat_approval) === 1,
    preview: o.wrap ? wrapPreview(row.id, o.preview) : o.preview,
    awaiting: row.awaiting ?? null,
    auto_skipped: o.autoSkipped ?? [],
    approval: approvalView(timed(json(row.approval), o.timezone)),
    rejection: timed(json(row.rejection), o.timezone),
    result: json(row.result),
    error: json(row.error),
    drafted_by: actorView(row.drafted_by),
    review_session: row.review_session ?? null,
    created: time(Number(row.created_at)),
    updated: time(Number(row.updated_at)),
    rev: String(row.rev),
  };
}

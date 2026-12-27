// The API `Action` view of an `actions` row (registry `$defs/Action`).

import { canonicalizeActionContent } from "../jcs/index.js";
import { isoWithOffset } from "../time/index.js";

/**
 * @typedef {object} ActionRow An `actions` row as SQLite returns it.
 * @property {string} id
 * @property {string | null} job
 * @property {string} integration
 * @property {string} action
 * @property {string} target JSON text.
 * @property {string} content JSON text.
 * @property {string} summary
 * @property {string} state
 * @property {string | null} policy
 * @property {string | null} awaiting
 * @property {number} chat_approval
 * @property {string} content_sha256
 * @property {string} drafted_by
 * @property {number} created_at
 * @property {number | null} submitted_at
 * @property {number | null} sent_at
 * @property {string | null} approval JSON text.
 * @property {string | null} rejection JSON text.
 * @property {string | null} result JSON text.
 * @property {string | null} error JSON text.
 * @property {number} attempts
 * @property {number} updated_at
 * @property {number} rev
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
  if (kind === "user" || kind === "agent") return { credential: kind };
  return { credential: "server" };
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
    content,
    summary: row.summary,
    content_sha256: row.content_sha256,
    canonical,
    state: row.state,
    // A row from before reviewer mode was removed may hold `review`.
    policy: row.policy === "review" ? "ask" : (row.policy ?? null),
    chat_approval: Number(row.chat_approval) === 1,
    preview: o.preview,
    awaiting: row.state === "submitted" ? "user" : null,
    auto_skipped: o.autoSkipped ?? [],
    approval: approvalView(timed(json(row.approval), o.timezone)),
    rejection: timed(json(row.rejection), o.timezone),
    result: json(row.result),
    error: json(row.error),
    drafted_by: actorView(row.drafted_by),
    created: time(Number(row.created_at)),
    updated: time(Number(row.updated_at)),
    rev: String(row.rev),
  };
}

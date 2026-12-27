// The send path (behaviour `actions.md` steps 6 and 7, plugin
// `integration.md` 4.3 and 4.4): an action committed in `sending` is sent
// once through the integration's `actions.send`, and the outcome is recorded
// in its own transaction. Also start-up recovery step R4 (`server.md`). A
// failed send is never sent again except by `outbox.retry`.

import { timeoutFor } from "../../supervisor/timeouts.js";
import { errorText } from "../../util/index.js";
import { noticeDrafter, transition } from "../approval.js";
import { actionDefs, pluginIdOf } from "../plugins.js";

/**
 * @typedef {import("../view.js").ActionRow} ActionRow
 * @typedef {import("../plugins.js").PluginCaller} PluginCaller
 * @typedef {import("../../store/state/index.js").WriteTransaction} WriteTransaction
 * @typedef {import("../../server/handlers.js").WriteSpec} WriteSpec
 *
 * @typedef {{ code: string, reason: string }} SendError
 * @typedef {{ state: "sent", result: Record<string, unknown> } | { state: "failed", error: SendError }} Outcome
 */

/** R4's error (behaviour `server.md`). */
export const INTERRUPTED = Object.freeze({
  code: "interrupted",
  reason: "server stopped during send; result unknown",
});

/** Result keys of `actions.send` kept on the action (integration.md 4.3). */
const RESULT_KEYS = ["url", "external_id", "already_existed"];

/**
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {string} id
 */
const readRow = (db, id) =>
  /** @type {ActionRow} */ (
    /** @type {unknown} */ (
      db.prepare("SELECT * FROM actions WHERE id = ?").get(id)
    )
  );

/** @param {ActionRow} row */
const short = (row) => row.id.slice(-8);

/**
 * The action's `timeout_ms`, if it declares one.
 * @param {PluginCaller | undefined} plugins
 * @param {ActionRow} row
 * @returns {Promise<number | undefined>}
 */
async function declaredTimeout(plugins, row) {
  try {
    const def = (await actionDefs(plugins, row.integration)).find(
      (d) => d.name === row.action,
    );
    return def?.timeout_ms;
  } catch {
    return undefined;
  }
}

/**
 * Maps the plugin's answer to the action's outcome. A timeout or a crash
 * leaves the outcome unknown (D6, plugin README SD14).
 * @param {Record<string, any>} res
 * @param {number | undefined} timeoutMs The action's `timeout_ms`.
 * @returns {Outcome}
 */
export function outcomeOf(res, timeoutMs) {
  if (res.ok === true) {
    /** @type {Record<string, unknown>} */
    const result = {};
    for (const key of RESULT_KEYS) {
      if (res[key] !== undefined) result[key] = res[key];
    }
    return { state: "sent", result };
  }
  const code = typeof res.code === "string" ? res.code : "internal";
  if (code === "timeout") {
    const s = Math.round(
      timeoutFor("actions.send", undefined, timeoutMs) / 1000,
    );
    return {
      state: "failed",
      error: {
        code,
        reason: `no answer within ${s} s; the result is unknown, check the target before Retry`,
      },
    };
  }
  if (code === "crashed") {
    return { state: "failed", error: { code, reason: "outcome unknown" } };
  }
  const reason = typeof res.reason === "string" ? res.reason : code;
  return { state: "failed", error: { code, reason } };
}

/**
 * Step 6: one `actions.send` call with the action's timeout. A throw or a
 * malformed answer is `internal`.
 * @param {PluginCaller | undefined} plugins
 * @param {ActionRow} row
 * @returns {Promise<Outcome>}
 */
async function callSend(plugins, row) {
  const timeoutMs = await declaredTimeout(plugins, row);
  /** @type {Record<string, unknown>} */
  const params = {
    id: row.id,
    action: row.action,
    target: JSON.parse(row.target),
    content: JSON.parse(row.content),
  };
  if (row.job !== null) params.job = row.job;
  /** @type {Record<string, any>} */
  let res;
  try {
    if (!plugins) throw new Error("no plugin supervisor");
    const answer = await plugins.call(
      pluginIdOf(row.integration),
      "actions.send",
      params,
      timeoutMs === undefined ? {} : { timeoutMs },
    );
    res =
      answer && typeof answer === "object"
        ? answer
        : { ok: false, code: "internal", reason: "malformed result" };
  } catch (err) {
    res = {
      ok: false,
      code: "internal",
      reason: errorText(err),
    };
  }
  return outcomeOf(res, timeoutMs);
}

/**
 * Records the outcome of a send attempt: the state change with its log row
 * and `action.state` event, and the notice to the drafter box. The server
 * is the actor.
 * @param {WriteTransaction} tx
 * @param {ActionRow} row An action in `sending`.
 * @param {Outcome} outcome
 */
export function recordOutcome(tx, row, outcome) {
  const attempts = Number(row.attempts) + 1;
  if (outcome.state === "sent") {
    const { result } = outcome;
    const url = typeof result.url === "string" ? result.url : undefined;
    return [
      transition(
        tx,
        row,
        "sent",
        "server",
        {
          result: JSON.stringify(result),
          error: null,
          sent_at: tx.nowMs,
          attempts,
        },
        { result },
        url === undefined ? {} : { url },
      ),
      noticeDrafter(
        tx,
        row,
        null,
        "server",
        url === undefined ? { state: "sent" } : { state: "sent", url },
        `Action ${short(row)} sent${url === undefined ? "" : `: ${url}`}`,
      ),
    ];
  }
  const { error } = outcome;
  return [
    transition(
      tx,
      row,
      "failed",
      "server",
      { error: JSON.stringify(error), attempts },
      { error },
      { error },
    ),
    noticeDrafter(
      tx,
      row,
      null,
      "server",
      { state: "failed", error },
      `Action ${short(row)} failed: ${error.code}: ${error.reason}`,
    ),
  ];
}

/**
 * Steps 6 to 8 for an action whose approval is committed in `sending`:
 * calls `actions.send` once, then records the outcome in its own
 * transaction.
 * @param {object} options
 * @param {PluginCaller | undefined} options.plugins
 * @param {import("node:sqlite").DatabaseSync} options.db For the row to send.
 * @param {(spec: WriteSpec) => Promise<unknown>} options.write
 * @param {string} options.id
 * @param {(db: import("node:sqlite").DatabaseSync, row: ActionRow) => unknown} options.view
 *   The command's result for the final row.
 */
export async function sendApproved({ plugins, db, write, id, view }) {
  const outcome = await callSend(plugins, readRow(db, id));
  return write({
    actor: "server",
    rows(tx) {
      const row = readRow(tx.db, id);
      // Nothing but this call moves a sending action on while the server runs.
      if (row.state !== "sending") return { result: view(tx.db, row) };
      const events = recordOutcome(tx, row, outcome);
      return { result: view(tx.db, readRow(tx.db, id)), events };
    },
  });
}

/**
 * The `recovery.interruptedSends` hook of the server (R4): each action in
 * `sending` becomes `failed` with code `interrupted`, in one
 * `plexus: startup sends` command. Idempotent; nothing is sent.
 * @param {Pick<import("../../server/index.js").HookContext, "state" | "writePath">} ctx
 */
export async function interruptedSends(ctx) {
  const ids = ctx.state.db
    .prepare("SELECT id FROM actions WHERE state = 'sending' ORDER BY rowid")
    .all()
    .map((r) => String(r.id));
  if (ids.length === 0) return;
  await ctx.writePath.run({
    command: "startup",
    detail: "sends",
    actor: "server",
    rows(tx) {
      const events = [];
      for (const id of ids) {
        const row = readRow(tx.db, id);
        if (row.state !== "sending") continue;
        events.push(
          ...recordOutcome(tx, row, {
            state: "failed",
            error: { ...INTERRUPTED },
          }),
        );
      }
      return { events };
    },
  });
}

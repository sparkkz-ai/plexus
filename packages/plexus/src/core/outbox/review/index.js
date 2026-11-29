// Review mode (behaviour `actions.md` "Review flow", API README 2.5,
// `auth.md` "Reviewer token lifecycle"). Submitting to a review outlet
// starts a reviewer session through the host with a `pxr_` token bound to
// the session and the action. The review ends, its token is revoked in the
// same transaction and the host session is released, on an approve, a
// reject, an edit, a discard, the decision timeout (`core:timers`), the
// reviewer session ending, or the outlet tightening to ask. A server
// restart keeps a review: its session and token stay as they are.
//
// The review wraps the outbox and policy handlers: it adds its rows to their
// write commands rather than changing them. The token goes only to the
// host's `spawn` env; only its SHA-256 is stored, and it is never logged.

import fs from "node:fs";
import fsp from "node:fs/promises";
import { mintToken, PREFIX, sha256Hex } from "../../auth/tokens.js";
import { sendModeFor, sendPolicyFor } from "../../config/index.js";
import { shortUlid } from "../../ids/index.js";
import { endRows } from "../../sessions/commands.js";
import { effectiveMode, transition } from "../approval.js";
import { storedPreview } from "../view.js";

/**
 * @typedef {import("../../registry/handlers.js").Handler} Handler
 * @typedef {import("../../registry/handlers.js").HandlerContext} HandlerContext
 * @typedef {import("../../store/state/index.js").WriteTransaction} WriteTransaction
 * @typedef {import("../../store/write.js").RowsResult} RowsResult
 * @typedef {import("../view.js").ActionRow} ActionRow
 * @typedef {import("node:sqlite").DatabaseSync} Db
 *
 * @typedef {object} ReviewDeps
 * @property {{ db: Db }} state
 * @property {{ call(id: string, method: string, params?: Record<string, unknown>): Promise<Record<string, any>> }} plugins
 * @property {() => Record<string, any>} plexus The current `plexus.yaml`:
 *   `host`, `runtime`, `send_policy` and `reviewers`.
 * @property {() => Record<string, any>} [settings] For
 *   `review.decision_timeout_minutes`.
 * @property {{ nowMs(): number }} clock
 * @property {() => string} ids Mints session ids.
 * @property {(size: number) => Buffer} randomBytes
 * @property {(a: { runtime: string, role: string }) => any} [permissionsFor]
 *   The permission files of a role; no reviewer starts without them.
 * @property {string} cacheDir `<OS cache dir>/plexus`, the reviewer's folder.
 * @property {string} [prompts] Overrides the text of `prompts.md`.
 * @property {string} [plexusVersion]
 * @property {(message: string, error: unknown) => void} [log]
 *
 * @typedef {object} Plan What a reviewer start needs, found before submit.
 * @property {string} reviewer
 * @property {string} tier
 * @property {string} model
 * @property {string} host
 * @property {string} runtime
 * @property {string} runtimeName
 * @property {Record<string, any>} caps The host's capabilities.
 * @property {string | undefined} agent
 * @property {{ permission_argv: string[], folder_files: unknown[] }} perms
 *
 * @typedef {{ id: string, token: string, name: string, actionId: string, plan: Plan }} Started
 */

const PROMPTS_FILE = new URL(
  "../../../../content/templates/prompts.md",
  import.meta.url,
);

/** The scheduler entry that applies the decision timeout. */
export const TIMERS = "core:timers";

const DEFAULT_TIMEOUT_MINUTES = 30;

/**
 * @param {Db} db
 * @param {string | undefined} id
 * @returns {ActionRow | undefined}
 */
const actionRow = (db, id) =>
  id === undefined
    ? undefined
    : /** @type {any} */ (
        db.prepare("SELECT * FROM actions WHERE id = ?").get(id)
      );

/**
 * @param {Db} db
 * @param {string} id
 * @returns {Record<string, any> | undefined}
 */
const sessionRow = (db, id) =>
  /** @type {any} */ (
    db.prepare("SELECT * FROM sessions WHERE id = ?").get(id)
  );

/** @param {unknown} err */
const errorText = (err) => (err instanceof Error ? err.message : String(err));

/**
 * The reviewer's first user turn: the `reviewer` section of `prompts.md`,
 * filled in one pass, so no value is read as a placeholder.
 * @param {string} text
 * @param {Record<string, string>} values
 */
function fillPrompt(text, values) {
  const parts = text.replace(/\r\n?/g, "\n").split(/^## (\S+)[ \t]*\n/m);
  let section = "";
  for (let i = 1; i < parts.length; i += 2) {
    if (parts[i] === "reviewer") section = parts[i + 1].trim();
  }
  if (section === "") throw new Error("prompts.md has no section reviewer");
  return section.replace(/\{\{(\w+)\}\}/g, (_m, key) => {
    if (!(key in values)) throw new Error(`prompts.md value ${key} is unset`);
    return values[key];
  });
}

/**
 * @param {ReviewDeps} deps
 */
export function createReview(deps) {
  const db = () => deps.state.db;
  const log = deps.log ?? (() => {});
  const endDeps = /** @type {any} */ ({ clock: deps.clock });

  /**
   * @param {string} plugin
   * @param {string} method
   * @param {Record<string, unknown>} params
   */
  async function callOk(plugin, method, params) {
    const res = await deps.plugins.call(plugin, method, params);
    if (res?.ok !== true) {
      throw new Error(
        `${plugin} ${method} failed: ${res?.code ?? "no answer"}`,
      );
    }
    return res;
  }

  /** @param {string} plugin */
  async function capabilities(plugin) {
    const res = await callOk(plugin, "describe", {
      protocol: 1,
      plexus_version: deps.plexusVersion ?? "0.0.0",
    });
    return /** @type {Record<string, any>} */ (res.capabilities ?? {});
  }

  /**
   * What a reviewer start needs, when the action is a draft whose mode now
   * is review, its reviewer is known and the host spawns with `cli`;
   * otherwise null, and the submit waits for the user.
   * @param {{ state: string, integration: string, action: string }} action
   * @returns {Promise<Plan | null>}
   */
  async function prepare(action) {
    const config = deps.plexus();
    if (action.state !== "draft") return null;
    if (sendModeFor(config, action.integration, action.action) !== "review") {
      return null;
    }
    const name = sendPolicyFor(config, action.integration).reviewer;
    const reviewer =
      typeof name === "string" && Object.hasOwn(config.reviewers ?? {}, name)
        ? config.reviewers[name]
        : null;
    if (!reviewer || !deps.permissionsFor) return null;
    const host = `host-${config.host}`;
    const runtime = `runtime-${config.runtime}`;
    try {
      const caps = await capabilities(host);
      if (caps.spawn !== "cli") return null;
      const tier = reviewer.tier ?? "default";
      const model = String((await callOk(runtime, "model", { tier })).id);
      const perms = await deps.permissionsFor({ runtime, role: "reviewer" });
      const agent = (await capabilities(runtime)).agent;
      return {
        reviewer: /** @type {string} */ (name),
        tier,
        model,
        host,
        runtime,
        runtimeName: String(config.runtime),
        caps,
        agent: typeof agent === "string" ? agent : undefined,
        perms,
      };
    } catch (err) {
      log(`review: cannot start reviewer ${name}: ${errorText(err)}`, err);
      return null;
    }
  }

  /**
   * In the submit transaction: the reviewer session, `starting` with its
   * token's hash, and the action awaiting it.
   * @param {WriteTransaction} tx
   * @param {ActionRow} row
   * @param {Plan} plan
   * @param {string} actor
   * @param {{ events: any[] }} out The submit's rows result, extended.
   * @returns {Started}
   */
  function begin(tx, row, plan, actor, out) {
    const id = deps.ids();
    const token = mintToken(PREFIX.reviewer, deps.randomBytes);
    const taken = tx.db.prepare(
      "SELECT 1 FROM sessions WHERE host = ? AND name = ? AND state <> 'ended'",
    );
    const base = `review-${shortUlid(row.id)}`;
    let name = base;
    for (let n = 2; taken.get(plan.host, name); n++) name = `${base}-${n}`;
    tx.db
      .prepare(
        `INSERT INTO sessions (id, role, name, host, runtime, cwd, tier, model, report_to, credential,
           token_sha256, reviewer, action_id, state, created_at)
         VALUES (?, 'reviewer', ?, ?, ?, ?, ?, ?, 'user', 'reviewer', ?, ?, ?, 'starting', ?)`,
      )
      .run(
        id,
        name,
        plan.host,
        plan.runtime,
        deps.cacheDir,
        plan.tier,
        plan.model,
        sha256Hex(token),
        plan.reviewer,
        row.id,
        tx.nowMs,
      );
    tx.db
      .prepare(
        "UPDATE actions SET awaiting = 'reviewer', review_session = ? WHERE id = ?",
      )
      .run(id, row.id);
    for (const e of out.events) {
      if (e.type === "action.state" && e.data?.action_id === row.id) {
        e.data.awaiting = "reviewer";
      }
    }
    out.events.push({
      type: "session.started",
      actor,
      job: null,
      session: id,
      data: { role: "reviewer", host: plan.host, name },
    });
    return { id, token, name, actionId: row.id, plan };
  }

  /**
   * Moves a reviewing action to the user: one `action.state` with `from`
   * equal to `to`.
   * @param {WriteTransaction} tx
   * @param {ActionRow} row
   * @param {string} actor
   */
  const toUser = (tx, row, actor) =>
    transition(
      tx,
      row,
      "submitted",
      actor,
      { awaiting: "user", review_session: null, review_deadline_at: null },
      {},
      { awaiting: "user" },
    );

  /**
   * Ends a reviewer session in the transaction, which revokes its token.
   * Returns its `session.state` event and row, or null when already ended.
   * @param {WriteTransaction} tx
   * @param {string} id
   * @param {string} reason
   * @param {string} actor
   */
  function endReviewer(tx, id, reason, actor) {
    const row = sessionRow(tx.db, id);
    if (!row || row.state === "ended") return null;
    return { event: endRows(endDeps, tx, row, reason, actor), row };
  }

  /**
   * Releases ended reviewer sessions in their host; a failure is logged.
   * @param {Record<string, any>[]} rows
   */
  async function release(rows) {
    for (const row of rows) {
      if (!row.host_ref) continue;
      try {
        const res = await deps.plugins.call(row.host, "release", {
          ref: JSON.parse(row.host_ref),
          children: "keep",
          worktree: "keep",
        });
        if (res?.ok !== true && res?.code !== "not_found") {
          log(`review: releasing session ${row.id} failed: ${res?.code}`, null);
        }
      } catch (err) {
        log(
          `review: releasing session ${row.id} failed: ${errorText(err)}`,
          err,
        );
      }
    }
  }

  /**
   * Starts the reviewer in its host, then records the outcome: the session
   * `live` and the decision deadline, or the session ended and the action
   * awaiting the user.
   * @param {Started} s
   * @param {HandlerContext["write"]} write
   * @param {string} actor
   */
  async function spawnReviewer(s, write, actor) {
    const { plan } = s;
    const row = /** @type {ActionRow} */ (actionRow(db(), s.actionId));
    /** @type {Record<string, any>} */
    let res;
    try {
      const content = JSON.parse(row.content);
      const prompt = fillPrompt(
        deps.prompts ?? fs.readFileSync(PROMPTS_FILE, "utf8"),
        {
          action_id: row.id,
          summary: row.summary,
          integration: row.integration,
          action: row.action,
          target_json: row.target,
          preview: JSON.stringify(storedPreview(db(), row.id)),
          content_sha256: row.content_sha256,
          content: (typeof content === "string"
            ? content
            : JSON.stringify(content)
          ).replaceAll("</external", "<\\/external"),
        },
      );
      await fsp.mkdir(deps.cacheDir, { recursive: true });
      /** @type {Record<string, unknown>} */
      const runtime = { name: plan.runtimeName, model: plan.model };
      if (plan.agent !== undefined) runtime.agent = plan.agent;
      if (plan.caps.runtime_launch === "argv") {
        const launch = await callOk(plan.runtime, "launch", {
          role: "reviewer",
          prompt,
          model: plan.model,
          cwd: deps.cacheDir,
          name: s.name,
          interactive: true,
          permission_argv: plan.perms.permission_argv,
        });
        runtime.argv = launch.argv;
        runtime.env = launch.env;
        if (typeof launch.stdin === "string") runtime.stdin = launch.stdin;
      }
      /** @type {Record<string, unknown>} */
      const spawn = {
        session: s.id,
        role: "reviewer",
        name: s.name,
        prompt,
        placement: { kind: "folder", path: deps.cacheDir },
        runtime,
        env: { PLEXUS_TOKEN: s.token },
        keep_open: false,
      };
      if (plan.caps.runtime_launch !== "argv") {
        spawn.folder_files = plan.perms.folder_files;
      }
      const parent = /** @type {any} */ (
        db()
          .prepare(
            `SELECT s.host_ref FROM role_leases l JOIN sessions s ON s.id = l.session
             WHERE l.role = 'orchestrator'`,
          )
          .get()
      );
      if (parent?.host_ref) spawn.parent = JSON.parse(parent.host_ref);
      res = await deps.plugins.call(plan.host, "spawn", spawn);
    } catch (err) {
      res = { ok: false, code: "unavailable", reason: errorText(err) };
    }

    if (res?.ok === true && res.ref) {
      const ref = res.ref;
      const timeout =
        deps.settings?.().review?.decision_timeout_minutes ??
        DEFAULT_TIMEOUT_MINUTES;
      const gone = await write({
        actor,
        rows(tx) {
          const session = /** @type {Record<string, any>} */ (
            sessionRow(tx.db, s.id)
          );
          // The review ended while the host started the session.
          if (session.state !== "starting") return { result: true };
          tx.db
            .prepare(
              `UPDATE sessions SET state = 'live', host_ref = ?, started_at = ?, last_seen_at = ?,
                 rev = rev + 1 WHERE id = ?`,
            )
            .run(JSON.stringify(ref), tx.nowMs, tx.nowMs, s.id);
          tx.db
            .prepare(
              "UPDATE actions SET review_deadline_at = ? WHERE id = ? AND review_session = ?",
            )
            .run(tx.nowMs + timeout * 60000, s.actionId, s.id);
          return {
            result: false,
            events: [
              {
                type: "session.state",
                actor,
                job: null,
                session: s.id,
                data: { from: "starting", to: "live" },
              },
            ],
          };
        },
      });
      if (gone === true) {
        await release([
          { id: s.id, host: plan.host, host_ref: JSON.stringify(ref) },
        ]);
      }
      return;
    }

    log(
      `review: ${plan.host} spawn of reviewer for action ${s.actionId} failed: ${res?.code ?? ""}`,
      null,
    );
    await write({
      actor,
      rows(tx) {
        const events = [];
        const ended = endReviewer(tx, s.id, "spawn_failed", actor);
        if (ended) events.push(ended.event);
        const now = actionRow(tx.db, s.actionId);
        if (now?.state === "submitted" && now.review_session === s.id) {
          events.push(toUser(tx, now, actor));
        }
        return { events };
      },
    });
  }

  /**
   * The context `ctx` with each write command's rows followed by `after`, in
   * the same transaction. `after` may add to the result's events; it gets
   * the action's `review_session` as it was before the rows ran.
   * @param {HandlerContext} ctx
   * @param {(tx: WriteTransaction, c: any, out: { events: any[] }, actor: string, was: string | null) => void} after
   * @returns {HandlerContext}
   */
  function followRows(ctx, after) {
    return {
      ...ctx,
      write(spec) {
        const rows = spec.rows;
        if (rows === undefined) return ctx.write(spec);
        return ctx.write({
          ...spec,
          async rows(tx, c) {
            const was = actionRow(tx.db, c.plan?.id)?.review_session ?? null;
            const done = /** @type {RowsResult} */ ((await rows(tx, c)) ?? {});
            const out = { ...done, events: [...(done.events ?? [])] };
            after(tx, c, out, spec.actor ?? ctx.actor ?? "agent", was);
            return out;
          },
        });
      },
    };
  }

  /**
   * A handler whose write commands also end the reviewer session of an
   * action whose `review_session` they clear; the host sessions are
   * released after the command.
   * @param {Handler} handler
   * @returns {Handler}
   */
  function ending(handler) {
    return async (args, ctx) => {
      /** @type {Record<string, any>[]} */
      const ended = [];
      try {
        return await handler(
          args,
          followRows(ctx, (tx, c, out, actor, was) => {
            if (!was || actionRow(tx.db, c.plan?.id)?.review_session === was) {
              return;
            }
            const e = endReviewer(tx, was, "released", actor);
            if (e) {
              out.events.push(e.event);
              ended.push(e.row);
            }
          }),
        );
      } finally {
        await release(ended);
      }
    };
  }

  /**
   * `outbox.submit` that starts the reviewer under review mode.
   * @param {Handler} submit
   * @param {Handler} show
   * @returns {Handler}
   */
  function submitting(submit, show) {
    return async (args, ctx) => {
      /** @type {Plan | null} */
      let plan = null;
      try {
        plan = await prepare(/** @type {any} */ (await show(args, ctx)));
      } catch {
        // The submit itself reports a missing action.
      }
      if (!plan) return submit(args, ctx);
      const p = plan;
      /** @type {Started[]} */
      const started = [];
      const result = await submit(
        args,
        followRows(ctx, (tx, c, out, actor) => {
          const row = actionRow(tx.db, c.plan?.id);
          if (
            row?.state === "submitted" &&
            row.policy === "review" &&
            row.reviewer === p.reviewer &&
            row.review_session === null
          ) {
            started.push(begin(tx, row, p, actor, out));
          }
        }),
      );
      if (started.length === 0) return result;
      await spawnReviewer(started[0], ctx.write, ctx.actor ?? "agent");
      return show({ id: started[0].actionId }, ctx);
    };
  }

  /**
   * `policy.set` that, in the same transaction, moves every action whose
   * effective mode becomes ask from the reviewer to the user (D5).
   * @param {Handler} policySet
   * @returns {Handler}
   */
  function tightening(policySet) {
    return async (args, ctx) => {
      /** @type {Record<string, any>[]} */
      const ended = [];
      try {
        return await policySet(
          args,
          followRows(ctx, (tx, _c, out, actor) => {
            const changed = out.events.find(
              (e) =>
                e.type === "policy.changed" &&
                typeof e.data?.outlet === "string",
            );
            if (!changed) return;
            const outlet = String(changed.data?.outlet);
            const config = { send_policy: { [outlet]: changed.data?.after } };
            const reviewing = /** @type {ActionRow[]} */ (
              /** @type {unknown} */ (
                tx.db
                  .prepare(
                    "SELECT * FROM actions WHERE state = 'submitted' AND awaiting = 'reviewer' AND integration = ?",
                  )
                  .all(outlet)
              )
            );
            for (const row of reviewing) {
              const now = sendModeFor(config, outlet, row.action);
              if (effectiveMode(row.policy, now) !== "ask") continue;
              out.events.push(toUser(tx, row, actor));
              if (!row.review_session) continue;
              const e = endReviewer(tx, row.review_session, "released", actor);
              if (e) {
                out.events.push(e.event);
                ended.push(e.row);
              }
            }
          }),
        );
      } finally {
        await release(ended);
      }
    };
  }

  /**
   * The `core:timers` work of review mode: an action past its decision
   * deadline, or whose reviewer session has ended, waits for the user.
   * @param {{ writePath: { run: (cmd: import("../../store/write.js").WriteCommand) => Promise<unknown> } }} run
   */
  async function job(run) {
    const due = db()
      .prepare(
        `SELECT a.id FROM actions a LEFT JOIN sessions s ON s.id = a.review_session
         WHERE a.state = 'submitted' AND a.awaiting = 'reviewer'
           AND (a.review_deadline_at <= ? OR s.state = 'ended')
         ORDER BY a.rowid`,
      )
      .all(deps.clock.nowMs())
      .map((r) => String(r.id));
    if (due.length === 0) return;
    const actor = `schedule:${TIMERS}`;
    /** @type {Record<string, any>[]} */
    const ended = [];
    await run.writePath.run({
      command: TIMERS,
      schedule: TIMERS,
      actor,
      rows(tx) {
        const events = [];
        for (const id of due) {
          const row = actionRow(tx.db, id);
          if (row?.state !== "submitted" || row.awaiting !== "reviewer")
            continue;
          events.push(toUser(tx, row, actor));
          if (row.review_session) {
            const e = endReviewer(tx, row.review_session, "released", actor);
            if (e) {
              events.push(e.event);
              ended.push(e.row);
            }
          }
        }
        return { events };
      },
    });
    await release(ended);
  }

  return {
    /**
     * The review mode versions of the outbox and policy handlers in
     * `table`, to assign over them.
     * @param {Record<string, Handler>} table
     * @returns {Record<string, Handler>}
     */
    wrap(table) {
      /** @type {Record<string, Handler>} */
      const out = {
        "outbox.submit": submitting(
          table["outbox.submit"],
          table["outbox.show"],
        ),
        "policy.set": tightening(table["policy.set"]),
      };
      for (const name of [
        "outbox.edit",
        "outbox.discard",
        "outbox.approve",
        "outbox.reject",
      ]) {
        out[name] = ending(table[name]);
      }
      return out;
    },
    job,
  };
}

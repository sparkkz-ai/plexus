// The outbox commands (api `commands/outbox.md` and `commands/approvals.md`,
// behaviour `actions.md`): `outbox.catalog`, `outbox.draft`, `outbox.edit`,
// `outbox.submit`, `outbox.discard`, `outbox.list`, `outbox.show`,
// `outbox.approve`, `outbox.reject`, `outbox.retry` and
// `outbox.approveFromChat`. An approval is
// committed in `sending`, then sent through `send/` in the same call.

import { readFile } from "node:fs/promises";
import { sendModeFor, sendPolicyFor } from "../config/index.js";
import { resolveShortId } from "../ids/index.js";
import { contentSha256 } from "../jcs/index.js";
import { findJob } from "../jobs/read.js";
import { CommandError } from "../registry/errors.js";
import { paginate } from "../registry/paging.js";
import { snapshotPath } from "../render/snapshot.js";
import { runPlace } from "../runs/records.js";
import {
  approvalOf,
  chatApprovalOf,
  checkChatApprover,
  checkDecider,
  effectiveMode,
  noticeDrafter,
  stateEvent,
  transition,
} from "./approval.js";
import {
  autoRuleFor,
  isJobBranch,
  ownershipConditions,
  ownershipReasons,
} from "./auto-when.js";
import {
  actionDefs,
  checkDraft,
  DEFAULT_CONTENT_SCHEMA,
  integrationIds,
  recheckDraft,
  revalidate,
} from "./plugins.js";
import { sendApproved } from "./send/index.js";
import { actionView, storedAutoSkipped, storedPreview } from "./view.js";

export { effectiveMode } from "./approval.js";
export { interruptedSends } from "./send/index.js";

/**
 * @typedef {import("../registry/handlers.js").Handler} Handler
 * @typedef {import("../registry/handlers.js").HandlerContext} HandlerContext
 * @typedef {import("../store/state/index.js").WriteTransaction} WriteTransaction
 * @typedef {import("./view.js").ActionRow} ActionRow
 * @typedef {import("./plugins.js").Draft} Draft
 *
 * @typedef {object} OutboxDeps
 * @property {import("../store/state/index.js").StateDb} state
 * @property {string} dataDir For the job of a draft.
 * @property {import("./plugins.js").PluginCaller} [plugins] The plugin
 *   supervisor; without it every integration is unknown.
 * @property {() => Record<string, any>} [settings] Effective settings, for
 *   the time zone.
 * @property {() => Record<string, any>} [plexus] The current `plexus.yaml`,
 *   for `send_policy`.
 * @property {(job: string) => Promise<string | null>} [projectOf] The project
 *   whose send policy applies to a job.
 */

/** The commands `createOutboxHandlers` answers. */
export const OUTBOX_COMMANDS = Object.freeze([
  "outbox.catalog",
  "outbox.draft",
  "outbox.edit",
  "outbox.submit",
  "outbox.discard",
  "outbox.list",
  "outbox.show",
  "outbox.approve",
  "outbox.reject",
  "outbox.retry",
  "outbox.approveFromChat",
]);

/** `outbox.list` states when none are given: the outbox. */
const OPEN = ["draft", "submitted", "sending", "failed"];
const EDITABLE = new Set(["draft", "submitted", "rejected"]);
const DISCARDABLE = new Set(["draft", "submitted", "rejected", "failed"]);

/**
 * Finds an action by full or short id; `not_found` when none matches.
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {string} input
 * @returns {ActionRow}
 */
function findAction(db, input) {
  const ids = db
    .prepare("SELECT id FROM actions WHERE upper(id) LIKE ?")
    .all(`%${input.slice(-8).toUpperCase()}`)
    .map((r) => String(r.id));
  const id = resolveShortId(input, ids);
  if (!id)
    throw new CommandError("not_found", `Action ${input} does not exist.`);
  return /** @type {ActionRow} */ (
    /** @type {unknown} */ (
      db.prepare("SELECT * FROM actions WHERE id = ?").get(id)
    )
  );
}

/** @param {ActionRow} row */
function stateConflict(row) {
  return new CommandError("conflict", `Action ${row.id} is ${row.state}.`, {
    state: row.state,
  });
}

/** @param {ActionRow} row */
function draftOf(row) {
  /** @type {Draft} */
  const draft = {
    id: row.id,
    action: row.action,
    target: JSON.parse(row.target),
    content: JSON.parse(row.content),
  };
  if (row.job !== null) draft.job = row.job;
  return draft;
}

/**
 * The handlers of the outbox drafting commands.
 * @param {OutboxDeps} deps
 * @returns {Record<string, Handler>}
 */
export function createOutboxHandlers(deps) {
  const timezone = () => deps.settings?.().timezone ?? "system";
  const plexus = () => deps.plexus?.() ?? {};

  /** @param {string | null | undefined} job */
  const projectOf = async (job) =>
    job ? ((await deps.projectOf?.(job)) ?? null) : null;

  /** @param {string} integration @param {string} action */
  const denied = (integration, action) =>
    new CommandError(
      "forbidden",
      `The send policy denies ${integration} ${action}.`,
    );

  /**
   * The mode of the run a worker caller's session works, read from `run.json`
   * (the mode is not in the state database). Null for any other caller, or
   * when the run record is missing or unreadable.
   * @param {string} actionId
   * @param {import("../registry/credentials.js").Caller} caller
   * @returns {Promise<string | null>}
   */
  async function workerRunModeOf(actionId, caller) {
    if (caller.credential !== "agent" || caller.session === undefined) {
      return null;
    }
    const s = /** @type {any} */ (
      deps.state.db
        .prepare("SELECT role, job, run FROM sessions WHERE id = ?")
        .get(caller.session)
    );
    if (s?.role !== "worker" || !s.job || !s.run) return null;
    const row = findAction(deps.state.db, actionId);
    if (row.job !== s.job) return null;
    const place = await findJob(deps.dataDir, s.job);
    if (!place) return null;
    try {
      const text = await readFile(runPlace(place.dir, s.run).record, "utf8");
      return JSON.parse(text).mode ?? "standard";
    } catch {
      return null;
    }
  }

  /**
   * @param {import("node:sqlite").DatabaseSync} db
   * @param {ActionRow} row
   * @param {Record<string, any> | null} [preview] Known preview; read from
   *   the log otherwise.
   */
  function view(db, row, preview) {
    return actionView(row, {
      preview: preview === undefined ? storedPreview(db, row.id) : preview,
      autoSkipped: storedAutoSkipped(db, row),
      timezone: timezone(),
    });
  }

  /** @param {HandlerContext} ctx */
  const actorOf = (ctx) => ctx.actor ?? "agent";

  /**
   * @param {import("node:sqlite").DatabaseSync} db
   * @param {string} id
   */
  const reread = (db, id) =>
    /** @type {ActionRow} */ (
      /** @type {unknown} */ (
        db.prepare("SELECT * FROM actions WHERE id = ?").get(id)
      )
    );

  /**
   * In step 4, refuses a change when the action moved on since step 1.
   * @param {ActionRow} now
   * @param {ActionRow} seen
   */
  function unchanged(now, seen) {
    if (now.rev !== seen.rev) {
      throw new CommandError(
        "conflict",
        `Action ${seen.id} changed while the command ran.`,
        { current_rev: String(now.rev) },
      );
    }
  }

  /**
   * Steps 1 and 2 of a decision: the action is submitted and the caller may
   * decide it.
   * @param {import("node:sqlite").DatabaseSync} db
   * @param {string} id
   * @param {HandlerContext} ctx
   */
  function decidable(db, id, ctx) {
    const row = findAction(db, id);
    if (row.state !== "submitted") throw stateConflict(row);
    checkDecider(row, ctx.caller);
    return row;
  }

  /**
   * Steps 6 to 8 when the committed result is `sending`; otherwise the
   * result as it is.
   * @param {any} result The view `ctx.write` resolved with.
   * @param {HandlerContext} ctx
   */
  function sendIfApproved(result, ctx) {
    if (result?.state !== "sending") return result;
    return sendApproved({
      plugins: deps.plugins,
      db: deps.state.db,
      write: ctx.write,
      id: result.id,
      view,
    });
  }

  /**
   * Steps 1 to 5 of `outbox.approve`, `outbox.retry` and
   * `outbox.approveFromChat`, then the send. `found` runs steps 1 and 2;
   * `record` builds the approval when it is not a user one.
   * @param {{ id: string, content_sha256: string, note?: string }} args
   * @param {HandlerContext} ctx
   * @param {(db: import("node:sqlite").DatabaseSync) => ActionRow} found
   * @param {(row: ActionRow, at: number) => Record<string, unknown>} [record]
   * @param {(db: import("node:sqlite").DatabaseSync, row: ActionRow) => void} [recheck]
   *   Repeats step 2 inside the write, after the awaited plugin revalidation.
   */
  async function approveAndSend(args, ctx, found, record, recheck) {
    const actor = actorOf(ctx);
    const committed = await ctx.write({
      actor,
      check(c) {
        const row = found(c.db);
        if (args.content_sha256 !== row.content_sha256) {
          throw new CommandError(
            "conflict",
            `The content of action ${row.id} has changed since it was shown.`,
            { current: row.content_sha256 },
          );
        }
        return row;
      },
      plugins: (/** @type {ActionRow} */ row) =>
        revalidate(deps.plugins, row.integration, draftOf(row)),
      rows(tx, c) {
        /** @type {ActionRow} */
        const seen = c.plan;
        const row = reread(tx.db, seen.id);
        unchanged(row, seen);
        recheck?.(tx.db, row);
        /** @type {string | null} */
        const invalid = c.plugins;
        const events = [];
        if (invalid !== null) {
          const error = { code: "invalid", reason: invalid };
          events.push(
            transition(
              tx,
              row,
              "failed",
              actor,
              { awaiting: null, error: JSON.stringify(error) },
              { error },
              { error },
            ),
          );
        } else {
          const approval = record
            ? record(row, tx.nowMs)
            : approvalOf(row, ctx.caller, tx.nowMs, args.note);
          events.push(
            transition(
              tx,
              row,
              "sending",
              actor,
              {
                awaiting: null,
                error: null,
                approval: JSON.stringify(approval),
              },
              { approval },
            ),
          );
          if (args.note !== undefined) {
            events.push(
              noticeDrafter(
                tx,
                row,
                ctx.caller,
                actor,
                { state: "sending", note: args.note },
                args.note,
              ),
            );
          }
        }
        return { result: view(tx.db, reread(tx.db, row.id)), events };
      },
    });
    return sendIfApproved(committed, ctx);
  }

  /** @type {Record<string, Handler>} */
  return {
    async "outbox.catalog"(args, ctx) {
      const session = ctx.caller.session
        ? /** @type {any} */ (
            deps.state.db
              .prepare("SELECT job FROM sessions WHERE id = ?")
              .get(ctx.caller.session)
          )
        : null;
      const project = await projectOf(session?.job);
      const ids = integrationIds(deps.plugins);
      if (
        args.integration !== undefined &&
        !ids.includes(`integration-${args.integration}`)
      ) {
        throw new CommandError(
          "not_found",
          `Integration ${args.integration} does not exist.`,
        );
      }
      const config = plexus();
      const actions = [];
      for (const id of ids) {
        const integration = id.slice("integration-".length);
        if (args.integration !== undefined && args.integration !== integration)
          continue;
        const plugins = /** @type {import("./plugins.js").PluginCaller} */ (
          deps.plugins
        );
        if (
          args.integration === undefined &&
          plugins.info(id).state !== "ready"
        )
          continue;
        const policy = sendPolicyFor(config, integration);
        for (const def of await actionDefs(plugins, integration)) {
          actions.push({
            integration,
            action: def.name,
            target_schema: def.target_schema,
            content_schema: def.content_schema ?? { ...DEFAULT_CONTENT_SCHEMA },
            mode: sendModeFor(config, integration, def.name, project),
            chat_approval: policy.chat_approval === true,
          });
        }
      }
      return { actions };
    },

    async "outbox.draft"(args, ctx) {
      if (args.job !== undefined && !(await findJob(deps.dataDir, args.job))) {
        throw new CommandError("not_found", `Job ${args.job} does not exist.`);
      }
      /** @type {Draft} */
      const draft = {
        action: args.action,
        target: args.target,
        content: args.content,
      };
      if (args.job !== undefined) draft.job = args.job;
      const { target, preview } = await checkDraft(
        deps.plugins,
        args.integration,
        draft,
      );
      const project = await projectOf(args.job);
      if (
        sendModeFor(plexus(), args.integration, args.action, project) === "deny"
      ) {
        throw denied(args.integration, args.action);
      }
      const sha = contentSha256({
        integration: args.integration,
        action: args.action,
        target,
        content: args.content,
      });
      const actor = actorOf(ctx);
      return ctx.write({
        actor,
        job: args.job,
        detail: args.summary,
        rows(tx) {
          const id = tx.nextId();
          tx.db
            .prepare(
              `INSERT INTO actions (id, job, integration, action, target, content, summary, state,
                 content_sha256, drafted_by, created_at, updated_at, snapshot_path)
               VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)`,
            )
            .run(
              id,
              args.job ?? null,
              args.integration,
              args.action,
              JSON.stringify(target),
              JSON.stringify(args.content),
              args.summary,
              sha,
              actor,
              tx.nowMs,
              tx.nowMs,
              snapshotPath(id, tx.nowMs),
            );
          tx.db
            .prepare(
              "INSERT INTO actions_log (action_id, at, from_state, to_state, actor, data) VALUES (?, ?, NULL, 'draft', ?, ?)",
            )
            .run(id, tx.nowMs, actor, JSON.stringify({ preview }));
          const row = reread(tx.db, id);
          return {
            result: view(tx.db, row, preview),
            events: [stateEvent(row, null, "draft", actor)],
          };
        },
      });
    },

    async "outbox.edit"(args, ctx) {
      const actor = actorOf(ctx);
      return ctx.write({
        actor,
        check(c) {
          const row = findAction(c.db, args.id);
          if (
            args.expect_rev !== undefined &&
            args.expect_rev !== String(row.rev)
          ) {
            throw new CommandError(
              "conflict",
              `Action ${row.id} changed since it was loaded.`,
              { current_rev: String(row.rev) },
            );
          }
          if (!EDITABLE.has(row.state)) throw stateConflict(row);
          return row;
        },
        async plugins(/** @type {ActionRow} */ row) {
          const draft = draftOf(row);
          if (args.target !== undefined) draft.target = args.target;
          if (args.content !== undefined) draft.content = args.content;
          const { target, preview } = await checkDraft(
            deps.plugins,
            row.integration,
            draft,
          );
          return { target, content: draft.content, preview };
        },
        rows(tx, c) {
          /** @type {ActionRow} */
          const seen = c.plan;
          const row = reread(tx.db, seen.id);
          unchanged(row, seen);
          const { target, content, preview } = c.plugins;
          const event = transition(
            tx,
            row,
            "draft",
            actor,
            {
              target: JSON.stringify(target),
              content: JSON.stringify(content),
              summary: args.summary ?? row.summary,
              content_sha256: contentSha256({
                integration: row.integration,
                action: row.action,
                target,
                content,
              }),
              policy: null,
              chat_approval: 0,
              awaiting: null,
              approval: null,
              rejection: null,
              submitted_at: null,
            },
            { preview },
          );
          return {
            result: view(tx.db, reread(tx.db, row.id), preview),
            events: [event],
          };
        },
      });
    },

    async "outbox.submit"(args, ctx) {
      const actor = actorOf(ctx);
      const committed = await ctx.write({
        actor,
        check(c) {
          const row = findAction(c.db, args.id);
          if (row.state !== "draft") throw stateConflict(row);
          return row;
        },
        async plugins(/** @type {ActionRow} */ row) {
          const draft = draftOf(row);
          await recheckDraft(deps.plugins, row.integration, draft);
          return {
            jobBranch: await isJobBranch(deps.state.db, draft),
            project: await projectOf(row.job),
          };
        },
        rows(tx, c) {
          /** @type {ActionRow} */
          const seen = c.plan;
          const row = reread(tx.db, seen.id);
          unchanged(row, seen);
          const config = plexus();
          const outlet = sendPolicyFor(config, row.integration);
          const mode = sendModeFor(
            config,
            row.integration,
            row.action,
            c.plugins.project,
          );
          if (mode === "deny") throw denied(row.integration, row.action);
          // An agent may take a direct action itself, so one it submits
          // needs no approval either.
          let policy = mode === "direct" ? "auto" : mode;
          // An auto_when rule only loosens, and only when the mode is not auto.
          const draft = draftOf(row);
          /** @type {{ rule: string | null, reason: string }[]} */
          const skipped = [];
          const rule =
            policy === "auto"
              ? null
              : autoRuleFor(
                  outlet,
                  draft,
                  tx.nowMs,
                  ownershipConditions(
                    tx.db,
                    row.integration,
                    draft,
                    c.plugins.jobBranch,
                  ),
                  { skipped, why: ownershipReasons(draft) },
                );
          if (rule) policy = "auto";
          const fixed = {
            policy,
            chat_approval: outlet.chat_approval === true ? 1 : 0,
            submitted_at: tx.nowMs,
          };
          let event;
          if (policy === "auto") {
            const approval = {
              by: "policy",
              via: "auto",
              at: tx.nowMs,
              content_sha256: row.content_sha256,
              ...(rule ? { rule: rule.name } : {}),
            };
            event = transition(
              tx,
              row,
              "sending",
              actor,
              { ...fixed, approval: JSON.stringify(approval) },
              { approval },
              { policy },
            );
          } else {
            event = transition(
              tx,
              row,
              "submitted",
              actor,
              { ...fixed, awaiting: "user" },
              skipped.length > 0 ? { auto_skipped: skipped } : {},
              { policy, awaiting: "user" },
            );
          }
          return {
            result: view(tx.db, reread(tx.db, row.id)),
            events: [event],
          };
        },
      });
      return sendIfApproved(committed, ctx);
    },

    async "outbox.discard"(args, ctx) {
      const actor = actorOf(ctx);
      return ctx.write({
        actor,
        check(c) {
          const row = findAction(c.db, args.id);
          if (!DISCARDABLE.has(row.state)) throw stateConflict(row);
          if (row.state === "failed" && ctx.caller.credential !== "user") {
            throw new CommandError(
              "forbidden",
              "Only the user may discard a failed action.",
            );
          }
          return row;
        },
        rows(tx, c) {
          /** @type {ActionRow} */
          const seen = c.plan;
          const row = reread(tx.db, seen.id);
          unchanged(row, seen);
          const event = transition(
            tx,
            row,
            "discarded",
            actor,
            { awaiting: null },
            args.reason === undefined ? {} : { note: args.reason },
          );
          return {
            result: view(tx.db, reread(tx.db, row.id)),
            events: [event],
          };
        },
      });
    },

    "outbox.approve"(args, ctx) {
      return approveAndSend(args, ctx, (db) => decidable(db, args.id, ctx));
    },

    async "outbox.approveFromChat"(args, ctx) {
      const workerRunMode = await workerRunModeOf(args.id, ctx.caller);
      const project = await projectOf(findAction(deps.state.db, args.id).job);
      const approver = (
        /** @type {import("node:sqlite").DatabaseSync} */ db,
        /** @type {ActionRow} */ row,
      ) => {
        const config = plexus();
        checkChatApprover(db, row, ctx.caller, {
          chatApproval:
            sendPolicyFor(config, row.integration).chat_approval === true,
          mode: effectiveMode(
            row.policy,
            sendModeFor(config, row.integration, row.action, project),
          ),
          words: args.words,
          workerRunMode,
        });
      };
      return approveAndSend(
        args,
        ctx,
        (db) => {
          const row = findAction(db, args.id);
          if (row.state !== "submitted") throw stateConflict(row);
          approver(db, row);
          return row;
        },
        (row, at) => chatApprovalOf(row, ctx.caller, at, args.words),
        approver,
      );
    },

    "outbox.retry"(args, ctx) {
      return approveAndSend(args, ctx, (db) => {
        const row = findAction(db, args.id);
        if (row.state !== "failed") throw stateConflict(row);
        if (ctx.caller.credential !== "user") {
          throw new CommandError(
            "forbidden",
            `Only the user may retry action ${row.id}.`,
          );
        }
        return row;
      });
    },

    async "outbox.reject"(args, ctx) {
      const actor = actorOf(ctx);
      return ctx.write({
        actor,
        check: (c) => decidable(c.db, args.id, ctx),
        rows(tx, c) {
          /** @type {ActionRow} */
          const seen = c.plan;
          const row = reread(tx.db, seen.id);
          unchanged(row, seen);
          const rejection = {
            by: "user",
            at: tx.nowMs,
            note: args.note,
          };
          const events = [
            transition(
              tx,
              row,
              "rejected",
              actor,
              {
                awaiting: null,
                rejection: JSON.stringify(rejection),
              },
              { rejection },
            ),
            noticeDrafter(
              tx,
              row,
              ctx.caller,
              actor,
              { state: "rejected", note: args.note },
              args.note,
            ),
          ];
          return { result: view(tx.db, reread(tx.db, row.id)), events };
        },
      });
    },

    "outbox.list"(args, ctx) {
      const db = deps.state.db;
      const states = args.state ?? OPEN;
      const params = [...states];
      let sql = `SELECT rowid AS rid, * FROM actions WHERE state IN (${states
        .map(() => "?")
        .join(", ")})`;
      if (args.job !== undefined) {
        sql += " AND job = ?";
        params.push(args.job);
      }
      if (args.integration !== undefined) {
        sql += " AND integration = ?";
        params.push(args.integration);
      }
      const rows = /** @type {(ActionRow & { rid: number })[]} */ (
        /** @type {unknown} */ (
          db.prepare(`${sql} ORDER BY rowid DESC`).all(...params)
        )
      );
      const page = paginate(
        "outbox.list",
        /** @type {import("../registry/paging.js").Page} */ (ctx.page),
        rows,
        (r) => [-Number(r.rid)],
      );
      return {
        items: page.items.map(({ rid: _rid, ...row }) => view(db, row)),
        next_cursor: page.next_cursor,
      };
    },

    "outbox.show"(args) {
      const db = deps.state.db;
      return view(db, findAction(db, args.id));
    },
  };
}

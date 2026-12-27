// The session registry, second part: `session.done`, `session.release`,
// `session.focus`, `session.list` (api `commands/sessions.md`, behaviour `runs-sessions.md`
// "session.done", "session.release", "Reconciliation", "Worktree removal"),
// and the reconciliation of sessions with each host's `list` (plugin
// `host.md` 2.3, 2.4, 3.2), run by `core:sessions-reconcile` and start-up R8.
//
// A session token is revoked by the session becoming `ended`: the credential
// source refuses the token of an ended session (auth.md).

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { hostName } from "../hosts/host-name.ts";
import { worktreePath } from "../hosts/worktree-path.js";
import { resolveShortId } from "../ids/index.js";
import { discardSessionDrafts } from "../outbox/approval.js";
import { findJob, loadJob, refKey } from "../records/jobs.js";
import { holderOf } from "../records/leases.js";
import { withdrawSessionPermissions } from "../records/questions.js";
import {
  now,
  RUN_RECORD_KIND,
  readRecord,
  recordText,
} from "../records/runs.js";
import { leaseOf, toSession, viewState } from "../records/sessions.js";
import { CommandError } from "../registry/errors.js";
import { paginate } from "../registry/paging.js";
import { abandoned, statusEvent } from "../runs/commands.js";
import { parseDuration } from "../time/index.js";
import {
  db,
  endRows,
  pluginError,
  runOf,
  sessionId,
  stateEvent,
  tz,
  view,
} from "./commands.js";

/**
 * @typedef {import("./commands.js").SessionsDeps & { log?: (message: string, error: unknown) => void }} Deps
 * @typedef {import("../server/handlers.js").Handler} Handler
 * @typedef {import("../store/state/index.js").WriteTransaction} WriteTransaction
 * @typedef {import("../write/index.js").WriteCommand} WriteCommand
 * @typedef {{ run: (cmd: WriteCommand) => Promise<unknown> }} WritePath
 */

const ENTRY = "core:sessions-reconcile";

/** Run statuses that have a report. */
const REPORTED = new Set(["done", "partial", "failed"]);

/**
 * @param {Deps} deps
 * @param {string} id
 * @returns {Record<string, any>}
 */
const rowOf = (deps, id) =>
  /** @type {any} */ (
    db(deps).prepare("SELECT * FROM sessions WHERE id = ?").get(id)
  );

/** @param {Record<string, any>} row */
const refOf = (row) => (row.host_ref ? JSON.parse(row.host_ref) : null);

/**
 * Inserts a message; returns its `message.created` event input.
 * @param {WriteTransaction} tx
 * @param {{ mailbox: string, kind: string, from: string, actor: string, row: Record<string, any>, body: string, data?: Record<string, unknown> }} m
 */
export function message(tx, m) {
  const id = tx.nextId();
  tx.db
    .prepare(
      `INSERT INTO messages (id, mailbox, kind, from_actor, job, run, session, body, data, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      m.mailbox,
      m.kind,
      m.from,
      m.row.job ?? null,
      m.row.run ?? null,
      m.row.id,
      m.body,
      JSON.stringify(m.data ?? {}),
      tx.nowMs,
    );
  return {
    type: "message.created",
    actor: m.actor,
    job: m.row.job ?? null,
    data: { message_id: id, mailbox: m.mailbox, kind: m.kind },
  };
}

/**
 * The write that ends a session: `ended` with `reason`, leases freed (the
 * token is refused from then on), a worker run still `running` abandoned,
 * its drafts discarded, its open permission items withdrawn, and a removed
 * worktree's `removed_at`.
 * @param {Deps} deps
 * @param {Record<string, any>} row
 * @param {string} reason
 * @param {string} actor
 * @param {string | null} [removed] The worktree path removed, if any.
 */
async function endSpec(deps, row, reason, actor, removed = null) {
  const place =
    row.role === "worker" && row.job && row.run
      ? (await runOf(deps, row.job, row.run)).place
      : null;
  /** @type {import("../records/runs.js").RunRecord | null} */
  let moved = null;
  return {
    actor,
    job: row.job ?? undefined,
    async check(/** @type {any} */ c) {
      const current = /** @type {any} */ (
        c.db.prepare("SELECT state FROM sessions WHERE id = ?").get(row.id)
      );
      if (current?.state !== row.state) {
        throw new CommandError(
          "conflict",
          `Session ${row.id} is ${current?.state}, not ${row.state}.`,
        );
      }
      return place ? await readRecord(deps.store, place) : null;
    },
    async documents(/** @type {any} */ docs, /** @type {any} */ c) {
      const record = c.plan;
      if (!place || record?.status !== "running" || record.session !== row.id) {
        return;
      }
      moved = abandoned(record, now(deps.clock, tz(deps)));
      await docs.write(place.record, recordText(moved), RUN_RECORD_KIND);
    },
    rows(/** @type {WriteTransaction} */ tx) {
      /** @type {any[]} */
      const events = [
        endRows(deps, tx, row, reason, actor),
        ...discardSessionDrafts(tx, row.id),
        ...withdrawSessionPermissions(tx, row.id),
      ];
      if (moved) events.push(statusEvent(moved, "running", actor));
      if (removed) {
        tx.db
          .prepare("UPDATE worktrees SET removed_at = ? WHERE path = ?")
          .run(deps.clock.nowMs(), removed);
      }
      return { events };
    },
  };
}

/**
 * Runs git; resolves with stdout, or null when git fails.
 * @param {string} cwd
 * @param {string[]} args
 * @returns {Promise<string | null>}
 */
function git(cwd, args) {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, windowsHide: true }, (err, stdout) =>
      resolve(err ? null : String(stdout)),
    );
  });
}

/** @param {string} p */
function realPath(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
}

/**
 * True when the job's card has a `pr` ref that is merged and is for the
 * worktree's branch (W4), as the integration's cached `detail` says. A ref
 * whose integration does not name the branch counts for any branch.
 * @param {Deps} deps
 * @param {string} job
 * @param {string} branch
 */
async function prMerged(deps, job, branch) {
  const place = await findJob(deps.dataDir, job);
  const card = place
    ? await loadJob({ ...deps, plugins: undefined }, place).catch(() => null)
    : null;
  const cached = db(deps).prepare("SELECT detail FROM ref_cache WHERE key = ?");
  return (card?.front.refs ?? []).some((/** @type {any} */ r) => {
    if (r.kind !== "pr") return false;
    const row = /** @type {any} */ (cached.get(refKey(r)));
    const detail = row?.detail ? JSON.parse(row.detail) : {};
    if (detail.merged !== true) return false;
    return !detail.branch || detail.branch === branch;
  });
}

/**
 * True when the `pr.create` action Plexus sent for the worktree's branch
 * names a pull request that is now merged (W4, squash and rebase merges). The
 * action must be from the worktree's job and sent after the worktree was
 * created; the newest such action decides. The integration is asked for the
 * state; a merged pull request is `closed` with `state_label` `merged`.
 * @param {Deps} deps
 * @param {Record<string, any>} wt A `worktrees` row.
 */
async function prCreatedMerged(deps, wt) {
  const rows = /** @type {any[]} */ (
    db(deps)
      .prepare(
        `SELECT integration, target, result FROM actions
         WHERE action = 'pr.create' AND state = 'sent' AND job = ?
           AND sent_at >= ? AND result IS NOT NULL
         ORDER BY sent_at DESC, id DESC`,
      )
      .all(wt.created_by_job, wt.created_at)
  );
  for (const r of rows) {
    const id = JSON.parse(r.result)?.external_id;
    if (JSON.parse(r.target)?.head !== wt.branch) continue;
    if (typeof id !== "string" || !/^[^#\s]+#[1-9][0-9]*$/.test(id))
      return false;
    let res;
    try {
      res = await deps.plugins.call(
        `integration-${r.integration}`,
        "refs.get",
        {
          refs: [{ system: r.integration, kind: "pr", id }],
        },
      );
    } catch {
      return false;
    }
    const item = res?.ok === true ? res.items?.[0] : null;
    return item?.ok === true && item.state_label === "merged";
  }
  return false;
}

/**
 * Checks W2 to W4 for a `worktrees` row (W1 holds because the row exists).
 * @param {Deps} deps
 * @param {Record<string, any>} wt
 * @param {string} target The worktree folder a session recorded.
 * @returns {Promise<string[]>} The failed checks.
 */
async function worktreeFailures(deps, wt, target) {
  const failed = [];
  const real = realPath(target);
  if (real === null || real !== realPath(wt.path)) failed.push("W2");
  const status = await git(wt.path, ["status", "--porcelain"]);
  if (status === null || status.trim() !== "") failed.push("W3");
  const merged =
    (wt.base &&
      (await git(wt.repo, [
        "merge-base",
        "--is-ancestor",
        wt.branch,
        wt.base,
      ])) !== null) ||
    (await prMerged(deps, wt.created_by_job, wt.branch)) ||
    (await prCreatedMerged(deps, wt));
  if (!merged) failed.push("W4");
  return failed;
}

/**
 * `remove` only when checks W1 to W4 pass; else `keep` with the failures.
 * @param {Deps} deps
 * @param {Record<string, any>} row
 */
async function worktreeChoice(deps, row) {
  const target = refOf(row)?.worktree ?? row.cwd;
  const find = db(deps).prepare(
    "SELECT * FROM worktrees WHERE path = ? AND removed_at IS NULL",
  );
  const wt = target
    ? /** @type {any} */ (
        find.get(worktreePath(target)) ?? find.get(path.resolve(target))
      )
    : undefined;
  if (!wt) return { worktree: "keep", failed: ["W1"], path: null };
  const failed = await worktreeFailures(deps, wt, target);
  return failed.length === 0
    ? { worktree: "remove", failed, path: /** @type {string} */ (wt.path) }
    : { worktree: "keep", failed, path: null };
}

/**
 * Deletes the branch of a removed worktree: Plexus created it, as the host
 * refuses a `new_worktree` whose branch exists. `-d` keeps an unmerged
 * branch; a failure is only logged.
 * @param {Deps} deps
 * @param {string} removed The worktree row path.
 */
async function deleteBranch(deps, removed) {
  const wt = /** @type {any} */ (
    db(deps).prepare("SELECT * FROM worktrees WHERE path = ?").get(removed)
  );
  if (!wt) return;
  if ((await git(wt.repo, ["branch", "-d", wt.branch])) === null) {
    deps.log?.(
      `session.release: branch ${wt.branch} of ${wt.repo} kept; git branch -d failed`,
      null,
    );
  }
}

/**
 * The `session.done` result: the session, with a `warning` when its own box
 * holds messages after the acknowledged position (the same position
 * `mail.read` marks as unread).
 * @param {Deps} deps
 * @param {string} id
 */
function doneView(deps, id) {
  const session = view(deps, id);
  const n = Number(
    /** @type {any} */ (
      db(deps)
        .prepare(
          `SELECT COUNT(*) AS n FROM messages
           WHERE mailbox = ? AND seq > COALESCE((SELECT acked_seq FROM acks WHERE mailbox = ?), 0)`,
        )
        .get(`session:${id}`, `session:${id}`)
    ).n,
  );
  if (n === 0) return session;
  return {
    ...session,
    warning: `Session ${id} has ${n} unread ${n === 1 ? "message" : "messages"} in session:${id}. Read and acknowledge ${n === 1 ? "it" : "them"} (mail.read, mail.ack); the session stays live until released.`,
  };
}

/**
 * @param {Deps} deps
 * @returns {Handler}
 */
function sessionDone(deps) {
  return async (args, ctx) => {
    const caller = ctx.caller;
    const input = args.session ?? caller.session;
    if (!input) {
      throw new CommandError("not_found", "No session is named.");
    }
    const id = sessionId(deps, input);
    if (caller.credential !== "user" && caller.session !== id) {
      throw new CommandError(
        "forbidden",
        `An agent may report only its own session done, not ${id}.`,
      );
    }
    const row = rowOf(deps, id);
    if (row.state === "ended" || row.state === "lost") {
      throw new CommandError("conflict", `Session ${id} is ${row.state}.`);
    }
    if (row.done_at !== null) return doneView(deps, id);
    let result = null;
    if (row.role === "worker") {
      const { record } = await runOf(deps, row.job, row.run);
      if (!REPORTED.has(record.status)) {
        throw new CommandError(
          "conflict",
          `Run ${row.run} of job ${row.job} has no report yet.`,
        );
      }
      result = record.status;
    }
    const actor = /** @type {string} */ (ctx.actor);
    const from = caller.credential === "user" ? "user" : `session:${id}`;
    await ctx.write({
      job: row.job ?? undefined,
      check(c) {
        const current = /** @type {any} */ (
          c.db.prepare("SELECT done_at FROM sessions WHERE id = ?").get(id)
        );
        if (current.done_at !== null) {
          throw new CommandError("conflict", `Session ${id} is already done.`);
        }
      },
      rows(tx) {
        tx.db
          .prepare(
            "UPDATE sessions SET done_at = ?, rev = rev + 1 WHERE id = ?",
          )
          .run(tx.nowMs, id);
        const msg =
          row.role === "worker"
            ? message(tx, {
                mailbox: row.report_to,
                kind: "worker_done",
                from,
                actor,
                row,
                body: `Run ${row.run} of job ${row.job} is ${result}.`,
                data: { job: row.job, run: row.run, result },
              })
            : message(tx, {
                mailbox: row.report_to,
                kind: "notice",
                from,
                actor,
                row,
                body: `Session ${row.name} (${row.role}) is done.`,
              });
        return {
          events: [
            {
              type: "session.done",
              actor,
              job: row.job ?? null,
              run: row.run ?? null,
              session: id,
              data: row.run ? { run: row.run } : {},
            },
            msg,
          ],
        };
      },
    });
    return doneView(deps, id);
  };
}

/**
 * @param {Deps} deps
 * @returns {Handler}
 */
function sessionRelease(deps) {
  return async (args, ctx) => {
    const id = sessionId(deps, args.session);
    const row = rowOf(deps, id);
    const caller = ctx.caller;
    if (caller.credential !== "user") {
      const holder = holderOf(db(deps), "orchestrator");
      const me = caller.session;
      if (
        me === undefined ||
        (me !== id && me !== row.parent && me !== holder)
      ) {
        throw new CommandError(
          "forbidden",
          `Only the user, session ${id} itself, its parent or the orchestrator may release it.`,
        );
      }
    }
    if (row.state === "ended") return view(deps, id);
    const choice = await worktreeChoice(deps, row);
    if (choice.failed.length > 0 && (refOf(row)?.worktree ?? row.cwd)) {
      deps.log?.(
        `session.release ${id}: worktree kept; failed ${choice.failed.join(", ")}`,
        null,
      );
    }
    const ref = refOf(row);
    // removed_at is set only when the host removed the worktree.
    let removed = null;
    if (ref?.id !== undefined) {
      /** @type {Record<string, any>} */
      let res;
      try {
        res = await deps.plugins.call(row.host, "release", {
          ref,
          children: args.children ?? "keep",
          worktree: choice.worktree,
        });
      } catch (err) {
        throw new CommandError(
          "unavailable",
          `${row.host} release failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      // Already gone from the host, or a host that cannot close sessions:
      // the user closes it there.
      if (
        res?.ok !== true &&
        res?.code !== "not_found" &&
        res?.code !== "unsupported"
      ) {
        throw pluginError(row.host, "release", res ?? {});
      }
      if (res?.ok === true) removed = choice.path;
    }
    await ctx.write(
      await endSpec(
        deps,
        row,
        "released",
        /** @type {string} */ (ctx.actor),
        removed,
      ),
    );
    if (removed) await deleteBranch(deps, removed);
    return view(deps, id);
  };
}

/**
 * `session.focus`: opens the session in its host, as near as the host can
 * get. A host that cannot, or fails, still gives the user something to do:
 * `focused` is `none` and `hint` says where the session is. The user, or the
 * orchestrator, may call it.
 * @param {Deps} deps
 * @returns {Handler}
 */
function sessionFocus(deps) {
  return async (args, ctx) => {
    const id = sessionId(deps, args.session);
    const row = rowOf(deps, id);
    if (ctx.caller.credential !== "user") {
      const me = ctx.caller.session;
      if (me === undefined || me !== holderOf(db(deps), "orchestrator")) {
        throw new CommandError(
          "forbidden",
          "Only the user or the orchestrator may focus a session.",
        );
      }
    }
    if (row.state === "ended") {
      throw new CommandError("not_found", `Session ${id} has ended.`);
    }
    const stored = refOf(row);
    // A session placed in a folder has no worktree in its ref; its cwd is the folder.
    const ref =
      stored && !stored.worktree && row.cwd
        ? { ...stored, worktree: row.cwd }
        : stored;
    /** @param {string} method @param {Record<string, unknown>} params */
    const ask = async (method, params) => {
      try {
        return await deps.plugins.call(row.host, method, params);
      } catch (err) {
        return {
          ok: false,
          code: "unavailable",
          reason: err instanceof Error ? err.message : String(err),
        };
      }
    };
    const described = await ask("describe", {
      protocol: 1,
      plexus_version: deps.plexusVersion ?? "0.0.0",
    });
    const host = hostName(row.host, described);
    const res =
      ref?.id === undefined
        ? { ok: false, code: "not_found" }
        : await ask("focus", { ref });
    if (res.ok === true) {
      return {
        session: id,
        host,
        focused: res.focused,
        hint: res.hint ?? null,
        command: res.command ?? null,
        ...(res.link ? { link: res.link } : {}),
      };
    }
    // No reason for a host that simply has no such operation.
    const why =
      res.reason && res.code !== "unsupported" ? ` (${res.reason})` : "";
    const where = ref?.worktree ? `, in ${ref.worktree}` : "";
    return {
      session: id,
      host,
      focused: "none",
      hint: `Open ${row.name} in ${host}${where}.${why}`,
      command: null,
    };
  };
}

/**
 * @param {Deps} deps
 * @returns {Handler}
 */
function sessionList(deps) {
  return (args, ctx) => {
    const d = db(deps);
    let rows = /** @type {any[]} */ (
      d
        .prepare(
          "SELECT rowid AS row_no, * FROM sessions ORDER BY created_at DESC, rowid DESC",
        )
        .all()
    );
    if (args.id) {
      const ids = rows.map((r) => r.id);
      const wanted = new Set(
        args.id.map((/** @type {string} */ i) => resolveShortId(i, ids)),
      );
      rows = rows.filter((r) => wanted.has(r.id));
    }
    if (args.state) {
      rows = rows.filter((r) => args.state.includes(viewState(r)));
    }
    if (args.role) rows = rows.filter((r) => r.role === args.role);
    if (args.job) rows = rows.filter((r) => r.job === args.job);
    if (args.lease !== undefined) {
      rows = rows.filter((r) => (leaseOf(d, r.id) !== null) === args.lease);
    }
    const page = paginate(
      "session.list",
      /** @type {import("../registry/paging.js").Page} */ (ctx.page),
      rows,
      (r) => [-r.created_at, -r.row_no],
    );
    const options = { timezone: tz(deps), nowMs: deps.clock.nowMs() };
    return {
      items: page.items.map((r) => toSession(d, r, options)),
      next_cursor: page.next_cursor,
    };
  };
}

/** The commands this file answers. */
export const LIFECYCLE_COMMANDS = Object.freeze([
  "session.done",
  "session.release",
  "session.focus",
  "session.list",
]);

/**
 * @param {Deps} deps
 * @returns {Record<string, Handler>}
 */
export function createLifecycleCommands(deps) {
  return {
    "session.done": sessionDone(deps),
    "session.release": sessionRelease(deps),
    "session.focus": sessionFocus(deps),
    "session.list": sessionList(deps),
  };
}

/**
 * Reconciliation with each host's `list` (behaviour "Reconciliation", host
 * 3.2). A `live` session absent from two results in a row, or `exited` in
 * one, becomes `lost` with a notice to `report_to`; one that called
 * `session.done` is `ended` (`exited`) at once with no notice. A `lost`
 * session in a result is `live` again; one lost for longer than
 * `sessions.lost_after` is `ended` (`lost`). A host whose `list` fails or is
 * unsupported changes nothing. Miss counts are kept in memory.
 * @param {Deps} deps
 */
export function createSessionReconciler(deps) {
  /** @type {Map<string, number>} */
  const misses = new Map();

  /**
   * One rows-only write of a state change and its events.
   * @param {WritePath} writePath
   * @param {string} actor
   * @param {Record<string, any>} row
   * @param {(tx: WriteTransaction) => any[]} rows
   */
  const change = (writePath, actor, row, rows) =>
    writePath.run({
      command: ENTRY,
      schedule: ENTRY,
      actor,
      job: row.job ?? undefined,
      rows: (tx) => ({ events: rows(tx) }),
    });

  /**
   * @param {WritePath} writePath
   * @param {string} [actor]
   */
  async function reconcile(writePath, actor = `schedule:${ENTRY}`) {
    const d = db(deps);
    const lostAfter = parseDuration(
      deps.settings?.().sessions?.lost_after ?? "24h",
    );
    const hosts = /** @type {any[]} */ (
      d
        .prepare(
          "SELECT DISTINCT host FROM sessions WHERE state IN ('live', 'lost')",
        )
        .all()
    ).map((r) => r.host);
    for (const host of hosts) {
      let res;
      try {
        res = await deps.plugins.call(host, "list", {});
      } catch {
        continue;
      }
      if (res?.ok !== true || !Array.isArray(res.sessions)) continue;
      /** @type {Map<string, string>} */
      const listed = new Map(
        res.sessions.map((/** @type {any} */ s) => [
          String(s.ref?.id),
          String(s.liveness),
        ]),
      );
      const rows = /** @type {any[]} */ (
        d
          .prepare(
            "SELECT * FROM sessions WHERE host = ? AND state IN ('live', 'lost')",
          )
          .all(host)
      );
      for (const row of rows) {
        const refId = refOf(row)?.id;
        if (refId === undefined) continue;
        const liveness = listed.get(String(refId));
        const present = liveness !== undefined && liveness !== "exited";
        try {
          await step(writePath, actor, row, present, liveness, lostAfter);
        } catch (err) {
          deps.log?.(
            `${ENTRY}: session ${row.id}: ${err instanceof Error ? err.message : String(err)}`,
            err,
          );
        }
      }
    }
  }

  /**
   * @param {WritePath} writePath
   * @param {string} actor
   * @param {Record<string, any>} row
   * @param {boolean} present
   * @param {string | undefined} liveness
   * @param {number} lostAfter
   */
  async function step(writePath, actor, row, present, liveness, lostAfter) {
    const at = deps.clock.nowMs();
    if (present) {
      misses.delete(row.id);
      if (row.state === "live") {
        await deps.state.writeTransaction((tx) => {
          tx.db
            .prepare("UPDATE sessions SET last_seen_at = ? WHERE id = ?")
            .run(at, row.id);
        });
        return;
      }
      await change(writePath, actor, row, (tx) => {
        tx.db
          .prepare(
            "UPDATE sessions SET state = 'live', last_seen_at = ?, rev = rev + 1 WHERE id = ?",
          )
          .run(at, row.id);
        return [stateEvent(row, "lost", "live", actor)];
      });
      return;
    }
    if (row.state === "lost") {
      const since = row.last_seen_at ?? row.started_at ?? row.created_at;
      if (since <= at - lostAfter) {
        await writePath.run({
          command: ENTRY,
          schedule: ENTRY,
          ...(await endSpec(deps, row, "lost", actor)),
        });
      }
      return;
    }
    if (row.done_at !== null) {
      misses.delete(row.id);
      await writePath.run({
        command: ENTRY,
        schedule: ENTRY,
        ...(await endSpec(deps, row, "exited", actor)),
      });
      return;
    }
    const n = liveness === "exited" ? 2 : (misses.get(row.id) ?? 0) + 1;
    misses.set(row.id, n);
    if (n < 2) return;
    misses.delete(row.id);
    if (row.role === "quick") {
      // The user closed it: nothing waits on it, so nobody is told.
      await writePath.run({
        command: ENTRY,
        schedule: ENTRY,
        ...(await endSpec(deps, row, "exited", actor)),
      });
      return;
    }
    await change(writePath, actor, row, (tx) => {
      tx.db
        .prepare(
          "UPDATE sessions SET state = 'lost', rev = rev + 1 WHERE id = ?",
        )
        .run(row.id);
      return [
        stateEvent(row, "live", "lost", actor),
        message(tx, {
          mailbox: row.report_to,
          kind: "notice",
          from: "server",
          actor,
          row,
          body: `Session ${row.name} (${row.role}) is lost: its host no longer lists it.`,
        }),
      ];
    });
  }

  return {
    reconcile,
    /** The `core:sessions-reconcile` scheduler job. */
    job: (/** @type {{ writePath: WritePath }} */ run) =>
      reconcile(run.writePath),
    /** The server's `recovery.reconcile` hook (R8). */
    hook: (/** @type {{ writePath: WritePath }} */ ctx) =>
      reconcile(ctx.writePath, "server"),
  };
}

const SWEEP_ENTRY = "core:worktree-sweep";

/**
 * The worktree sweep (behaviour "Worktree sweep"): removes the worktree of a
 * session that has ended, once W1 to W4 pass. A worktree that any session
 * not ended (`starting`, `live`, `lost`) uses, or that no session records, is
 * left alone. The host is told to release the ended session again with
 * `worktree: remove`; a host that refuses leaves the row and is tried again at
 * the next run.
 * @param {Deps} deps
 */
export function createWorktreeSweep(deps) {
  /** @param {WritePath} writePath */
  async function sweep(writePath) {
    const d = db(deps);
    const worktrees = /** @type {any[]} */ (
      d.prepare("SELECT * FROM worktrees WHERE removed_at IS NULL").all()
    );
    if (worktrees.length === 0) return;
    const sessions = /** @type {any[]} */ (
      d
        .prepare("SELECT * FROM sessions ORDER BY created_at DESC, rowid DESC")
        .all()
    ).map((row) => {
      const ref = refOf(row);
      const target = ref?.worktree ?? row.cwd;
      // The row stores the real path, else the absolute path (as release does).
      const keys = target ? [worktreePath(target), path.resolve(target)] : [];
      return { row, ref, target, keys };
    });
    for (const wt of worktrees) {
      const mine = sessions.filter((s) => s.keys.includes(wt.path));
      if (mine.length === 0 || mine.some((s) => s.row.state !== "ended")) {
        continue;
      }
      const last = mine.find((s) => s.ref?.id !== undefined);
      if (!last) continue;
      try {
        const failed = await worktreeFailures(deps, wt, last.target);
        if (failed.length > 0) continue;
        const res = await deps.plugins.call(last.row.host, "release", {
          ref: last.ref,
          children: "keep",
          worktree: "remove",
        });
        if (res?.ok !== true) {
          deps.log?.(
            `${SWEEP_ENTRY}: worktree ${wt.path} kept; ${last.row.host} release answered ${res?.code ?? "failed"}`,
            null,
          );
          continue;
        }
        await writePath.run({
          command: SWEEP_ENTRY,
          schedule: SWEEP_ENTRY,
          actor: `schedule:${SWEEP_ENTRY}`,
          rows: (/** @type {WriteTransaction} */ tx) => {
            tx.db
              .prepare("UPDATE worktrees SET removed_at = ? WHERE path = ?")
              .run(deps.clock.nowMs(), wt.path);
            return { events: [] };
          },
        });
        await deleteBranch(deps, wt.path);
      } catch (err) {
        deps.log?.(
          `${SWEEP_ENTRY}: worktree ${wt.path}: ${err instanceof Error ? err.message : String(err)}`,
          err,
        );
      }
    }
  }

  return {
    sweep,
    /** The `core:worktree-sweep` scheduler job. */
    job: (/** @type {{ writePath: WritePath }} */ run) => sweep(run.writePath),
  };
}

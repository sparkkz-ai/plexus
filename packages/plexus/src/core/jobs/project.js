// Project refresh and the In flight list (project-tracking design 4.3, 4.4):
// `project.refresh` runs the project's tracker watch, refreshes its refs and
// asks a live project orchestrator to refresh the In flight items; `inFlightOf`
// builds `job.show`'s `in_flight` from the project's open jobs, `watch_cache`
// and the card's `In flight` section.

import { buildJobCard } from "../cards/index.js";
import {
  findJob,
  jobStats,
  loadJob,
  loadJobs,
  logOf,
  refKey,
  timezoneOf,
  updatedOf,
} from "../records/jobs.js";
import { liveHolder } from "../records/leases.js";
import { openQuestions, permissionOf } from "../records/questions.js";
import { CommandError } from "../registry/errors.js";
import { isoWithOffset } from "../time/index.js";
import { openActions } from "./board.js";
import { byRank } from "./rank.js";
import { call, readyIntegration } from "./refs.js";

/**
 * @typedef {import("../records/jobs.js").JobsDeps} JobsDeps
 * @typedef {import("../records/jobs.js").LoadedJob} LoadedJob
 * @typedef {import("../server/handlers.js").Handler} Handler
 *
 * @typedef {object} ProjectLinks The commands `project.refresh` calls.
 * @property {Handler} refGet The server's `ref.get`.
 * @property {Handler} sendMail The server's `mail.send` (it wakes the recipient).
 */

/** The request the project orchestrator receives on a refresh. */
const refreshRequest = (/** @type {string} */ project) =>
  `Refresh the In flight items for project ${project}: re-check each task and rewrite the In flight section.`;

/** `meta` key holding the result of a project's last successful watch. */
const metaKey = (/** @type {string} */ project) => `watch:${project}`;

/**
 * Runs the project's watch and stores the result.
 * @param {JobsDeps} deps
 * @param {LoadedJob} project
 * @returns {Promise<{ status: "ok" | "none" | "failed", count: number, complete: boolean | null, error: string | null }>}
 */
async function runWatch(deps, project) {
  const watch = project.front.fields?.watch;
  /** @type {Record<string, unknown> | null} */
  let params = null;
  if (watch) {
    const primary = (project.front.refs ?? []).find(
      (/** @type {any} */ r) => r.role === "primary",
    );
    if (watch.query) params = { watch: { query: watch.query } };
    else if (primary && primary.system === watch.system) {
      params = {
        watch: {
          children_of: {
            system: primary.system,
            kind: primary.kind,
            id: primary.id,
          },
        },
      };
    }
  }
  const failed = (/** @type {string} */ error) => ({
    status: /** @type {const} */ ("failed"),
    count: 0,
    complete: null,
    error,
  });
  /** @type {any[]} */
  let items = [];
  let complete = true;
  if (params) {
    const plugin = readyIntegration(deps, watch.system);
    if (!plugin) return failed(`no ready integration ${watch.system}`);
    if (deps.plugins?.capabilities?.(plugin).watch === false) {
      return failed(`integration ${watch.system} cannot watch`);
    }
    const res = await call(deps, plugin, "refs.watch", params);
    if (!res.ok) return failed(String(res.code ?? "failed"));
    items = Array.isArray(res.items) ? res.items : [];
    complete = res.complete !== false;
  }
  const now = deps.clock.nowMs();
  /** @type {Map<string, Record<string, unknown>>} */
  const rows = new Map();
  for (const item of items) {
    if (!item?.ref || item.ok === false) continue;
    const { ok: _ok, ...info } = item;
    rows.set(refKey(item.ref), info);
  }
  await deps.state.writeTransaction((tx) => {
    const db = tx.db;
    db.prepare("DELETE FROM watch_cache WHERE project = ?").run(project.id);
    const put = db.prepare(
      "INSERT INTO watch_cache (project, ref, info, seen_at) VALUES (?, ?, ?, ?)",
    );
    for (const [ref, info] of rows) {
      put.run(project.id, ref, JSON.stringify(info), now);
    }
    if (params) {
      db.prepare(
        "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      ).run(metaKey(project.id), JSON.stringify({ at: now, complete }));
    } else {
      db.prepare("DELETE FROM meta WHERE key = ?").run(metaKey(project.id));
    }
  });
  return params
    ? { status: "ok", count: rows.size, complete, error: null }
    : { status: "none", count: 0, complete: null, error: null };
}

/**
 * @param {JobsDeps} deps
 * @param {ProjectLinks} links
 * @returns {Handler}
 */
function projectRefresh(deps, links) {
  return async (args, ctx) => {
    const place = await findJob(deps.dataDir, args.job);
    const project = place && (await loadJob(deps, place));
    if (!project) {
      throw new CommandError("not_found", `Job ${args.job} does not exist.`);
    }
    if (project.front.type !== "project") {
      throw new CommandError("invalid", `Job ${args.job} is not a project.`, {
        errors: [{ path: "/job", message: "not a job of type project" }],
      });
    }

    /** @type {Awaited<ReturnType<typeof runWatch>>} */
    let watch;
    try {
      watch = await runWatch(deps, project);
    } catch (err) {
      logOf(deps, `project.refresh: watch of ${args.job} failed`, err);
      watch = {
        status: "failed",
        count: 0,
        complete: null,
        error: err instanceof Error ? err.message : "failed",
      };
    }

    let refsRefreshed = 0;
    const refs = (project.front.refs ?? []).map((/** @type {any} */ r) => ({
      system: r.system,
      kind: r.kind,
      id: r.id,
      role: r.role,
    }));
    if (refs.length > 0) {
      try {
        const got = /** @type {any} */ (
          await links.refGet({ refs, refresh: true }, ctx)
        );
        refsRefreshed = (got.items ?? []).filter(
          (/** @type {any} */ i) => !i.error,
        ).length;
      } catch (err) {
        logOf(deps, `project.refresh: refs of ${args.job} failed`, err);
      }
    }

    // Only the user asks the orchestrator (mail.send, kind request).
    /** @type {string | null} */
    let request = null;
    if (
      args.ask !== false &&
      ctx.caller.credential === "user" &&
      liveHolder(deps.state.db, `job_orchestrator:${args.job}`)
    ) {
      const sent = /** @type {any} */ (
        await links.sendMail(
          {
            to: `role:job_orchestrator:${args.job}`,
            kind: "request",
            subject: `job:${args.job}`,
            body: refreshRequest(args.job),
            job: args.job,
          },
          ctx,
        )
      );
      request = sent.id;
    }

    return {
      job: args.job,
      refreshed: isoWithOffset(deps.clock.nowMs(), timezoneOf(deps)),
      watch,
      refs: refsRefreshed,
      request,
    };
  };
}

/**
 * The ids of the jobs with a question or permission request open.
 * @param {JobsDeps} deps
 * @returns {Set<string>}
 */
function jobsWithQuestions(deps) {
  const db = deps.state.db;
  /** @type {Set<string>} */
  const out = new Set();
  for (const m of openQuestions(db)) {
    if (m.job) out.add(String(m.job));
    const about = permissionOf(m);
    if (about?.session) {
      const s = /** @type {any} */ (
        db.prepare("SELECT job FROM sessions WHERE id = ?").get(about.session)
      );
      if (s?.job) out.add(String(s.job));
    }
  }
  return out;
}

/**
 * Registry `Job.in_flight` of a project (design 4.4).
 * @param {JobsDeps} deps
 * @param {LoadedJob} project
 */
export async function inFlightOf(deps, project) {
  const tz = timezoneOf(deps);
  const all = await loadJobs(deps);
  const open = all.filter((j) => j.front.status !== "done");
  const actions = openActions(deps);
  const { pending, lastEvent } = jobStats(deps);
  const asking = jobsWithQuestions(deps);

  const jobs = open
    .filter((j) => j.front.project === project.id)
    .sort((a, b) =>
      byRank(
        { id: a.id, rank: String(a.front.rank) },
        { id: b.id, rank: String(b.front.rank) },
      ),
    )
    .map((j) => {
      const card = buildJobCard(
        {
          id: j.id,
          document: j.doc,
          rev: j.rev,
          updated: updatedOf(deps, j, lastEvent.get(j.id)),
          pending: pending.get(j.id) ?? 0,
        },
        { actions },
      );
      return {
        id: j.id,
        title: card.title,
        status: card.status,
        waiting_on: card.waiting_on,
        line: card.tile,
        needs_you: card.attention !== null || card.pending || asking.has(j.id),
      };
    });

  const jobRefs = new Set(
    open.flatMap((j) =>
      (j.front.refs ?? []).map((/** @type {any} */ r) => refKey(r)),
    ),
  );
  const watched = deps.state.db
    .prepare(
      "SELECT ref, info, seen_at FROM watch_cache WHERE project = ? ORDER BY rowid",
    )
    .all(project.id)
    .filter((row) => !jobRefs.has(String(row.ref)))
    .map((row) => {
      const info = JSON.parse(String(row.info));
      return {
        ref: {
          system: info.ref.system,
          kind: info.ref.kind,
          id: info.ref.id,
        },
        title: info.title ?? null,
        state: info.state ?? null,
        state_label: info.state_label ?? null,
        url: info.url ?? null,
        assignee: info.assignee ?? null,
        blocked: info.blocked === true,
        seen: isoWithOffset(Number(row.seen_at), tz),
      };
    });

  const stored = /** @type {any} */ (
    deps.state.db
      .prepare("SELECT value FROM meta WHERE key = ?")
      .get(metaKey(project.id))
  );
  const last = stored ? JSON.parse(String(stored.value)) : null;
  const section = project.doc.sections.find((s) => s.name === "In flight");

  return {
    jobs,
    watched,
    watch: {
      refreshed: last ? isoWithOffset(Number(last.at), tz) : null,
      complete: last ? last.complete !== false : null,
    },
    items: section?.body ?? "",
  };
}

/**
 * @param {JobsDeps} deps
 * @param {ProjectLinks} links
 * @returns {Record<string, Handler>}
 */
export function createProjectCommands(deps, links) {
  return { "project.refresh": projectRefresh(deps, links) };
}

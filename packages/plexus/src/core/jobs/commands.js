// The job commands of RG-5a: `job.create`, `job.list`, `job.show` and
// `job.move` (api `commands/jobs.md`, behaviour `jobs.md`).

import fs from "node:fs/promises";
import path from "node:path";
import { STATUS_COLUMNS } from "../cards/index.js";
import {
  CARD_KIND,
  coreJobTypes,
  fileNames,
  findJob,
  jobStats,
  jobView,
  kindOptionsOf,
  livePlace,
  loadJob,
  loadJobs,
  settingsOf,
  summarise,
  summaryOf,
  timezoneOf,
  updatedOf,
} from "../records/jobs.js";
import { CommandError } from "../registry/errors.js";
import { paginate } from "../registry/paging.js";
import { compileCustomSchema } from "../schemas/index.js";
import { isoWithOffset } from "../time/index.js";
import { dataPath } from "./archive.js";
import {
  applyType,
  archivedConflict,
  checkProject,
  checkProjectType,
  planType,
  typeLogEvent,
} from "./edit.js";
import { inFlightOf } from "./project.js";
import { byRank, placeAt } from "./rank.js";

/**
 * @typedef {import("../records/jobs.js").JobsDeps} JobsDeps
 * @typedef {import("../records/jobs.js").LoadedJob} LoadedJob
 * @typedef {import("./rank.js").Placement} Placement
 * @typedef {import("../server/handlers.js").Handler} Handler
 * @typedef {import("../server/handlers.js").HandlerContext} HandlerContext
 * @typedef {import("../write/index.js").DocumentWriter} DocumentWriter
 */

const STATUS_ORDER = STATUS_COLUMNS.map((c) => c.id);

/** @param {string[]} labels */
function sortedLabels(labels) {
  return [...new Set(labels)].sort();
}

/** @param {string} id */
function notFound(id) {
  return new CommandError("not_found", `Job ${id} does not exist.`);
}

/**
 * Live jobs in rank order, as `{id, rank}`.
 * @param {JobsDeps} deps
 */
async function rankOrder(deps) {
  return (await loadJobs(deps))
    .map((j) => ({ id: j.id, rank: String(j.front.rank) }))
    .sort(byRank);
}

/**
 * Writes the ranks a rebalance gave the other live jobs.
 * @param {JobsDeps} deps
 * @param {DocumentWriter} docs
 * @param {Map<string, string> | null} rebalanced
 */
async function writeRebalanced(deps, docs, rebalanced) {
  if (!rebalanced) return;
  const types = deps.jobTypes ?? coreJobTypes;
  for (const [id, rank] of rebalanced) {
    const job = await loadJob(deps, livePlace(deps.dataDir, id));
    if (!job || job.front.rank === rank) continue;
    await docs.update(
      job.file,
      CARD_KIND,
      (doc) => {
        /** @type {any} */ (doc.frontMatter).rank = rank;
      },
      { kindOptions: kindOptionsOf(types(job.front.type)) },
    );
  }
}

/**
 * The `Job` view of a card just written.
 * @param {JobsDeps} deps
 * @param {string} id
 */
async function reload(deps, id) {
  const job = await loadJob(deps, livePlace(deps.dataDir, id));
  if (!job) throw new Error(`job ${id} vanished after its write`);
  return job;
}

/**
 * @param {JobsDeps} deps
 * @returns {Handler}
 */
function jobCreate(deps) {
  return async (args, ctx) => {
    const types = deps.jobTypes ?? coreJobTypes;
    const typeName = args.type ?? settingsOf(deps).jobs?.default_type ?? "task";
    const type = types(typeName);
    if (!type) {
      throw new CommandError("invalid", `Job type ${typeName} does not exist.`);
    }
    if (args.status === "done") {
      throw new CommandError("invalid", "A job cannot be created done.");
    }
    if (args.waiting_on !== undefined && args.status !== "waiting") {
      throw new CommandError(
        "invalid",
        "waiting_on is given only for the waiting status.",
      );
    }
    if (args.status === "waiting" && args.waiting_on === undefined) {
      throw new CommandError(
        "invalid",
        "Creating a waiting job needs waiting_on.",
      );
    }
    if (args.fields !== undefined) {
      if (!type.fields) {
        throw new CommandError(
          "invalid",
          `Job type ${typeName} declares no fields.`,
        );
      }
      const result = compileCustomSchema(type.fields)(args.fields);
      if (!result.ok) {
        throw new CommandError("invalid", "fields fail the job type schema.", {
          errors: result.errors,
        });
      }
    }
    await checkProject(deps, {
      id: args.id,
      type: typeName,
      project: args.project,
    });
    const place = livePlace(deps.dataDir, args.id);
    const kindOptions = kindOptionsOf(type);
    /** @type {LoadedJob | null} */
    let written = null;
    return ctx.write({
      job: args.id,
      detail: args.title,
      async check() {
        if (await findJob(deps.dataDir, args.id)) {
          throw new CommandError("conflict", `Job ${args.id} already exists.`);
        }
        const others = await rankOrder(deps);
        return placeAt(others, others.length, args.id);
      },
      async documents(docs, c) {
        /** @type {Placement} */
        const plan = c.plan;
        await writeRebalanced(deps, docs, plan.rebalanced);
        const created = isoWithOffset(deps.clock.nowMs(), timezoneOf(deps));
        /** @type {Record<string, unknown>} */
        const front = {
          type: typeName,
          status: args.status ?? "todo",
          ...(args.waiting_on === undefined
            ? {}
            : { waiting_on: args.waiting_on }),
          title: args.title,
          refs: args.refs ?? [],
          labels: sortedLabels(args.labels ?? []),
          ...(args.project === undefined ? {} : { project: args.project }),
          rank: plan.rank,
          created,
          ...(args.fields === undefined ? {} : { fields: args.fields }),
          ext: {},
        };
        const body = (/** @type {string} */ name, /** @type {string} */ b) => ({
          name,
          body: b,
        });
        await docs.write(
          place.file,
          {
            frontMatter: front,
            preamble: "",
            sections: [
              body("Card", args.card ?? ""),
              body("Summary", args.summary ?? ""),
              body("Where I am", "Not started."),
              body("Next steps", ""),
              ...(type.sections ?? []).map((s) => body(s.name, "")),
              body("Decisions", ""),
              body("Sessions", ""),
              body("Log", ""),
            ],
          },
          CARD_KIND,
          { kindOptions },
        );
        await fs.mkdir(path.join(place.dir, "notes"), { recursive: true });
        written = await reload(deps, args.id);
      },
      async rows() {
        const job = /** @type {LoadedJob} */ (/** @type {unknown} */ (written));
        return {
          result: await jobView(deps, job, null),
          events: [
            {
              type: "job.created",
              actor: /** @type {string} */ (ctx.actor),
              job: args.id,
              data: { title: args.title, type: typeName },
            },
          ],
        };
      },
    });
  };
}

/**
 * Whether a job matches a `ref` filter `system:kind:id`.
 * @param {LoadedJob} job
 * @param {string} ref
 */
function hasRef(job, ref) {
  return (job.front.refs ?? []).some(
    (/** @type {any} */ r) => `${r.system}:${r.kind}:${r.id}` === ref,
  );
}

/**
 * @param {JobsDeps} deps
 * @returns {Handler}
 */
function jobList(deps) {
  return async (args, ctx) => {
    const jobs = (await loadJobs(deps, { archived: args.archived === true }))
      .filter(
        (j) =>
          (args.status === undefined || args.status.includes(j.front.status)) &&
          (args.label === undefined ||
            (j.front.labels ?? []).includes(args.label)) &&
          (args.type === undefined || j.front.type === args.type) &&
          (args.project === undefined || j.front.project === args.project) &&
          (args.ref === undefined || hasRef(j, args.ref)),
      )
      .map((j) => ({
        job: j,
        key: /** @type {(string | number)[]} */ ([
          STATUS_ORDER.indexOf(j.front.status),
          String(j.front.rank),
          j.id,
        ]),
      }))
      .sort((a, b) => {
        for (let i = 0; i < a.key.length; i++) {
          if (a.key[i] !== b.key[i]) return a.key[i] < b.key[i] ? -1 : 1;
        }
        return 0;
      });
    const page = paginate(
      "job.list",
      /** @type {import("../registry/paging.js").Page} */ (ctx.page),
      jobs,
      (x) => x.key,
    );
    const { pending, lastEvent } = jobStats(deps);
    return {
      items: page.items.map(({ job }) =>
        summaryOf(job, {
          updated: updatedOf(deps, job, lastEvent.get(job.id)),
          pending: pending.get(job.id) ?? 0,
        }),
      ),
      next_cursor: page.next_cursor,
    };
  };
}

/**
 * @param {JobsDeps} deps
 * @returns {Handler}
 */
function jobShow(deps) {
  return async (args) => {
    const place = await findJob(deps.dataDir, args.id);
    const job = place && (await loadJob(deps, place));
    if (!job) throw notFound(args.id);
    let note = null;
    if (args.note !== undefined) {
      // Only a name listed in notes/ is read, so no path can leave it.
      const notes = path.join(job.dir, "notes");
      if (!(await fileNames(notes)).includes(args.note)) {
        throw new CommandError(
          "not_found",
          `Job ${args.id} has no note ${args.note}.`,
        );
      }
      const read = await deps.store.read(path.join(notes, args.note));
      if (!read) {
        throw new CommandError(
          "not_found",
          `Job ${args.id} has no note ${args.note}.`,
        );
      }
      note = { name: args.note, text: read.text };
    }
    const view = await jobView(deps, job, note);
    return job.front.type === "project"
      ? { ...view, in_flight: await inFlightOf(deps, job) }
      : view;
  };
}

/** Arguments of `job.move` that change something. */
const MOVE_CHANGES = [
  "status",
  "outcome",
  "waiting_on",
  "before",
  "after",
  "add_labels",
  "remove_labels",
  "type",
];

/**
 * Works out a move: validates it and returns the new front matter, the
 * placement and the events, or null when nothing changes.
 * @param {JobsDeps} deps
 * @param {any} args
 * @param {LoadedJob} job
 */
async function planMove(deps, args, job) {
  const fm = job.front;
  const from = fm.status;
  const to = args.status ?? from;
  if (args.outcome !== undefined && to !== "done") {
    throw new CommandError("invalid", "outcome is given only to move to done.");
  }
  if (args.status === "done" && args.outcome === undefined) {
    throw new CommandError("invalid", "Moving to done needs an outcome.");
  }
  if (args.waiting_on !== undefined && to !== "waiting") {
    throw new CommandError(
      "invalid",
      "waiting_on is given only for the waiting status.",
    );
  }
  if (to === "waiting" && from !== "waiting" && args.waiting_on === undefined) {
    throw new CommandError("invalid", "Moving to waiting needs waiting_on.");
  }

  /** @type {Record<string, any>} */
  const next = { ...fm };
  next.status = to;
  if (to !== "waiting") delete next.waiting_on;
  else if (args.waiting_on !== undefined) next.waiting_on = args.waiting_on;
  if (to !== "done") {
    delete next.outcome;
    delete next.closed;
  } else {
    if (args.outcome !== undefined) next.outcome = args.outcome;
    if (from !== "done") {
      next.closed = isoWithOffset(deps.clock.nowMs(), timezoneOf(deps));
    }
  }
  const remove = new Set(args.remove_labels ?? []);
  next.labels = sortedLabels([
    ...(fm.labels ?? []).filter((/** @type {string} */ l) => !remove.has(l)),
    ...(args.add_labels ?? []),
  ]);

  // Position: directly before or after the neighbour in the one rank order,
  // or last when the job changes column without one.
  const neighbourId = args.before ?? args.after;
  const all = await rankOrder(deps);
  const others = all.filter((j) => j.id !== job.id);
  /** @type {Placement | null} */
  let placement = null;
  if (neighbourId !== undefined) {
    if (neighbourId === job.id) {
      throw new CommandError("invalid", "A job cannot move next to itself.");
    }
    const place = await findJob(deps.dataDir, neighbourId);
    const neighbour = place && (await loadJob(deps, place));
    if (!neighbour) throw notFound(neighbourId);
    if (neighbour.archived || neighbour.front.status !== to) {
      throw new CommandError(
        "invalid",
        `Job ${neighbourId} is not in the ${to} column.`,
      );
    }
    const at = others.findIndex((j) => j.id === neighbourId);
    const index = args.before !== undefined ? at : at + 1;
    const current = all.findIndex((j) => j.id === job.id);
    const already =
      args.before !== undefined
        ? all[current + 1]?.id === neighbourId
        : all[current - 1]?.id === neighbourId;
    if (!already) placement = placeAt(others, index, job.id);
  } else if (to !== from && all.at(-1)?.id !== job.id) {
    placement = placeAt(others, others.length, job.id);
  }
  if (placement) next.rank = placement.rank;

  /** @type {string[]} */
  const fields = [];
  if (next.rank !== fm.rank) fields.push("rank");
  if (JSON.stringify(next.labels) !== JSON.stringify(fm.labels ?? [])) {
    fields.push("labels");
  }
  const newType = planType(deps, args.type, job);
  if (newType) {
    next.type = newType;
    fields.push("type");
    checkProjectType(newType, next.project);
  }
  const statusChanged =
    to !== from ||
    next.waiting_on !== fm.waiting_on ||
    next.outcome !== fm.outcome;
  if (!statusChanged && fields.length === 0) return null;

  /** @type {{ type: string, data: Record<string, unknown> }[]} */
  const events = [];
  if (statusChanged) {
    events.push({
      type: "job.status",
      data: {
        from,
        to,
        ...(to === "done" ? { outcome: next.outcome } : {}),
        ...(to === "waiting" ? { waiting_on: next.waiting_on } : {}),
      },
    });
  }
  if (fields.length > 0) events.push({ type: "job.updated", data: { fields } });
  if (newType) events.push(typeLogEvent(fm.type, newType));
  return { next, placement, events, type: newType };
}

/**
 * @param {JobsDeps} deps
 * @returns {Handler}
 */
function jobMove(deps) {
  return async (args, ctx) => {
    if (args.before !== undefined && args.after !== undefined) {
      throw new CommandError("usage", "Give before or after, not both.");
    }
    if (!MOVE_CHANGES.some((k) => args[k] !== undefined)) {
      throw new CommandError("usage", "job.move needs a change.");
    }
    const types = deps.jobTypes ?? coreJobTypes;
    /** @type {LoadedJob | null} */
    let written = null;
    return ctx.write({
      job: args.id,
      detail: args.status,
      async check() {
        const place = await findJob(deps.dataDir, args.id);
        const job = place && (await loadJob(deps, place));
        if (!job) throw notFound(args.id);
        if (args.expect_rev !== undefined && args.expect_rev !== job.rev) {
          throw new CommandError(
            "conflict",
            `Job ${args.id} changed since it was read.`,
            { current_rev: job.rev },
          );
        }
        if (job.archived && (args.status ?? "done") === "done") {
          throw archivedConflict();
        }
        return { job, plan: await planMove(deps, args, job) };
      },
      async documents(docs, c) {
        const { job, plan } = c.plan;
        if (!plan) {
          written = job;
          return;
        }
        // Moving an archived job out of done restores its folder first.
        const live = livePlace(deps.dataDir, job.id);
        if (job.archived) await docs.move(job.dir, live.dir);
        await writeRebalanced(deps, docs, plan.placement?.rebalanced ?? null);
        await docs.update(
          live.file,
          CARD_KIND,
          (doc) => {
            doc.frontMatter = plan.next;
            if (plan.type) applyType(deps, doc, plan.type);
          },
          // No expectRev: a queued render may append a Log line first.
          { kindOptions: kindOptionsOf(types(plan.type ?? job.front.type)) },
        );
        written = await reload(deps, args.id);
      },
      rows(_tx, c) {
        const { plan } = c.plan;
        const job = c.plan.job;
        const moved = /** @type {LoadedJob} */ (
          /** @type {unknown} */ (written)
        );
        const result = summarise(deps, moved);
        if (plan) {
          result.updated = isoWithOffset(deps.clock.nowMs(), timezoneOf(deps));
        }
        const restored = job.archived
          ? [{ type: "job.restored", data: { path: dataPath(deps, job.dir) } }]
          : [];
        return {
          result,
          events: [...restored, ...(plan?.events ?? [])].map(
            (
              /** @type {{ type: string, data: Record<string, unknown> }} */ e,
            ) => ({
              ...e,
              actor: /** @type {string} */ (ctx.actor),
              job: args.id,
            }),
          ),
        };
      },
    });
  };
}

/**
 * The handlers of `job.create`, `job.list`, `job.show` and `job.move`.
 * @param {JobsDeps} deps
 * @returns {Record<string, Handler>}
 */
export function createJobCommands(deps) {
  return {
    "job.create": jobCreate(deps),
    "job.list": jobList(deps),
    "job.show": jobShow(deps),
    "job.move": jobMove(deps),
  };
}

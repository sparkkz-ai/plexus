// The run commands of RG-6: `run.create`, `run.list`, `run.show`,
// `run.report` and `run.abandon` (api `commands/runs.md`, behaviour
// `runs-sessions.md` "Run states", data `documents.md` section 6).

import path from "node:path";
import { findJob, listPlaces, loadJob, timezoneOf } from "../records/jobs.js";
import { holderOf } from "../records/leases.js";
import {
  filesBelow,
  jobRuns,
  nextRunId,
  now,
  RUN_RECORD_KIND,
  readRecord,
  recordText,
  runPlace,
  summaryOf,
} from "../records/runs.js";
import { CommandError } from "../registry/errors.js";
import { paginate } from "../registry/paging.js";
import {
  prepareDocument,
  serialiseFrontMatter,
} from "../store/documents/index.js";

/**
 * @typedef {import("../records/jobs.js").JobsDeps} RunsDeps
 * @typedef {import("../server/handlers.js").Handler} Handler
 * @typedef {import("../records/runs.js").RunRecord} RunRecord
 */

const REPORT_KIND = "Report";

/** Report result to run status (data README 5.4). */
const STATUS_OF_RESULT = Object.freeze({
  done: "done",
  partial: "partial",
  failed: "failed",
});

/**
 * The job's folder, or `not_found`.
 * @param {RunsDeps} deps
 * @param {string} id
 */
async function jobOf(deps, id) {
  const place = await findJob(deps.dataDir, id);
  if (!place) throw new CommandError("not_found", `Job ${id} does not exist.`);
  return place;
}

/**
 * The run's place and record, or `not_found`.
 * @param {RunsDeps} deps
 * @param {string} job
 * @param {string} run
 */
async function runOf(deps, job, run) {
  const place = runPlace((await jobOf(deps, job)).dir, run);
  const record = await readRecord(deps.store, place);
  if (!record) {
    throw new CommandError(
      "not_found",
      `Run ${run} of job ${job} does not exist.`,
    );
  }
  return { place, record };
}

/**
 * A `run.status` event (state.md section 4) for a record already moved.
 * @param {RunRecord} record
 * @param {string} from
 * @param {string} actor
 */
export function statusEvent(record, from, actor) {
  return {
    type: "run.status",
    actor,
    job: record.job,
    run: record.run,
    data: { from, to: record.status },
  };
}

/**
 * Moves a record to `abandoned` (behaviour "Run states").
 * @param {RunRecord} record
 * @param {string} ended
 * @returns {RunRecord}
 */
export function abandoned(record, ended) {
  return { ...record, status: "abandoned", ended };
}

/**
 * The brief of a yolo run created without one (behaviour runs-sessions.md):
 * no task, because the user directs the session in its chat.
 * @param {string} job
 * @param {string} run
 */
export function yoloBrief(job, run) {
  return [
    "---",
    "title: yolo session",
    "---",
    `# Brief: ${job} run ${run}`,
    "",
    "## Goal",
    "",
    "None. This is a yolo session: it has no task, and the user directs it in its chat.",
    "",
  ].join("\n");
}

/**
 * @param {RunsDeps} deps
 * @returns {Handler}
 */
function runCreate(deps) {
  return async (args, ctx) => {
    if (args.brief === undefined && args.mode !== "yolo") {
      throw new CommandError("usage", "A run needs a brief.");
    }
    const place = await jobOf(deps, args.job);
    if (place.archived) {
      throw new CommandError("conflict", `Job ${args.job} is archived.`);
    }
    /** @type {RunRecord | null} */
    let record = null;
    return ctx.write({
      job: args.job,
      async check() {
        const job = await loadJob(deps, place);
        if (job?.front.status === "done") {
          throw new CommandError("conflict", `Job ${args.job} is done.`);
        }
        return nextRunId(place.dir, args.series);
      },
      async documents(docs, c) {
        const run = /** @type {string} */ (c.plan);
        const files = runPlace(place.dir, run);
        record = {
          job: args.job,
          run,
          status: "planned",
          tier: args.tier ?? "default",
          mode: args.mode ?? "standard",
          session: null,
          parent: ctx.caller.session ?? null,
          placement: null,
          created: now(deps.clock, timezoneOf(deps)),
          started: null,
          ended: null,
        };
        await docs.write(
          files.brief,
          args.brief ?? yoloBrief(args.job, run),
          "Brief",
        );
        await docs.write(files.record, recordText(record), RUN_RECORD_KIND);
      },
      rows() {
        const r = /** @type {RunRecord} */ (/** @type {unknown} */ (record));
        return {
          result: summaryOf(r),
          events: [
            {
              type: "run.created",
              actor: /** @type {string} */ (ctx.actor),
              job: r.job,
              run: r.run,
              data: { tier: r.tier },
            },
          ],
        };
      },
    });
  };
}

/**
 * Newest first: creation time, then job, then run number.
 * @param {RunRecord} r
 * @returns {(string | number)[]}
 */
function listKey(r) {
  const n = Number(/[0-9]+$/.exec(r.run)?.[0] ?? 0);
  return [-Date.parse(r.created), r.job, -n, r.run];
}

/**
 * @param {RunsDeps} deps
 * @returns {Handler}
 */
function runList(deps) {
  return async (args, ctx) => {
    const places =
      args.job === undefined
        ? await listPlaces(deps.dataDir)
        : [await jobOf(deps, args.job)];
    /** @type {RunRecord[]} */
    const runs = [];
    for (const p of places) runs.push(...(await jobRuns(deps.store, p.dir)));
    const items = runs
      .filter(
        (r) => args.status === undefined || args.status.includes(r.status),
      )
      .map((r) => ({ r, key: listKey(r) }))
      .sort((a, b) => {
        for (let i = 0; i < a.key.length; i++) {
          if (a.key[i] !== b.key[i]) return a.key[i] < b.key[i] ? -1 : 1;
        }
        return 0;
      });
    const page = paginate(
      "run.list",
      /** @type {import("../registry/paging.js").Page} */ (ctx.page),
      items,
      (x) => x.key,
    );
    return {
      items: page.items.map((x) => summaryOf(x.r)),
      next_cursor: page.next_cursor,
    };
  };
}

/**
 * The `Report` view of `report.md`: its front matter and the text after it.
 * @param {RunsDeps} deps
 * @param {string} file
 */
async function reportOf(deps, file) {
  const { text, doc } = await deps.store.load(file, REPORT_KIND);
  const front = /** @type {Record<string, any>} */ (doc.frontMatter);
  const end = text.indexOf("\n---\n", 3);
  return {
    result: front.result,
    context: front.context,
    body: text.slice(end + 5),
  };
}

/**
 * @param {RunsDeps} deps
 * @returns {Handler}
 */
function runShow(deps) {
  return async (args) => {
    const { place, record } = await runOf(deps, args.job, args.run);
    const brief = await deps.store.read(place.brief);
    const hasReport = (await deps.store.read(place.report)) !== null;
    return {
      ...summaryOf(record),
      brief: brief?.text ?? "",
      report: hasReport ? await reportOf(deps, place.report) : null,
      attachments: await filesBelow(path.join(place.dir, "attachments")),
      work: await filesBelow(path.join(place.dir, "work")),
    };
  };
}

/**
 * `report.md` as the server writes it: front matter from `result` and
 * `context`, then the body. Throws `invalid` when it breaks documents.md 6.2.
 * @param {Record<string, any>} args
 */
function reportText(args) {
  const front = serialiseFrontMatter(
    { result: args.result, context: args.context },
    REPORT_KIND,
  );
  return prepareDocument(`---\n${front}---\n${args.body}`, REPORT_KIND);
}

/**
 * @param {RunsDeps} deps
 * @returns {Handler}
 */
function runReport(deps) {
  return async (args, ctx) => {
    const { place, record: seen } = await runOf(deps, args.job, args.run);
    const caller = ctx.caller;
    // A run abandoned before its report (its session was released or lost)
    // takes a late report once: from the user, or from the coordinator that
    // started it or holds the orchestrator role, which saw the work.
    const late =
      seen.status === "abandoned" &&
      (await deps.store.read(place.report)) === null;
    const coordinator =
      late &&
      caller.session !== undefined &&
      (caller.session === seen.parent ||
        caller.session === holderOf(deps.state.db, "orchestrator"));
    if (
      caller.credential !== "user" &&
      caller.session !== seen.session &&
      !coordinator
    ) {
      throw new CommandError(
        "forbidden",
        late
          ? `Only the user, run ${args.run}'s worker session or its coordinator may report it.`
          : `Only the user or run ${args.run}'s worker session may report it.`,
      );
    }
    if (seen.status !== "running" && !late) {
      // A repeat of the report already written changes nothing.
      const written = await deps.store.read(place.report);
      if (written && seen.status in STATUS_OF_RESULT) {
        let text = null;
        try {
          text = reportText(args);
        } catch {
          // A different, invalid report: refused as a conflict below.
        }
        if (written.text === text) return summaryOf(seen);
      }
      throw notRunning(args, seen.status);
    }
    /** @type {RunRecord | null} */
    let record = null;
    /** @type {string} */
    let from = "running";
    return ctx.write({
      job: args.job,
      async check() {
        const current = /** @type {RunRecord} */ (
          await readRecord(deps.store, place)
        );
        const open =
          current.status === "running" ||
          (late &&
            current.status === "abandoned" &&
            (await deps.store.read(place.report)) === null);
        if (!open) throw notRunning(args, current.status);
        return current;
      },
      async documents(docs, c) {
        const text = reportText(args);
        from = /** @type {RunRecord} */ (c.plan).status;
        record = {
          .../** @type {RunRecord} */ (c.plan),
          status:
            STATUS_OF_RESULT[
              /** @type {keyof typeof STATUS_OF_RESULT} */ (args.result)
            ],
          ended: now(deps.clock, timezoneOf(deps)),
        };
        await docs.write(place.report, text, REPORT_KIND);
        await docs.write(place.record, recordText(record), RUN_RECORD_KIND);
      },
      rows() {
        const r = /** @type {RunRecord} */ (/** @type {unknown} */ (record));
        return {
          result: summaryOf(r),
          events: [statusEvent(r, from, /** @type {string} */ (ctx.actor))],
        };
      },
    });
  };
}

/**
 * @param {Record<string, any>} args
 * @param {string} status
 */
function notRunning(args, status) {
  return new CommandError(
    "conflict",
    `Run ${args.run} of job ${args.job} is ${status}, not running.`,
  );
}

/**
 * @param {RunsDeps} deps
 * @returns {Handler}
 */
function runAbandon(deps) {
  return async (args, ctx) => {
    const { place, record: seen } = await runOf(deps, args.job, args.run);
    if (seen.status === "abandoned") return summaryOf(seen);
    /** @type {RunRecord | null} */
    let record = null;
    /** @type {string} */
    let from = seen.status;
    return ctx.write({
      job: args.job,
      detail: args.reason,
      async check() {
        const current = /** @type {RunRecord} */ (
          await readRecord(deps.store, place)
        );
        if (current.status !== "planned" && current.status !== "running") {
          throw new CommandError(
            "conflict",
            `Run ${args.run} of job ${args.job} is ${current.status}.`,
          );
        }
        return current;
      },
      async documents(docs, c) {
        const current = /** @type {RunRecord} */ (c.plan);
        from = current.status;
        record = abandoned(current, now(deps.clock, timezoneOf(deps)));
        await docs.write(place.record, recordText(record), RUN_RECORD_KIND);
      },
      rows() {
        const r = /** @type {RunRecord} */ (/** @type {unknown} */ (record));
        return {
          result: summaryOf(r),
          events: [statusEvent(r, from, /** @type {string} */ (ctx.actor))],
        };
      },
    });
  };
}

/**
 * @param {RunsDeps} deps
 * @returns {Record<string, Handler>}
 */
export function createRunCommands(deps) {
  return {
    "run.create": runCreate(deps),
    "run.list": runList(deps),
    "run.show": runShow(deps),
    "run.report": runReport(deps),
    "run.abandon": runAbandon(deps),
  };
}

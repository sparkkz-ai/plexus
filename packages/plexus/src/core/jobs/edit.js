// The job commands of RG-5b that change a card or its charter:
// `job.setFields`, `job.setSection`, `job.log`, `job.decide` and
// `job.setCharter` (api `commands/jobs.md`, behaviour `jobs.md`).

import path from "node:path";
import { SUMMARY_LINES, withSummaryLine } from "../cards/index.js";
import { appendEvent } from "../events/index.js";
import {
  CARD_KIND,
  coreJobTypes,
  findJob,
  kindOptionsOf,
  loadJob,
  refKey,
  summarise,
  timezoneOf,
} from "../records/jobs.js";
import { CommandError } from "../registry/errors.js";
import {
  compactEntries,
  DECISIONS_KEEP,
  DECISIONS_MAX_BYTES,
  historyWithEntries,
  sectionEntries,
} from "../render/compaction.js";
import { compileCustomSchema } from "../schemas/index.js";
import { checkLogText, parseDocument } from "../store/documents/index.js";
import { dayTime, isoWithOffset } from "../time/index.js";
import {
  checkedStoredPath,
  cleanLabel,
  FILES_SECTION,
  MAX_FILES,
  parseFiles,
  renderFiles,
} from "./files.js";

/**
 * @typedef {import("../records/jobs.js").JobsDeps} JobsDeps
 * @typedef {import("../records/jobs.js").LoadedJob} LoadedJob
 * @typedef {import("../server/handlers.js").Handler} Handler
 * @typedef {import("../write/index.js").DocumentWriter} DocumentWriter
 * @typedef {import("../events/index.js").EventRecord} EventRecord
 */

const CHARTER_KIND = "Charter";
const HISTORY_KIND = "History";
/** Sections no `job.setSection` writes (documents.md 3.2). */
const COMMAND_ONLY = new Set(["Decisions", "Sessions", "Log", FILES_SECTION]);
const CORE_REPLACE = ["Card", "Summary", "Where I am", "Next steps"];
/** Entries a job type append section keeps by default (documents.md 1.5). */
const APPEND_KEEP = 20;
const DECISION_TEXT_LIMIT = 1000;

/** @param {string} id */
function notFound(id) {
  return new CommandError("not_found", `Job ${id} does not exist.`);
}

/** The refusal of every write to an archived job but a move out of done. */
export function archivedConflict() {
  return new CommandError(
    "conflict",
    "job is archived; move it out of done first",
  );
}

/**
 * A live job for a write command: `not_found`, `conflict` when archived or
 * when `expectRev` differs from the card's rev.
 * @param {JobsDeps} deps
 * @param {string} id
 * @param {string} [expectRev]
 * @returns {Promise<LoadedJob>}
 */
export async function liveJob(deps, id, expectRev) {
  const place = await findJob(deps.dataDir, id);
  const job = place && (await loadJob(deps, place));
  if (!job) throw notFound(id);
  if (job.archived) throw archivedConflict();
  if (expectRev !== undefined && expectRev !== job.rev) {
    throw new CommandError("conflict", `Job ${id} changed since it was read.`, {
      current_rev: job.rev,
    });
  }
  return job;
}

/** @param {JobsDeps} deps @param {LoadedJob} job */
function kindOptionsFor(deps, job) {
  return kindOptionsOf((deps.jobTypes ?? coreJobTypes)(job.front.type));
}

/**
 * Registry `Event` of an appended event.
 * @param {JobsDeps} deps
 * @param {EventRecord} e
 */
export function eventView(deps, e) {
  return {
    id: e.id,
    rev: e.seq,
    ts: isoWithOffset(e.ts, timezoneOf(deps)),
    type: e.type,
    actor: e.actor,
    job: e.job,
    run: e.run,
    session: e.session,
    data: e.data,
  };
}

/** @param {any} r */
const cleanRef = (r) => ({
  system: r.system,
  kind: r.kind,
  id: r.id,
  role: r.role,
});

/**
 * A job type change for `job.setFields` and `job.move`: the new type name, or
 * null when the job already has it. Sections of the old type that the new type
 * lacks stay on the card as they are (the card never loses text); sections of
 * the new type the card lacks are added empty by `applyType`.
 * @param {JobsDeps} deps
 * @param {string | undefined} name
 * @param {LoadedJob} job
 * @returns {string | null}
 */
export function planType(deps, name, job) {
  if (name === undefined) return null;
  const type = (deps.jobTypes ?? coreJobTypes)(name);
  if (!type) {
    throw new CommandError("invalid", `Job type ${name} does not exist.`);
  }
  return name === job.front.type ? null : name;
}

/**
 * Sets the type of a parsed card and adds the new type's missing sections
 * before Decisions.
 * @param {JobsDeps} deps
 * @param {any} doc
 * @param {string} name
 */
export function applyType(deps, doc, name) {
  const type = (deps.jobTypes ?? coreJobTypes)(name);
  doc.frontMatter.type = name;
  for (const s of type?.sections ?? []) {
    if (doc.sections.some((/** @type {any} */ x) => x.name === s.name))
      continue;
    const at = doc.sections.findIndex((/** @type {any} */ x) =>
      ["Decisions", "Sessions", "Log"].includes(x.name),
    );
    doc.sections.splice(at === -1 ? doc.sections.length : at, 0, {
      name: s.name,
      body: "",
    });
  }
}

/** The card Log event of a type change. */
export const typeLogEvent = (
  /** @type {string} */ from,
  /** @type {string} */ to,
) => ({
  type: "job.log",
  data: { text: `type: ${from} -> ${to}` },
});

/** Job types that never belong to a project (documents.md 3.1). */
const NO_PROJECT_TYPES = new Set(["project", "review"]);

/**
 * Refuses a `project` key on a job of a type that cannot have one.
 * @param {string} type
 * @param {string | undefined} project
 */
export function checkProjectType(type, project) {
  if (project !== undefined && NO_PROJECT_TYPES.has(type)) {
    throw new CommandError(
      "invalid",
      `A job of type ${type} cannot have a project.`,
    );
  }
}

/**
 * Checks a `project` key a command sets: the job's type may carry one, and
 * the target is a live job of type `project` that is not done. Throws
 * `invalid`.
 * @param {JobsDeps} deps
 * @param {{ id: string, type: string, project: string | undefined }} job
 */
export async function checkProject(deps, { id, type, project }) {
  if (project === undefined) return;
  checkProjectType(type, project);
  const place = await findJob(deps.dataDir, project);
  const target = place && !place.archived && (await loadJob(deps, place));
  if (target?.front.type !== "project" || target.id === id) {
    throw new CommandError(
      "invalid",
      `Job ${project} is not an open job of type project.`,
    );
  }
  if (target.front.status === "done") {
    throw new CommandError("invalid", `Project ${project} is done.`);
  }
}

/**
 * The front matter `job.setFields` produces, and the names of the fields
 * it changes.
 * @param {JobsDeps} deps
 * @param {any} args
 * @param {LoadedJob} job
 */
function planFields(deps, args, job) {
  const fm = job.front;
  /** @type {Record<string, any>} */
  const next = { ...fm };
  if (args.title !== undefined) next.title = args.title;

  const current = /** @type {string[]} */ (fm.labels ?? []);
  const remove = new Set(args.remove_labels ?? []);
  const labels = args.labels ?? [
    ...current.filter((l) => !remove.has(l)),
    ...(args.add_labels ?? []),
  ];
  next.labels = [...new Set(labels)].sort();

  /** @type {Map<string, any>} */
  const refs = new Map();
  if (args.refs !== undefined) {
    for (const r of args.refs) refs.set(refKey(r), cleanRef(r));
  } else {
    const drop = new Set(args.remove_refs ?? []);
    for (const r of fm.refs ?? []) {
      if (!drop.has(refKey(r))) refs.set(refKey(r), cleanRef(r));
    }
    for (const r of args.add_refs ?? []) refs.set(refKey(r), cleanRef(r));
  }
  next.refs = [...refs.values()];
  if (
    next.refs.filter((/** @type {any} */ r) => r.role === "primary").length > 1
  ) {
    throw new CommandError("invalid", "At most one ref may have role primary.");
  }

  const newType = planType(deps, args.type, job);
  if (newType) next.type = newType;
  if (args.project === null) delete next.project;
  else if (args.project !== undefined) next.project = args.project;
  if (args.fields !== undefined) {
    const typeName = newType ?? fm.type;
    const type = (deps.jobTypes ?? coreJobTypes)(typeName);
    if (!type?.fields) {
      throw new CommandError(
        "invalid",
        `Job type ${typeName} declares no fields.`,
      );
    }
    /** @type {Record<string, unknown>} */
    const fields = { ...(fm.fields ?? {}) };
    for (const [k, v] of Object.entries(args.fields)) {
      if (v === null) delete fields[k];
      else fields[k] = v;
    }
    const result = compileCustomSchema(type.fields)(fields);
    if (!result.ok) {
      throw new CommandError("invalid", "fields fail the job type schema.", {
        errors: result.errors,
      });
    }
    next.fields = fields;
  }

  const same = (/** @type {string} */ k) =>
    JSON.stringify(next[k] ?? null) === JSON.stringify(fm[k] ?? null);
  const changed = ["title", "labels", "refs", "project", "fields"].filter(
    (k) => !same(k),
  );
  if (newType) changed.push("type");
  return changed.length > 0 ? { next, changed, type: newType } : null;
}

/**
 * @param {JobsDeps} deps
 * @returns {Handler}
 */
function jobSetFields(deps) {
  return async (args, ctx) => {
    if (
      args.labels !== undefined &&
      (args.add_labels !== undefined || args.remove_labels !== undefined)
    ) {
      throw new CommandError("usage", "Give labels or add/remove_labels.");
    }
    if (
      args.refs !== undefined &&
      (args.add_refs !== undefined || args.remove_refs !== undefined)
    ) {
      throw new CommandError("usage", "Give refs or add/remove_refs.");
    }
    /** @type {LoadedJob | null} */
    let written = null;
    return ctx.write({
      job: args.id,
      detail: "fields",
      async check() {
        const job = await liveJob(deps, args.id, args.expect_rev);
        const plan = planFields(deps, args, job);
        if (plan) {
          // A type change to project or review with an old key is refused;
          // only a project given in this call is checked against its target.
          checkProjectType(plan.next.type, plan.next.project);
          if (typeof args.project === "string") {
            await checkProject(deps, {
              id: job.id,
              type: plan.next.type,
              project: args.project,
            });
          }
        }
        return { job, plan };
      },
      async documents(docs, c) {
        const { job, plan } = c.plan;
        written = job;
        if (!plan) return;
        await docs.update(
          job.file,
          CARD_KIND,
          (doc) => {
            doc.frontMatter = plan.next;
            if (plan.type) applyType(deps, doc, plan.type);
          },
          {
            kindOptions: kindOptionsOf(
              (deps.jobTypes ?? coreJobTypes)(plan.type ?? job.front.type),
            ),
          },
        );
        written = await loadJob(deps, job);
      },
      rows(_tx, c) {
        const { plan } = c.plan;
        const result = summarise(
          deps,
          /** @type {LoadedJob} */ (/** @type {unknown} */ (written)),
        );
        if (!plan) return { result };
        result.updated = isoWithOffset(deps.clock.nowMs(), timezoneOf(deps));
        return {
          result,
          events: [
            {
              type: "job.updated",
              actor: /** @type {string} */ (ctx.actor),
              job: args.id,
              data: { fields: plan.changed },
            },
            ...(plan.type
              ? [
                  {
                    ...typeLogEvent(c.plan.job.front.type, plan.type),
                    actor: /** @type {string} */ (ctx.actor),
                    job: args.id,
                  },
                ]
              : []),
          ],
        };
      },
    });
  };
}

/**
 * Appends one entry to an entry-list section of a card, moving the oldest
 * entries to `history.md` first (documents.md section 4).
 * @param {JobsDeps} deps
 * @param {DocumentWriter} docs
 * @param {LoadedJob} job
 * @param {string} section
 * @param {string} entry
 * @param {{ keep: number, maxBytes?: number }} limits
 */
async function appendEntry(deps, docs, job, section, entry, limits) {
  const ko = kindOptionsFor(deps, job);
  const { kept, moved } = compactEntries(
    [...sectionEntries(job.doc, section), entry],
    limits,
  );
  if (moved.length > 0) {
    const historyPath = path.join(job.dir, "history.md");
    const history = await docs.read(historyPath);
    const next = historyWithEntries(
      history?.text ?? null,
      job.id,
      section,
      moved,
      ko,
    );
    if (next !== null) {
      await docs.write(historyPath, next, HISTORY_KIND, { kindOptions: ko });
    }
  }
  return docs.setSection(job.file, CARD_KIND, section, kept.join("\n"), {
    kindOptions: ko,
  });
}

/** @param {JobsDeps} deps */
function today(deps) {
  return dayTime(deps.clock.nowMs(), timezoneOf(deps)).slice(0, 10);
}

/**
 * @param {JobsDeps} deps
 * @returns {Handler}
 */
function jobSetSection(deps) {
  return async (args, ctx) => {
    const name = args.section;
    const mode = args.mode ?? "replace";
    const summaryLine = SUMMARY_LINES.includes(name);
    if (summaryLine && (mode !== "replace" || args.text.includes("\n"))) {
      throw new CommandError(
        "invalid",
        `${name} is one line of the Summary and takes mode replace.`,
      );
    }
    if (/^## /m.test(args.text)) {
      throw new CommandError("invalid", 'text has a line starting with "## ".');
    }
    if (COMMAND_ONLY.has(name)) {
      throw new CommandError("invalid", `Section ${name} is not written here.`);
    }
    /** @type {{ path: string, rev: string } | null} */
    let written = null;
    return ctx.write({
      job: args.id,
      detail: name,
      async check() {
        const job = await liveJob(deps, args.id, args.expect_rev);
        const type = (deps.jobTypes ?? coreJobTypes)(job.front.type);
        const typed = type?.sections?.find((s) => s.name === name);
        if (!typed && !CORE_REPLACE.includes(name) && !summaryLine) {
          throw new CommandError(
            "invalid",
            `${name} is not a section of job type ${job.front.type}.`,
          );
        }
        if (typed?.mode === "append") {
          if (mode !== "append" || args.text.includes("\n")) {
            throw new CommandError(
              "invalid",
              `${name} takes one line with mode append.`,
            );
          }
        }
        return { job, typed };
      },
      async documents(docs, c) {
        const { job, typed } = c.plan;
        if (typed?.mode === "append") {
          written = await appendEntry(
            deps,
            docs,
            job,
            name,
            `- ${today(deps)} ${args.text}`,
            { keep: typed.keep ?? APPEND_KEEP },
          );
          return;
        }
        if (summaryLine) {
          const summary =
            job.doc.sections.find(
              (/** @type {any} */ s) => s.name === "Summary",
            )?.body ?? "";
          written = await docs.setSection(
            job.file,
            CARD_KIND,
            "Summary",
            withSummaryLine(summary, /** @type {any} */ (name), args.text),
            { kindOptions: kindOptionsFor(deps, job) },
          );
          return;
        }
        const current =
          job.doc.sections.find((/** @type {any} */ s) => s.name === name)
            ?.body ?? "";
        const body =
          mode === "append" && current !== ""
            ? `${current}\n\n${args.text}`
            : args.text;
        written = await docs.setSection(job.file, CARD_KIND, name, body, {
          kindOptions: kindOptionsFor(deps, job),
        });
      },
      rows() {
        return {
          result: {
            id: args.id,
            section: name,
            rev: /** @type {any} */ (written).rev,
          },
          events: [
            {
              type: "job.section",
              actor: /** @type {string} */ (ctx.actor),
              job: args.id,
              data: { section: name },
            },
          ],
        };
      },
    });
  };
}

/**
 * A command that appends one event to a live job, optionally after a
 * document step, and answers with that event.
 * @param {JobsDeps} deps
 * @param {import("../server/handlers.js").HandlerContext} ctx
 * @param {string} id
 * @param {string} type
 * @param {string} text
 * @param {(docs: DocumentWriter, job: LoadedJob) => Promise<unknown>} [documents]
 */
function eventCommand(deps, ctx, id, type, text, documents) {
  return ctx.write({
    job: id,
    detail: text,
    check: () => liveJob(deps, id),
    async documents(docs, c) {
      await documents?.(docs, c.plan);
    },
    rows(tx) {
      const e = appendEvent(tx, {
        type,
        actor: /** @type {string} */ (ctx.actor),
        job: id,
        data: { text },
      });
      return { result: eventView(deps, e) };
    },
  });
}

/**
 * @param {JobsDeps} deps
 * @returns {Handler}
 */
function jobLog(deps) {
  return (args, ctx) => {
    checkLogText(args.text);
    return eventCommand(deps, ctx, args.id, "job.log", args.text);
  };
}

/**
 * @param {JobsDeps} deps
 * @returns {Handler}
 */
function jobDecide(deps) {
  return (args, ctx) => {
    const text = /** @type {string} */ (args.text);
    if (/^\d{4}-\d{2}-\d{2}/.test(text)) {
      throw new CommandError(
        "invalid",
        "text starts with a date; the server adds it.",
      );
    }
    if (text.includes("\n") || [...text].length > DECISION_TEXT_LIMIT) {
      throw new CommandError(
        "invalid",
        `A decision is one line of at most ${DECISION_TEXT_LIMIT} characters.`,
      );
    }
    return eventCommand(deps, ctx, args.id, "job.decision", text, (docs, job) =>
      appendEntry(deps, docs, job, "Decisions", `- ${today(deps)} ${text}`, {
        keep: DECISIONS_KEEP,
        maxBytes: DECISIONS_MAX_BYTES,
      }),
    );
  };
}

/**
 * `job.addFile` (add is true) and `job.removeFile`: change the registered
 * files of the card's Files section.
 * @param {JobsDeps} deps
 * @param {boolean} add
 * @returns {Handler}
 */
function jobFile(deps, add) {
  return async (args, ctx) => {
    /** @type {{ label: string, path: string }[]} */
    let files = [];
    return ctx.write({
      job: args.id,
      detail: FILES_SECTION,
      async check() {
        const job = await liveJob(deps, args.id);
        const jobDir = path
          .relative(deps.dataDir, job.dir)
          .split(path.sep)
          .join("/");
        const given = /** @type {string} */ (args.path);
        const stored = add
          ? await checkedStoredPath(deps, jobDir, given)
          : given;
        return { job, stored };
      },
      async documents(docs, c) {
        const { job, stored } = c.plan;
        const body =
          job.doc.sections.find(
            (/** @type {any} */ s) => s.name === FILES_SECTION,
          )?.body ?? "";
        const current = parseFiles(body);
        if (add) {
          const label = cleanLabel(args.label, path.posix.basename(stored));
          const at = current.findIndex((f) => f.path === stored);
          if (at === -1 && current.length >= MAX_FILES) {
            throw new CommandError(
              "invalid",
              `A job keeps at most ${MAX_FILES} registered files.`,
            );
          }
          files =
            at === -1
              ? [...current, { label, path: stored }]
              : current.map((f, i) => (i === at ? { label, path: stored } : f));
        } else {
          files = current.filter((f) => f.path !== stored);
          if (files.length === current.length) {
            throw new CommandError(
              "not_found",
              `${stored} is not a registered file of ${args.id}.`,
            );
          }
        }
        await docs.setSection(
          job.file,
          CARD_KIND,
          FILES_SECTION,
          renderFiles(files),
          { kindOptions: kindOptionsFor(deps, job) },
        );
      },
      rows() {
        return {
          result: { id: args.id, files },
          events: [
            {
              type: "job.section",
              actor: /** @type {string} */ (ctx.actor),
              job: args.id,
              data: { section: FILES_SECTION },
            },
          ],
        };
      },
    });
  };
}

/**
 * @param {JobsDeps} deps
 * @returns {Handler}
 */
function jobSetCharter(deps) {
  return async (args, ctx) => {
    /** @type {string | null} */
    let rev = null;
    return ctx.write({
      job: args.id,
      detail: "charter",
      async check() {
        const job = await liveJob(deps, args.id);
        const file = path.join(job.dir, "charter.md");
        const current = await deps.store.read(file);
        const currentRev = current?.rev ?? null;
        if (args.expect_rev !== undefined && args.expect_rev !== currentRev) {
          throw new CommandError(
            "conflict",
            `The charter of ${args.id} changed since it was read.`,
            { current_rev: currentRev },
          );
        }
        return { file };
      },
      async documents(docs, c) {
        const { file } = c.plan;
        // Read again: a queued render may just have changed Sessions.
        const current = await docs.read(file);
        const old = current ? parseDocument(current.text, CHARTER_KIND) : null;
        const given = parseDocument(args.text, "Note");
        // Sessions is generated: the current body stays.
        const sessions =
          old?.sections.find((s) => s.name === "Sessions")?.body ?? "";
        const res = await docs.write(
          file,
          {
            frontMatter: old?.frontMatter ?? {
              created: isoWithOffset(deps.clock.nowMs(), timezoneOf(deps)),
              ext: {},
            },
            preamble: given.preamble,
            sections: [
              ...given.sections.filter((s) => s.name !== "Sessions"),
              { name: "Sessions", body: sessions },
            ],
          },
          CHARTER_KIND,
        );
        rev = res.rev;
      },
      rows() {
        return {
          result: { id: args.id, rev },
          events: [
            {
              type: "job.charter",
              actor: /** @type {string} */ (ctx.actor),
              job: args.id,
              data: { rev },
            },
          ],
        };
      },
    });
  };
}

/**
 * The handlers of `job.setFields`, `job.setSection`, `job.log`,
 * `job.decide` and `job.setCharter`.
 * @param {JobsDeps} deps
 * @returns {Record<string, Handler>}
 */
export function createEditCommands(deps) {
  return {
    "job.setFields": jobSetFields(deps),
    "job.setSection": jobSetSection(deps),
    "job.log": jobLog(deps),
    "job.decide": jobDecide(deps),
    "job.addFile": jobFile(deps, true),
    "job.removeFile": jobFile(deps, false),
    "job.setCharter": jobSetCharter(deps),
  };
}

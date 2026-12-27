// The lease commands: `session.takeover`, `state.set` and `role.show` (api
// `commands/sessions.md`; behaviour `runs-sessions.md` "Role leases" and
// `roles.md` "Instructions"; plugin `host.md` section 4).

import fs from "node:fs/promises";
import path from "node:path";
import { assembleRole } from "../../assembler/index.js";
import {
  findJob,
  loadJob,
  openProjectOf,
  policyProjectOf,
  projectTasksOf,
} from "../../records/jobs.js";
import {
  holderOf,
  leaseKey,
  leaseRow,
  takeLease,
} from "../../records/leases.js";
import { now, readRecord, runPlace } from "../../records/runs.js";
import { CommandError } from "../../registry/errors.js";
import { parseDocument } from "../../store/documents/index.js";
import { db, tz } from "../commands.js";
import { message } from "../lifecycle.js";

/**
 * @typedef {import("../../server/handlers.js").Handler} Handler
 * @typedef {import("node:sqlite").DatabaseSync} Db
 *
 * @typedef {object} Instructions What `role.show` assembles from.
 * @property {import("../../layers/index.js").Resolution} resolution
 * @property {import("../../layers/index.js").Layer} core
 * @property {string} configDir Holds `profile.md`.
 *
 * @typedef {import("../commands.js").SessionsDeps} LeaseDeps Without
 *   `instructions`, `role.show` answers like a stub.
 */

/** The yolo worker's environment text (instructions README 2.7). */
const YOLO_FILE = new URL(
  "../../../../content/templates/yolo.md",
  import.meta.url,
);

/** `STATE.md` limit (data `documents.md` 2). */
const STATE_MAX_BYTES = 32 * 1024;

/**
 * @param {Db} d
 * @param {string} id
 * @returns {Record<string, any> | null}
 */
const sessionRow = (d, id) =>
  /** @type {any} */ (
    d.prepare("SELECT * FROM sessions WHERE id = ?").get(id)
  ) ?? null;

/**
 * The registry `Lease` of a held lease.
 * @param {LeaseDeps} deps
 * @param {string} key
 */
function leaseOut(deps, key) {
  const row = /** @type {NonNullable<ReturnType<typeof leaseRow>>} */ (
    leaseRow(db(deps), key)
  );
  return {
    role: row.role,
    session: row.session,
    since: now({ nowMs: () => row.acquired_at }, tz(deps)),
  };
}

/**
 * @param {LeaseDeps} deps
 * @param {string} job
 */
async function jobPlace(deps, job) {
  const place = await findJob(deps.dataDir, job);
  if (!place) throw new CommandError("not_found", `Job ${job} does not exist.`);
  return place;
}

/**
 * Moves a coordinator lease to session `me`, free or held (`session.takeover`
 * and `session.register` with `takeover`): the previous holder is marked
 * superseded and gets a notice, and the host routes the role to `me`.
 * @param {LeaseDeps} deps
 * @param {import("../../server/handlers.js").HandlerContext} ctx
 * @param {string} me
 * @param {string} role
 * @param {string | null | undefined} job
 * @returns {Promise<{ lease: ReturnType<typeof leaseOut>, previous: string | null }>}
 */
export async function moveLease(deps, ctx, me, role, job) {
  const d = db(deps);
  const row = /** @type {Record<string, any>} */ (sessionRow(d, me));
  const key = /** @type {string} */ (leaseKey(role, job));
  const before = leaseRow(d, key);
  const previous =
    before?.session === me ? before.previous : (before?.session ?? null);
  if (before?.session !== me) {
    const actor = /** @type {string} */ (ctx.actor);
    await ctx.write({
      job: job ?? undefined,
      rows(tx) {
        const events = [
          /** @type {any} */ (takeLease(tx.db, key, me, tx.nowMs, actor)),
        ];
        // The previous holder stays live in its host until the user closes
        // it, but is shown `superseded`; the taker is no longer one.
        tx.db
          .prepare(
            "UPDATE sessions SET end_reason = NULL, rev = rev + 1 WHERE id = ? AND end_reason = 'superseded'",
          )
          .run(me);
        if (previous) {
          tx.db
            .prepare(
              "UPDATE sessions SET end_reason = 'superseded', rev = rev + 1 WHERE id = ? AND state IN ('starting', 'live', 'lost')",
            )
            .run(previous);
        }
        if (previous) {
          events.push(
            message(tx, {
              mailbox: `session:${previous}`,
              kind: "notice",
              from: `session:${me}`,
              actor,
              row,
              body: `Session ${row.name} took over ${key}. Stop acting as ${role}.`,
            }),
          );
        }
        return { events };
      },
    });
    const prevRef = previous ? sessionRow(d, previous)?.host_ref : null;
    if (prevRef) {
      // The host moves its own routing; failing that, the mailbox still works.
      try {
        const res = await deps.plugins.call(row.host, "whoami", {
          env: {},
          takeover_of: JSON.parse(prevRef),
        });
        if (res?.ok !== true) {
          deps.log?.(
            `session.takeover ${key}: ${row.host} whoami: ${res?.code ?? "failed"}`,
            null,
          );
        }
      } catch (err) {
        deps.log?.(`session.takeover ${key}: ${row.host} whoami failed`, err);
      }
    }
  }
  return { lease: leaseOut(deps, key), previous };
}

/**
 * @param {LeaseDeps} deps
 * @returns {Handler}
 */
function sessionTakeover(deps) {
  return async (args, ctx) => {
    const me = ctx.caller.session;
    if (me === undefined) {
      throw new CommandError("forbidden", "Takeover needs a session token.");
    }
    if (args.role === "job_orchestrator" && !args.job) {
      throw new CommandError("usage", "A job_orchestrator takeover needs job.");
    }
    if (args.job) await jobPlace(deps, args.job);
    const d = db(deps);
    const row = /** @type {Record<string, any>} */ (sessionRow(d, me));
    if (
      row.role !== args.role ||
      (args.role === "job_orchestrator" && row.job !== args.job)
    ) {
      throw new CommandError(
        "forbidden",
        `A ${row.role} session cannot take over ${args.role}${args.job ? ` of ${args.job}` : ""}.`,
      );
    }
    const key = /** @type {string} */ (leaseKey(args.role, args.job));
    const { lease, previous } = await moveLease(
      deps,
      ctx,
      me,
      args.role,
      args.job,
    );
    const ack = /** @type {any} */ (
      d
        .prepare("SELECT acked_seq FROM acks WHERE mailbox = ?")
        .get(`role:${key}`)
    );
    return {
      lease,
      previous,
      acked_seq: ack?.acked_seq ?? 0,
    };
  };
}

/**
 * @param {LeaseDeps} deps
 * @returns {Handler}
 */
function stateSet(deps) {
  return async (args, ctx) => {
    const c = ctx.caller;
    if (
      c.credential !== "user" &&
      (c.session === undefined ||
        holderOf(db(deps), "orchestrator") !== c.session)
    ) {
      throw new CommandError(
        "forbidden",
        "Only the orchestrator lease holder or the user may set STATE.md.",
      );
    }
    if (Buffer.byteLength(args.text, "utf8") > STATE_MAX_BYTES) {
      throw new CommandError("invalid", "STATE.md is limited to 32 KiB.");
    }
    const file = path.join(deps.dataDir, "STATE.md");
    /** @type {string} */
    let rev = "";
    await ctx.write({
      async documents(docs) {
        rev = (
          await docs.write(file, args.text, "Handover", {
            expectRev: args.expect_rev,
          })
        ).rev;
      },
      rows: () => ({
        result: { rev },
        events: [
          {
            type: "state.changed",
            actor: /** @type {string} */ (ctx.actor),
            data: { rev },
          },
        ],
      }),
    });
    return { rev };
  };
}

/**
 * Unread messages in the boxes a session reads.
 * @param {Db} d
 * @param {string} session
 */
function unread(d, session) {
  const boxes = [
    `session:${session}`,
    .../** @type {any[]} */ (
      d.prepare("SELECT role FROM role_leases WHERE session = ?").all(session)
    ).map((r) => `role:${r.role}`),
  ];
  const row = /** @type {any} */ (
    d
      .prepare(
        `SELECT COUNT(*) AS n FROM messages m
         WHERE m.mailbox IN (SELECT value FROM json_each(?))
           AND m.seq > COALESCE((SELECT acked_seq FROM acks a WHERE a.mailbox = m.mailbox), 0)`,
      )
      .get(JSON.stringify(boxes))
  );
  return row.n;
}

/**
 * @param {string} file
 * @returns {Promise<string | null>}
 */
async function readOptional(file) {
  try {
    return await fs.readFile(file, "utf8");
  } catch (err) {
    if (/** @type {any} */ (err)?.code === "ENOENT") return null;
    throw err;
  }
}

/**
 * The footer entry for a project's background file: its absolute path when
 * `notes/background.md` exists on the project job, else nothing.
 * @param {LeaseDeps} deps
 * @param {string | null} project The project job id, or null.
 * @returns {Promise<Record<string, string>>}
 */
async function backgroundField(deps, project) {
  const place = project ? await findJob(deps.dataDir, project) : null;
  if (!place) return {};
  const file = path.join(place.dir, "notes", "background.md");
  try {
    if (!(await fs.stat(file)).isFile()) return {};
  } catch (err) {
    if (/** @type {any} */ (err)?.code === "ENOENT") return {};
    throw err;
  }
  return { "Project background": file };
}

/**
 * The footer values of a role (behaviour `roles.md`); `none` for what the
 * caller has no value for, such as the user reading a worker's text.
 * @param {LeaseDeps} deps
 * @param {string} role
 * @param {Record<string, any> | null} row The caller's session.
 * @param {string | undefined} job
 * @param {string | undefined} [runArg] A worker's run when the caller has
 *   no session (`role.show` `run`).
 * @returns {Promise<import("../../assembler/assemble.js").FooterValues>}
 */
async function footer(deps, role, row, job, runArg) {
  const d = db(deps);
  const none = "none";
  const session = row?.id ?? none;
  const mail = row ? unread(d, row.id) : 0;
  const jobId = row?.job ?? job;
  const place = jobId ? await findJob(deps.dataDir, jobId) : null;
  switch (role) {
    case "orchestrator":
      return {
        Session: session,
        Lease: holderOf(d, "orchestrator") ?? none,
        "Unread mail": mail,
      };
    case "job_orchestrator": {
      // A project's orchestrator also covers its tasks (roles.md).
      const isProject =
        place &&
        (await loadJob(/** @type {any} */ (deps), place))?.front.type ===
          "project";
      const tasks = isProject
        ? await projectTasksOf(
            /** @type {any} */ (deps),
            /** @type {string} */ (jobId),
          )
        : null;
      return {
        Session: session,
        Job: jobId ?? none,
        Charter: place ? path.join(place.dir, "charter.md") : none,
        ...(tasks ? { Tasks: tasks.length ? tasks.join(", ") : none } : {}),
        ...(await backgroundField(deps, isProject ? (jobId ?? null) : null)),
        "Unread mail": mail,
      };
    }
    case "worker": {
      const runId = row ? row.run : runArg;
      const run = place && runId ? runPlace(place.dir, runId) : null;
      const record = run ? await readRecord(deps.store, run) : null;
      return {
        Session: session,
        Job: jobId ?? none,
        Run: runId ?? none,
        Brief: run?.brief ?? none,
        Report: run?.report ?? none,
        Work: run ? path.join(run.dir, "work") : none,
        ...(await backgroundField(
          deps,
          jobId ? await openProjectOf(/** @type {any} */ (deps), jobId) : null,
        )),
        ...(record?.mode && record.mode !== "standard"
          ? { Mode: record.mode }
          : {}),
      };
    }
    default:
      return { Session: session, Source: none, Cursor: none };
  }
}

/**
 * The playbook text of a job's type, or null.
 * @param {LeaseDeps} deps
 * @param {Instructions} ins
 * @param {string} type
 */
async function playbookOf(deps, ins, type) {
  const file = /** @type {any} */ (deps.jobTypes?.(type))?.playbook;
  const resource = ins.resolution.jobTypes.get(type);
  if (typeof file !== "string" || !resource?.path) return null;
  const text = await readOptional(
    path.resolve(path.dirname(resource.path), file),
  );
  return text === null ? null : { type, text };
}

/**
 * @param {LeaseDeps} deps
 * @returns {Handler}
 */
function roleShow(deps) {
  return async (args, ctx) => {
    const ins = deps.instructions;
    if (!ins) {
      throw new CommandError("internal", "role.show has no instructions.");
    }
    const c = ctx.caller;
    const row = c.session ? sessionRow(db(deps), c.session) : null;
    if (args.run !== undefined && args.job === undefined) {
      throw new CommandError("usage", "run needs job.");
    }
    if (args.run !== undefined && !row) {
      const place = await jobPlace(deps, args.job);
      if (!(await readRecord(deps.store, runPlace(place.dir, args.run)))) {
        throw new CommandError(
          "not_found",
          `Run ${args.run} of job ${args.job} does not exist.`,
        );
      }
    }
    const values = await footer(deps, args.role, row, args.job, args.run);
    // A worker of a yolo run reads the environment text (roles.md).
    if (args.role === "worker" && values.Mode === "yolo") {
      const profile = await readOptional(
        path.join(ins.configDir, "profile.md"),
      );
      return assemble({
        resolution: ins.resolution,
        core: ins.core,
        role: args.role,
        profile,
        footer: values,
        environment: await fs.readFile(YOLO_FILE, "utf8"),
      });
    }
    let playbook = null;
    let charter = null;
    let jobType = null;
    if (args.job) {
      const place = await jobPlace(deps, args.job);
      const job = await loadJob(/** @type {any} */ (deps), place);
      const type = job?.front.type;
      if (typeof type === "string") jobType = type;
      if (typeof type === "string")
        playbook = await playbookOf(deps, ins, type);
      if (args.role === "job_orchestrator") {
        const read = await deps.store.read(path.join(place.dir, "charter.md"));
        if (read) {
          const doc = parseDocument(read.text, "Charter");
          const body = (/** @type {string} */ name) =>
            doc.sections.find((s) => s.name === name)?.body ?? "";
          charter = {
            instructions: body("Instructions"),
            current_state: body("Current state"),
          };
        }
      }
    }
    const profile = await readOptional(path.join(ins.configDir, "profile.md"));
    const jobId = row?.job ?? args.job;
    const project = jobId
      ? await policyProjectOf(/** @type {any} */ (deps), jobId)
      : null;
    return assemble({
      resolution: ins.resolution,
      core: ins.core,
      role: args.role,
      direct: await deps.directWork?.(project ?? undefined),
      profile,
      playbook,
      jobType,
      // The footer omits Mode for a standard run; a run named by the footer exists.
      mode:
        args.role === "worker" && values.Run !== "none"
          ? String(values.Mode ?? "standard")
          : null,
      charter,
      footer: values,
    });
  };
}

/**
 * `assembleRole`, with a layer rule broken as `invalid`.
 * @param {import("../../assembler/assemble.js").AssembleInput} input
 */
function assemble(input) {
  try {
    return assembleRole(input);
  } catch (err) {
    const rule = /** @type {any} */ (err)?.rule;
    if (typeof rule === "string") {
      throw new CommandError("invalid", /** @type {Error} */ (err).message, {
        rule,
      });
    }
    throw err;
  }
}

/** The commands `createLeaseCommands` answers. */
export const LEASE_COMMANDS = Object.freeze([
  "session.takeover",
  "state.set",
  "role.show",
]);

/**
 * @param {LeaseDeps} deps
 * @returns {Record<string, Handler>}
 */
export function createLeaseCommands(deps) {
  return {
    "session.takeover": sessionTakeover(deps),
    "state.set": stateSet(deps),
    "role.show": roleShow(deps),
  };
}

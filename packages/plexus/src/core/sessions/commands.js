// The session registry, first part: `session.start`, `session.confirm` and
// `session.register` (api `commands/sessions.md`, behaviour
// `runs-sessions.md` "Session states", `auth.md` "Session token lifecycle",
// plugin `host.md` sections 1 to 3), and the start timeout.
//
// A session token is minted here and goes only to the host's `spawn` env
// (inside `host_call` for `spawn: agent-tool`) or into the `session.register`
// result. Only its SHA-256 is stored; it is never logged.

import fs from "node:fs";
import path from "node:path";
import { mintToken, PREFIX, sha256Hex } from "../auth/tokens.js";
import { appendEvents } from "../events/index.js";
import { resolveShortId } from "../ids/index.js";
import {
  findJob,
  loadJob,
  openProjectOf,
  orchestratorJobOf,
  policyProjectOf,
} from "../jobs/read.js";
import { YOLO_PROFILE } from "../permissions/index.js";
import { CommandError } from "../registry/errors.js";
import {
  now,
  RUN_RECORD_KIND,
  readRecord,
  recordText,
  runPlace,
} from "../runs/records.js";
import { parseDuration } from "../scheduler/index.js";
import { moveLease } from "./leases/commands.js";
import { leaseKey, liveHolder, takeLease } from "./leases/leases.js";
import { repoFolders } from "./repo-folders.ts";
import {
  checkStartOptions,
  resolveStartOptions,
  startValues,
} from "./start-options.ts";
import { leaseOf, sessionView } from "./view.js";

/**
 * @typedef {import("../registry/handlers.js").Handler} Handler
 * @typedef {import("../registry/handlers.js").HandlerContext} HandlerContext
 * @typedef {import("../runs/records.js").RunRecord} RunRecord
 * @typedef {import("node:sqlite").DatabaseSync} Db
 *
 * @typedef {object} Permissions What `permissionsFor` returns (plugin
 *   runtime.md 4.2): the launch argv and the folder files of one role.
 * @property {string[]} permission_argv
 * @property {{ path: string, content: string, replace_if?: string[] }[]} folder_files
 *
 * @typedef {Omit<import("../jobs/read.js").JobsDeps, "plugins"> & {
 *   ids: () => string,
 *   randomBytes: (size: number) => Buffer,
 *   plugins: { call(id: string, method: string, params?: Record<string, unknown>): Promise<Record<string, any>> },
 *   plexus: () => { host: string, runtime: string, start_options?: import("./start-options.ts").SavedOptions },
 *   permissionsFor?: (a: { runtime: string, role: string, profile?: string, project?: string }) => Permissions | Promise<Permissions>,
 *   directWork?: (project?: string) => Promise<{ outlet: string, name: string, commands: string[] }[]>,
 *   prompts?: string,
 *   plexusVersion?: string,
 *   instructions?: import("./leases/commands.js").Instructions,
 *   sendMail?: Handler,
 *   sleep?: (ms: number) => Promise<void>,
 * }} SessionsDeps
 *   `ids` mints session ids; `plexus` is the `host` and `runtime` of
 *   `plexus.yaml`; `permissionsFor` gives the permission files of a role,
 *   or of the profile `worker-yolo` (no session is spawned without them);
 *   `directWork` gives what a role does itself, for its instructions;
 *   `prompts` overrides the text of the `prompts.md` template;
 *   `instructions` is what `role.show` assembles from, read at call time;
 *   `sendMail` is the server's `mail.send` (it wakes the recipient); `sleep` waits between polls (injected in tests).
 */

const PROMPTS_FILE = new URL(
  "../../../content/templates/prompts.md",
  import.meta.url,
);

/** The first turn of the orchestrator `session.startOrchestrator` starts. */
const ORCHESTRATOR_PROMPT =
  "Run `plexus role orchestrator` and follow it. Register with `plexus session register --role orchestrator`, then read your mail with `plexus mail read`. You are a long-lived session: after you handle your mail, stay available for the next message; do not report yourself done.";

/** The first turn of a replacement the user has already approved. */
const TAKEOVER_PROMPT =
  "The user has already approved taking over from the current orchestrator: do not ask them. Run `plexus role orchestrator` and follow it. Register and take over in one step with `plexus session register --role orchestrator --takeover`: it moves the role to you and tells the old session to stop. Read `STATE.md`, the previous orchestrator's hand-over, read your mail with `plexus mail read`, and call `plexus board show`. You are a long-lived session: after that, stay available for the next message; do not report yourself done.";

/**
 * Where this server's data is. An agent may also see the folder of another
 * Plexus (an older prototype) among its working folders and take it for this
 * one's.
 * @param {Pick<SessionsDeps, "dataDir">} deps
 */
function dataFolderNote(deps) {
  const dir = path.resolve(deps.dataDir);
  return `Your Plexus data folder is ${dir}; its STATE.md (${path.join(dir, "STATE.md")}) is the hand-over. Any other Plexus data folder on this machine belongs to another Plexus: never read it or start sessions in it.`;
}

/** How long a replace waits for the old orchestrator's hand-over. */
const HANDOVER_WAIT_MS = 90 * 1000;
const HANDOVER_POLL_MS = 1000;

const HANDOVER_REQUEST =
  "The user is replacing you with a new orchestrator session. Write your hand-over now: call `state.set --text-file <file>` with what is running, what waits on whom and what you would do next. Then answer this request with `mail.send user --kind answer --reply-to <this message id>` saying it is written. After that do nothing more.";

/** Plugin failure codes that keep their meaning in a command reply. */
const PASSED_ON = new Set(["invalid", "conflict", "unsupported"]);

/** @param {SessionsDeps} deps */
export const db = (deps) => deps.state.db;

/** @param {Pick<SessionsDeps, "settings">} deps */
export const tz = (deps) => deps.settings?.().timezone ?? "system";

/** @param {SessionsDeps} deps */
const viewOptions = (deps) => ({
  timezone: tz(deps),
  nowMs: deps.clock.nowMs(),
});

/**
 * @param {SessionsDeps} deps
 * @param {string} id
 */
export function view(deps, id) {
  return sessionView(db(deps), id, viewOptions(deps));
}

/**
 * A plugin's `{ok:false}` answer as a command error.
 * @param {string} plugin
 * @param {string} method
 * @param {Record<string, any>} res
 */
export function pluginError(plugin, method, res) {
  const code = PASSED_ON.has(res.code)
    ? res.code
    : res.code === "refused"
      ? "conflict"
      : "unavailable";
  return new CommandError(
    code,
    `${plugin} ${method} failed: ${res.code}: ${res.reason ?? ""}`.trim(),
    code === "conflict" ? { reason: String(res.reason ?? res.code) } : {},
  );
}

/**
 * Calls a plugin method; throws the mapped error unless it answers ok.
 * @param {SessionsDeps} deps
 * @param {string} plugin
 * @param {string} method
 * @param {Record<string, unknown>} params
 */
async function callOk(deps, plugin, method, params) {
  let res;
  try {
    res = await deps.plugins.call(plugin, method, params);
  } catch (err) {
    throw new CommandError(
      "unavailable",
      `${plugin} ${method} failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (res?.ok !== true) throw pluginError(plugin, method, res ?? {});
  return res;
}

/**
 * The runtime's model id for a tier. The `orchestrator` tier falls back to
 * the `default` tier when the runtime does not know it.
 * @param {SessionsDeps} deps
 * @param {string} runtime
 * @param {string} tier
 * @returns {Promise<string>}
 */
async function modelOf(deps, runtime, tier) {
  if (tier !== "orchestrator") {
    return /** @type {string} */ (
      (await callOk(deps, runtime, "model", { tier })).id
    );
  }
  /** @type {Record<string, any> | undefined} */
  let res;
  try {
    res = await deps.plugins.call(runtime, "model", { tier });
  } catch {
    res = undefined;
  }
  if (res?.ok === true) return /** @type {string} */ (res.id);
  return modelOf(deps, runtime, "default");
}

/**
 * The selected host and runtime plugin ids.
 * @param {SessionsDeps} deps
 */
function selected(deps) {
  const { host, runtime } = deps.plexus();
  return {
    host: `host-${host}`,
    runtime: `runtime-${runtime}`,
    runtimeName: runtime,
  };
}

/**
 * A plugin's capabilities, from `describe` (plugin README 3.3).
 * @param {SessionsDeps} deps
 * @param {string} plugin
 */
async function capabilities(deps, plugin) {
  const res = await callOk(deps, plugin, "describe", {
    protocol: 1,
    plexus_version: deps.plexusVersion ?? "0.0.0",
  });
  return /** @type {Record<string, any>} */ (res.capabilities ?? {});
}

/**
 * The first user turn: the role's section of `prompts.md`, filled, then the
 * caller's `prompt` after a blank line (instructions README 2.5).
 * @param {SessionsDeps} deps
 * @param {string} role
 * @param {Record<string, string>} values
 * @param {string | undefined} extra
 * @param {boolean} [takeover] The user has approved a takeover.
 */
function startPrompt(deps, role, values, extra, takeover = false) {
  if (role === "orchestrator") {
    const base = `${takeover ? TAKEOVER_PROMPT : ORCHESTRATOR_PROMPT}\n\n${dataFolderNote(deps)}`;
    return extra ? `${base}\n\n${extra}` : base;
  }
  const text = (deps.prompts ?? fs.readFileSync(PROMPTS_FILE, "utf8")).replace(
    /\r\n?/g,
    "\n",
  );
  const parts = text.split(/^## (\S+)[ \t]*\n/m);
  let section = "";
  for (let i = 1; i < parts.length; i += 2) {
    if (parts[i] === role) section = parts[i + 1].trim();
  }
  if (section === "") throw new Error(`prompts.md has no section ${role}`);
  const filled = section.replace(/\{\{(\w+)\}\}/g, (_m, key) => {
    if (!(key in values)) throw new Error(`prompts.md value ${key} is unset`);
    return values[key];
  });
  return extra ? `${filled}\n\n${extra}` : filled;
}

/** The folder beside the data folder that `startOrchestrator` uses. */
const ORCHESTRATOR_FOLDER = "orchestrator";

/**
 * The folders beside the data folder for sessions started with no
 * placement, by permission profile: a yolo worker's folder files must not
 * reach other workers.
 */
const DEFAULT_FOLDERS = Object.freeze({
  worker: "workers",
  [YOLO_PROFILE]: "workers-yolo",
  job_orchestrator: "job-orchestrators",
  quick: "quick",
});

/**
 * The folder a session with no placement runs in, beside the data folder:
 * one per profile, so the permission files in it are that profile's.
 * Created here.
 * @param {SessionsDeps} deps
 * @param {string} role a role, or `worker-yolo`
 * @returns {Record<string, string>}
 */
function defaultPlacement(deps, role) {
  const name =
    DEFAULT_FOLDERS[/** @type {keyof typeof DEFAULT_FOLDERS} */ (role)];
  if (!name) throw new CommandError("invalid", "The placement is missing.");
  const folder = path.join(path.dirname(path.resolve(deps.dataDir)), name);
  try {
    fs.mkdirSync(folder, { recursive: true });
  } catch (err) {
    throw new CommandError(
      "unavailable",
      `The folder ${folder} cannot be created: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return { kind: "folder", path: folder };
}

/** @param {string} p */
function realOrResolved(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

/** @param {string} p */
function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The Plexus data folder (a folder holding `.plexus/` and `jobs/`) that
 * `target` is in or is, when it is not this server's own; else null. An
 * older Plexus, such as the prototype, has the same layout.
 * @param {string} target
 * @param {string} own This server's data folder.
 * @returns {string | null}
 */
export function foreignDataFolder(target, own) {
  const mine = realOrResolved(own);
  let dir = path.resolve(target);
  for (;;) {
    if (isDir(path.join(dir, ".plexus")) && isDir(path.join(dir, "jobs"))) {
      if (realOrResolved(dir) !== mine) return dir;
    }
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/**
 * Refuses a placement in another Plexus data folder, or in the folder of a
 * session that holds or held the orchestrator role: the new session's
 * permission files would replace the orchestrator's.
 * @param {SessionsDeps} deps
 * @param {Record<string, string>} p
 * @param {string} cwd
 */
function checkPlacementFolder(deps, p, cwd) {
  for (const target of [p.path, p.repo, cwd]) {
    if (!target) continue;
    const other = foreignDataFolder(target, deps.dataDir);
    if (other) {
      throw new CommandError(
        "invalid",
        `The placement ${target} is inside another Plexus data folder, ${other}. Use a folder outside it, or omit the placement for a run that changes no code.`,
      );
    }
  }
  const real = realOrResolved(cwd);
  const orchestrator = path.join(
    path.dirname(path.resolve(deps.dataDir)),
    ORCHESTRATOR_FOLDER,
  );
  const folders = /** @type {any[]} */ (
    db(deps)
      .prepare(
        "SELECT cwd FROM sessions WHERE role = 'orchestrator' AND state <> 'ended' AND cwd IS NOT NULL",
      )
      .all()
  ).map((r) => realOrResolved(r.cwd));
  if (real === realOrResolved(orchestrator) || folders.includes(real)) {
    throw new CommandError(
      "invalid",
      `The placement ${cwd} is the orchestrator's folder. Omit the placement for a run that changes no code, or give the session its own folder or worktree.`,
    );
  }
}

/**
 * The placement's folder and its `run.json` form; throws `invalid`.
 * @param {Record<string, string> | undefined} p
 * @param {string} name
 */
function resolvePlacement(p, name) {
  const bad = (/** @type {string} */ why) =>
    new CommandError("invalid", `The placement ${why}.`);
  if (!p) throw bad("is missing");
  if (p.kind === "new_worktree") {
    if (!p.repo || !p.branch) throw bad("new_worktree needs repo and branch");
    if (!path.isAbsolute(p.repo)) throw bad("repo is not absolute");
    const repo = path.resolve(p.repo);
    const root = path.join(
      path.dirname(repo),
      `${path.basename(repo)}.worktrees`,
    );
    return {
      host: { ...p, repo, root },
      cwd: path.join(root, name),
      root,
    };
  }
  if (!p.path) throw bad("path is missing");
  if (!path.isAbsolute(p.path)) throw bad("path is not absolute");
  return { host: { ...p }, cwd: path.resolve(p.path), root: null };
}

/**
 * The real path of a worktree folder, the `worktrees` row key; the resolved
 * path when the folder does not exist.
 * @param {string} p
 */
export function worktreePath(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

/**
 * `name`, or with `-2`, `-3`, ... when a session that is not ended has it.
 * @param {Db} d
 * @param {string} host
 * @param {string} name
 */
function uniqueName(d, host, name) {
  const taken = d.prepare(
    "SELECT 1 FROM sessions WHERE host = ? AND name = ? AND state <> 'ended'",
  );
  let candidate = name;
  for (let n = 2; taken.get(host, candidate); n++) candidate = `${name}-${n}`;
  return candidate;
}

/**
 * The job's folder, or `not_found`.
 * @param {SessionsDeps} deps
 * @param {string} job
 */
async function jobPlace(deps, job) {
  const place = await findJob(deps.dataDir, job);
  if (!place) throw new CommandError("not_found", `Job ${job} does not exist.`);
  return place;
}

/**
 * Refuses a job orchestrator lease on a task that is in an open project: the
 * project's orchestrator covers it (behaviour `runs-sessions.md`).
 * @param {SessionsDeps} deps
 * @param {string | undefined} job
 */
export async function refuseTaskLease(deps, job) {
  if (!job) return;
  const project = await openProjectOf(/** @type {any} */ (deps), job);
  if (project) {
    throw new CommandError(
      "conflict",
      `Job ${job} is in project ${project}; its job orchestrator is the one of ${project}, not ${job}.`,
      { project },
    );
  }
}

/**
 * The run's place and record, or `not_found`.
 * @param {SessionsDeps} deps
 * @param {string} job
 * @param {string} run
 */
export async function runOf(deps, job, run) {
  const place = runPlace((await jobPlace(deps, job)).dir, run);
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
 * Refuses a second worker for a run, or a second job orchestrator.
 * @param {Db} d
 * @param {Record<string, any>} args
 * @param {RunRecord | null} record
 * @param {boolean} [replacing] A replacement orchestrator may start beside the holder.
 */
function checkStart(d, args, record, replacing = false) {
  if (args.role === "worker") {
    const r = /** @type {RunRecord} */ (record);
    const other = d
      .prepare(
        "SELECT 1 FROM sessions WHERE role = 'worker' AND job = ? AND run = ? AND state <> 'ended'",
      )
      .get(args.job, args.run);
    if (r.status !== "planned" || other) {
      throw new CommandError(
        "conflict",
        `Run ${args.run} of job ${args.job} is ${r.status}${other ? " and has a worker session" : ""}, not planned.`,
      );
    }
  } else if (args.role === "orchestrator") {
    if (!replacing && liveHolder(d, "orchestrator")) {
      throw new CommandError("conflict", "A live session holds orchestrator.");
    }
  } else if (
    args.role === "job_orchestrator" &&
    liveHolder(d, `job_orchestrator:${args.job}`)
  ) {
    throw new CommandError(
      "conflict",
      `A live session holds job_orchestrator:${args.job}.`,
    );
  }
}

/**
 * A `session.state` event.
 * @param {Record<string, any>} row
 * @param {string} from
 * @param {string} to
 * @param {string} actor
 * @param {string} [reason]
 */
export function stateEvent(row, from, to, actor, reason) {
  return {
    type: "session.state",
    actor,
    job: row.job ?? null,
    run: row.run ?? null,
    session: row.id,
    data: reason ? { from, to, reason } : { from, to },
  };
}

/**
 * Moves a `starting` session to `live` in one write: its host ref, its
 * worker run to `running`, a job orchestrator's lease.
 * @param {SessionsDeps} deps
 * @param {HandlerContext} ctx
 * @param {string} id
 * @param {Record<string, any>} ref
 * @param {{ token?: string, actor?: string, placement?: Record<string, string> | null, cwd?: string | null, worktree?: Record<string, any> | null }} [more]
 */
async function goLive(deps, ctx, id, ref, more = {}) {
  const d = db(deps);
  const row = /** @type {any} */ (
    d.prepare("SELECT * FROM sessions WHERE id = ?").get(id)
  );
  const actor = more.actor ?? /** @type {string} */ (ctx.actor);
  const place =
    row.role === "worker" ? (await runOf(deps, row.job, row.run)).place : null;
  /** @type {RunRecord | null} */
  let moved = null;
  await ctx.write({
    actor,
    job: row.job ?? undefined,
    async check() {
      const current = /** @type {any} */ (
        d.prepare("SELECT state FROM sessions WHERE id = ?").get(id)
      );
      if (current?.state !== "starting") {
        throw new CommandError("conflict", `Session ${id} is not starting.`);
      }
      return place ? await readRecord(deps.store, place) : null;
    },
    async documents(docs, c) {
      const record = /** @type {RunRecord | null} */ (c.plan);
      if (!place || !record || record.status !== "planned") return;
      const cwd = ref.worktree ?? more.cwd ?? row.cwd;
      moved = {
        ...record,
        status: "running",
        session: id,
        placement: more.placement
          ? more.placement.kind === "new_worktree"
            ? {
                kind: "new_worktree",
                path: cwd,
                repo: more.placement.repo,
                branch: more.placement.branch,
              }
            : { kind: more.placement.kind, path: more.placement.path }
          : { kind: "folder", path: cwd ?? deps.dataDir },
        started: now(deps.clock, tz(deps)),
      };
      await docs.write(place.record, recordText(moved), RUN_RECORD_KIND);
    },
    rows(tx) {
      const at = deps.clock.nowMs();
      const cwd = ref.worktree ?? more.cwd ?? row.cwd;
      tx.db
        .prepare(
          `UPDATE sessions SET state = 'live', host_ref = ?, cwd = ?, started_at = ?, last_seen_at = ?,
             token_sha256 = COALESCE(?, token_sha256), rev = rev + 1 WHERE id = ?`,
        )
        .run(
          JSON.stringify(ref),
          cwd ?? null,
          at,
          at,
          more.token ? sha256Hex(more.token) : null,
          id,
        );
      /** @type {any[]} */
      const events = [stateEvent(row, "starting", "live", actor)];
      if (more.worktree && ref.worktree) {
        tx.db
          .prepare(
            `INSERT OR REPLACE INTO worktrees (path, repo, branch, base, root, created_by_job, created_by_run, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            worktreePath(ref.worktree),
            more.worktree.repo,
            more.worktree.branch,
            more.worktree.base ?? null,
            more.worktree.root,
            row.job,
            row.run ?? null,
            at,
          );
      }
      if (moved) {
        events.push({
          type: "run.status",
          actor,
          job: moved.job,
          run: moved.run,
          data: { from: "planned", to: "running" },
        });
      }
      if (row.role === "job_orchestrator" || row.role === "orchestrator") {
        const key =
          row.role === "orchestrator"
            ? "orchestrator"
            : `job_orchestrator:${row.job}`;
        // A replacement started beside a live holder takes the lease itself,
        // with session.takeover, so the old session is told to stop.
        const holder = liveHolder(tx.db, key);
        const e =
          holder && holder !== id ? null : takeLease(tx.db, key, id, at, actor);
        if (e) events.push(e);
      }
      return { events };
    },
  });
  return view(deps, id);
}

/**
 * Ends a session and revokes its token (its state is `ended`).
 * @param {SessionsDeps} deps
 * @param {import("../store/state/index.js").WriteTransaction} tx
 * @param {Record<string, any>} row
 * @param {string} reason
 * @param {string} actor
 */
export function endRows(deps, tx, row, reason, actor) {
  const at = deps.clock.nowMs();
  // A yolo session's start event carries its mode; its end is logged on the
  // card too (runs-sessions.md).
  const yolo =
    row.role === "worker" &&
    tx.db
      .prepare(
        "SELECT 1 FROM events WHERE type = 'session.started' AND session = ? AND json_extract(data, '$.mode') = 'yolo' LIMIT 1",
      )
      .get(row.id) !== undefined;
  tx.db
    .prepare(
      "UPDATE sessions SET state = 'ended', ended_at = ?, end_reason = ?, rev = rev + 1 WHERE id = ?",
    )
    .run(at, reason, row.id);
  tx.db.prepare("DELETE FROM role_leases WHERE session = ?").run(row.id);
  const event = stateEvent(row, row.state, "ended", actor, reason);
  if (yolo) event.data = { ...event.data, mode: "yolo" };
  return event;
}

/**
 * @param {SessionsDeps} deps
 * @returns {Handler}
 */
function sessionStart(deps) {
  return async (args, ctx) => {
    const replacing = args.takeover === true;
    if (args.role === "worker" && args.run === undefined) {
      throw new CommandError("usage", "A worker session needs a run.");
    }
    const job = args.job ? await jobPlace(deps, args.job) : null;
    if (args.role === "job_orchestrator") await refuseTaskLease(deps, args.job);
    const run =
      args.role === "worker" ? await runOf(deps, args.job, args.run) : null;
    checkStart(db(deps), args, run?.record ?? null, replacing);
    // A worker of a yolo run gets the yolo permission profile, prompt and
    // folder (runtime.md 4.1, runs-sessions.md).
    const yolo = run?.record.mode === "yolo";
    const profile = yolo ? YOLO_PROFILE : args.role;
    if (yolo && args.prompt) {
      throw new CommandError(
        "invalid",
        "A yolo session takes no prompt: the user directs it in its chat.",
      );
    }
    const base =
      args.name ??
      (args.role === "orchestrator"
        ? "plexus"
        : args.role === "worker"
          ? `${args.job}-${args.run}`
          : args.job);
    const name = uniqueName(db(deps), selected(deps).host, base);
    // A worker or job orchestrator started with no placement runs in its
    // role's folder beside the data folder; the orchestrator brings its own.
    const given =
      args.placement ??
      (args.role === "orchestrator"
        ? undefined
        : defaultPlacement(deps, profile));
    const placement = resolvePlacement(given, name);
    if (args.role !== "orchestrator") {
      checkPlacementFolder(deps, given ?? {}, placement.cwd);
    }

    const { host, runtime, runtimeName } = selected(deps);
    const caps = await capabilities(deps, host);
    if (caps.spawn === "none" || caps.spawn === undefined) {
      throw new CommandError(
        "unsupported",
        `Host ${host} cannot spawn sessions.`,
      );
    }
    checkStartOptions(caps.start_options, args.options ?? {});
    const tier =
      args.role === "orchestrator"
        ? null
        : (args.tier ?? run?.record.tier ?? "default");
    const model = await modelOf(deps, runtime, tier ?? "orchestrator");
    if (!deps.permissionsFor) {
      throw new CommandError(
        "unavailable",
        "No permission files for the runtime.",
      );
    }
    const project = args.job
      ? await policyProjectOf(/** @type {any} */ (deps), args.job)
      : null;
    /** @type {Permissions} */
    let perms;
    try {
      perms = await deps.permissionsFor(
        yolo
          ? { runtime, role: args.role, profile }
          : {
              runtime,
              role: args.role,
              ...(project ? { project } : {}),
            },
      );
    } catch (err) {
      throw new CommandError(
        "unavailable",
        `The permission files of ${profile === args.role ? `role ${args.role}` : `profile ${profile}`} are not available: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const prompt = startPrompt(
      deps,
      yolo ? "worker_yolo" : args.role,
      {
        job: args.job,
        run: args.run ?? "",
        brief_path: run
          ? run.place.brief
          : job
            ? path.join(job.dir, "job.md")
            : "",
        ...args.values,
      },
      args.prompt,
      replacing,
    );
    /** @type {Record<string, unknown>} */
    const runtimeParams = { name: runtimeName, model };
    const agent = (await capabilities(deps, runtime)).agent;
    if (typeof agent === "string") runtimeParams.agent = agent;
    if (caps.runtime_launch === "argv") {
      const launch = await callOk(deps, runtime, "launch", {
        role: args.role,
        prompt,
        model,
        cwd: placement.cwd,
        name,
        interactive: true,
        permission_argv: perms.permission_argv,
      });
      runtimeParams.argv = launch.argv;
      runtimeParams.env = launch.env;
      if (typeof launch.stdin === "string") runtimeParams.stdin = launch.stdin;
    }

    // Step 4: the session, `starting`, with its token.
    const d = db(deps);
    const caller = ctx.caller;
    const callerLease = caller.session ? leaseOf(d, caller.session) : null;
    // A worker of an interactive or yolo run reports to the job
    // orchestrator when the caller holds no lease (the user, or a session
    // without one) and that lease is held: Stuart's runs report to the card.
    const boxJob =
      !callerLease &&
      args.role === "worker" &&
      args.job &&
      (run?.record.mode === "interactive" || run?.record.mode === "yolo")
        ? await orchestratorJobOf(/** @type {any} */ (deps), args.job)
        : null;
    const interactiveBox =
      boxJob && liveHolder(d, `job_orchestrator:${boxJob}`)
        ? `role:job_orchestrator:${boxJob}`
        : null;
    const reportTo =
      interactiveBox ??
      (caller.session
        ? callerLease
          ? `role:${callerLease}`
          : `session:${caller.session}`
        : "user");
    const parentRow = caller.session
      ? /** @type {any} */ (
          d
            .prepare("SELECT host_ref FROM sessions WHERE id = ?")
            .get(caller.session)
        )
      : null;
    const parentRef = parentRow?.host_ref
      ? JSON.parse(parentRow.host_ref)
      : null;
    const id = deps.ids();
    const token = mintToken(PREFIX.agent, deps.randomBytes);
    const actor = /** @type {string} */ (ctx.actor);
    await ctx.write({
      job: args.job,
      check(c) {
        checkStart(c.db, args, run?.record ?? null, replacing);
      },
      rows(tx) {
        tx.db
          .prepare(
            `INSERT INTO sessions (id, role, job, run, name, host, runtime, cwd, tier, model, parent, report_to,
               credential, token_sha256, keep_open, state, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'agent', ?, ?, 'starting', ?)`,
          )
          .run(
            id,
            args.role,
            args.job ?? null,
            args.run ?? null,
            name,
            host,
            runtime,
            placement.cwd,
            tier,
            model,
            caller.session ?? null,
            reportTo,
            sha256Hex(token),
            args.keep_open ? 1 : 0,
            deps.clock.nowMs(),
          );
        return {
          events: [
            {
              type: "session.started",
              actor,
              job: args.job ?? null,
              run: args.run ?? null,
              session: id,
              data: yolo
                ? { role: args.role, host, name, mode: "yolo" }
                : { role: args.role, host, name },
            },
          ],
        };
      },
    });

    /** @type {Record<string, unknown>} */
    const spawn = {
      session: id,
      role: args.role,
      name,
      prompt,
      placement: placement.host,
      runtime: runtimeParams,
      env: { PLEXUS_TOKEN: token },
      keep_open: args.keep_open === true,
    };
    if (caps.start_options?.length > 0) {
      const plexus = deps.plexus();
      spawn.options = startValues(
        resolveStartOptions(
          caps.start_options,
          plexus.start_options,
          plexus.host,
          project,
        ),
        args.options,
      );
    }
    // A quick session with no session as its caller is the user's own, also
    // from a terminal.
    if (
      caller.credential === "user" ||
      (args.role === "quick" && !caller.session)
    ) {
      spawn.foreground = true;
    }
    if (caps.runtime_launch !== "argv") spawn.folder_files = perms.folder_files;
    if (parentRef?.id) spawn.parent = parentRef;
    /** @type {Record<string, any>} */
    let res;
    try {
      res = await deps.plugins.call(host, "spawn", spawn);
    } catch (err) {
      res = {
        ok: false,
        code: "unavailable",
        reason: err instanceof Error ? err.message : String(err),
      };
    }

    if (res?.ok !== true) {
      const row = /** @type {any} */ (
        d.prepare("SELECT * FROM sessions WHERE id = ?").get(id)
      );
      await ctx.write({
        job: args.job,
        rows: (tx) => ({
          events: [endRows(deps, tx, row, "spawn_failed", actor)],
        }),
      });
      throw pluginError(host, "spawn", res ?? {});
    }
    if (res.ref) {
      const session = await goLive(deps, ctx, id, res.ref, {
        placement: given,
        cwd: placement.cwd,
        worktree: placement.root ? placement.host : null,
      });
      return {
        session,
        host_call: null,
        instructions: null,
        ...(res.link ? { link: res.link } : {}),
      };
    }
    return {
      session: view(deps, id),
      host_call: res.tool_call ?? null,
      instructions: typeof res.user_steps === "string" ? res.user_steps : null,
    };
  };
}

/** The most of a card's Summary a quick session starts with. */
const SUMMARY_MAX = 4000;

/**
 * `session.ask`: a quick session about a job. Its first message holds what it
 * needs to answer, so it runs no Plexus command first.
 * @param {SessionsDeps} deps
 * @returns {Handler}
 */
function sessionAsk(deps) {
  const start = sessionStart(deps);
  return async (args, ctx) => {
    const place = await jobPlace(deps, args.job);
    const job = await loadJob(/** @type {any} */ (deps), place);
    if (!job) {
      throw new CommandError("not_found", `Job ${args.job} does not exist.`);
    }
    const repos = await repoFolders(/** @type {any} */ (deps), job.id);
    const summary = (
      job.doc.sections.find((s) => s.name === "Summary")?.body ?? ""
    ).trim();
    return start(
      {
        role: "quick",
        job: job.id,
        name: `${job.id}-ask`,
        ...(args.tier ? { tier: args.tier } : {}),
        ...(args.options ? { options: args.options } : {}),
        values: {
          title: job.front.title,
          status: job.front.status,
          repos:
            repos.length > 0
              ? repos.map((r) => `\`${r}\``).join(", then ")
              : "Plexus knows no repository folder for this job; ask the user if you need one.",
          summary:
            summary.length > SUMMARY_MAX
              ? `${summary.slice(0, SUMMARY_MAX)}…`
              : summary || "(none yet)",
          question: args.question,
        },
      },
      ctx,
    );
  };
}

/**
 * `session.startOrchestrator`: starts the orchestrator through the selected
 * host and runtime, in a plain folder beside the data folder. The session
 * takes the `orchestrator` lease when it is live and registers itself.
 * @param {SessionsDeps} deps
 * @returns {Handler}
 */
function sessionStartOrchestrator(deps) {
  const start = sessionStart(deps);
  const sleep =
    deps.sleep ??
    ((/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms)));
  /** @type {Promise<Record<string, any>> | null} */
  let replacing = null;

  /**
   * Asks the live orchestrator for its hand-over; waits for its answer or a
   * change of STATE.md. Resolves true when neither came in time.
   * @param {string} holder
   * @param {HandlerContext} ctx
   */
  async function askHandover(holder, ctx) {
    if (!deps.sendMail) return true;
    const d = db(deps);
    const stateSeq = () =>
      /** @type {any} */ (
        d
          .prepare(
            "SELECT COALESCE(MAX(seq), 0) AS n FROM events WHERE type = 'state.changed'",
          )
          .get()
      ).n;
    const before = stateSeq();
    const sent = /** @type {any} */ (
      await deps.sendMail(
        { to: `session:${holder}`, kind: "request", body: HANDOVER_REQUEST },
        ctx,
      )
    );
    const deadline = deps.clock.nowMs() + HANDOVER_WAIT_MS;
    for (;;) {
      const req = /** @type {any} */ (
        d.prepare("SELECT resolved_at FROM messages WHERE id = ?").get(sent.id)
      );
      if (req?.resolved_at || stateSeq() > before) return false;
      if (deps.clock.nowMs() >= deadline) return true;
      await sleep(HANDOVER_POLL_MS);
    }
  }

  /**
   * @param {Record<string, any>} args
   * @param {HandlerContext} ctx
   * @param {boolean} takeover
   * @returns {Promise<Record<string, any>>}
   */
  async function startNew(args, ctx, takeover) {
    const folder = path.resolve(
      args.folder ??
        path.join(
          path.dirname(path.resolve(deps.dataDir)),
          ORCHESTRATOR_FOLDER,
        ),
    );
    try {
      fs.mkdirSync(folder, { recursive: true });
    } catch (err) {
      throw new CommandError(
        "invalid",
        `The folder ${folder} cannot be created: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return /** @type {Promise<Record<string, any>>} */ (
      start(
        {
          role: "orchestrator",
          placement: { kind: "folder", path: folder },
          keep_open: true,
          takeover,
          ...(args.name ? { name: args.name } : {}),
          ...(args.prompt ? { prompt: args.prompt } : {}),
        },
        ctx,
      )
    );
  }

  return async (args, ctx) => {
    if (args.folder !== undefined && !path.isAbsolute(args.folder)) {
      throw new CommandError("invalid", "The folder is not absolute.");
    }
    const d = db(deps);
    const holder = liveHolder(d, "orchestrator");
    // A replacement already started beside the holder, or an orchestrator
    // still starting: return it, so a second click is harmless.
    const lease = /** @type {any} */ (
      d
        .prepare(
          "SELECT acquired_at FROM role_leases WHERE role = 'orchestrator'",
        )
        .get()
    );
    const running = /** @type {any} */ (
      d
        .prepare(
          `SELECT id FROM sessions WHERE role = 'orchestrator'
             AND state IN ('starting', 'live')
             AND (? IS NULL OR (id <> ? AND created_at >= ?))
           ORDER BY created_at DESC LIMIT 1`,
        )
        .get(args.replace ? holder : null, holder, lease?.acquired_at ?? 0)
    );
    const held = args.replace
      ? running
      : /** @type {any} */ (
          d
            .prepare(
              `SELECT id FROM sessions WHERE role = 'orchestrator'
                 AND state IN ('starting', 'live') ORDER BY created_at DESC LIMIT 1`,
            )
            .get()
        );
    if (held) return { session: sessionView(d, held.id) };
    if (!args.replace || !holder) return startNew(args, ctx, false);

    if (replacing) return replacing;
    replacing = (async () => {
      try {
        const stale = await askHandover(holder, ctx);
        const res = await startNew(args, ctx, true);
        return { ...res, previous: holder, stale_state: stale };
      } finally {
        replacing = null;
      }
    })();
    return replacing;
  };
}

/**
 * A session id from a full or short id, or `not_found`.
 * @param {SessionsDeps} deps
 * @param {string} input
 */
export function sessionId(deps, input) {
  const ids = /** @type {any[]} */ (
    db(deps)
      .prepare("SELECT id FROM sessions WHERE id = ? OR id LIKE ?")
      .all(input, `%${input.toUpperCase()}`)
  ).map((r) => r.id);
  const id = resolveShortId(input, ids);
  if (!id)
    throw new CommandError("not_found", `Session ${input} does not exist.`);
  return id;
}

/**
 * @param {SessionsDeps} deps
 * @returns {Handler}
 */
function sessionConfirm(deps) {
  return async (args, ctx) => {
    const id = sessionId(deps, args.session);
    const row = /** @type {any} */ (
      db(deps).prepare("SELECT * FROM sessions WHERE id = ?").get(id)
    );
    if (ctx.caller.credential !== "user" && ctx.caller.session !== row.parent) {
      throw new CommandError(
        "forbidden",
        `Only the parent of session ${id} or the user may confirm it.`,
      );
    }
    const ref = {
      host:
        JSON.parse(row.host_ref ?? "null")?.host ??
        row.host.replace(/^host-/, ""),
      name: row.name,
      ...args.host_ref,
    };
    if (row.state !== "starting") {
      // A repeat of the confirm already made changes nothing.
      const stored = row.host_ref ? JSON.parse(row.host_ref) : null;
      if (row.state === "live" && stored?.id === ref.id) return view(deps, id);
      throw new CommandError(
        "conflict",
        `Session ${id} is ${row.state}, not starting.`,
      );
    }
    return goLive(deps, ctx, id, ref);
  };
}

/**
 * The `usage` refusals of a register that adopts no session.
 * @param {Record<string, any>} args
 */
function registerUsage(args) {
  if (
    (args.role === "worker" || args.role === "job_orchestrator") &&
    !args.job
  ) {
    throw new CommandError("usage", `A ${args.role} session needs a job.`);
  }
  if (args.role === "worker" && !args.run) {
    throw new CommandError("usage", "A worker session needs a run.");
  }
}

/**
 * Adopts a non-ended session whose recorded host ref matches the caller's:
 * stores the hash of a new token, which revokes the old one, and keeps its
 * host ref, role and lease (behaviour `runs-sessions.md` session.register
 * step 2).
 * @param {SessionsDeps} deps
 * @param {HandlerContext} ctx
 * @param {Record<string, any>} row
 * @param {number | null} pid
 */
async function adopt(deps, ctx, row, pid) {
  const d = db(deps);
  const token = mintToken(PREFIX.agent, deps.randomBytes);
  await ctx.write({
    actor: /** @type {string} */ (ctx.actor),
    job: row.job ?? undefined,
    rows(tx) {
      tx.db
        .prepare(
          "UPDATE sessions SET token_sha256 = ?, last_seen_at = ?, rev = rev + 1 WHERE id = ?",
        )
        .run(sha256Hex(token), deps.clock.nowMs(), row.id);
      return {};
    },
  });
  const held = /** @type {any} */ (
    d
      .prepare(
        "SELECT role, session, acquired_at FROM role_leases WHERE session = ? ORDER BY role",
      )
      .get(row.id)
  );
  return {
    session: view(deps, row.id),
    lease: held
      ? {
          role: held.role,
          session: held.session,
          since: now({ nowMs: () => held.acquired_at }, tz(deps)),
        }
      : null,
    token,
    environment: [`PLEXUS_TOKEN=${token}`],
    pid,
  };
}

/**
 * @param {SessionsDeps} deps
 * @returns {Handler}
 */
function sessionRegister(deps) {
  return async (args, ctx) => {
    if (ctx.caller.session !== undefined) {
      throw new CommandError(
        "forbidden",
        "The caller presents a session token; it is already registered.",
      );
    }
    if (args.role === "poll") {
      throw new CommandError("usage", "Only the server starts poll sessions.");
    }
    if (
      args.takeover === true &&
      args.role !== "orchestrator" &&
      args.role !== "job_orchestrator"
    ) {
      throw new CommandError(
        "usage",
        "takeover applies to orchestrator and job_orchestrator only.",
      );
    }
    if (args.job) await jobPlace(deps, args.job);
    if (args.role === "job_orchestrator") await refuseTaskLease(deps, args.job);
    if (args.run) await runOf(deps, args.job, args.run);
    const claimed = args.session ? sessionId(deps, args.session) : null;

    const { host, runtime } = selected(deps);
    /** @type {Record<string, unknown>} */
    const params = { env: args.env };
    if (args.pids) params.pids = args.pids;
    let who;
    try {
      who = await deps.plugins.call(host, "whoami", params);
    } catch (err) {
      throw new CommandError(
        "unavailable",
        `${host} whoami failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (who?.ok !== true) {
      if (who?.code === "not_found" || who?.code === "unsupported") {
        throw new CommandError(
          "unsupported",
          `${host} cannot identify the caller from env.`,
        );
      }
      throw pluginError(host, "whoami", who ?? {});
    }
    const ref = /** @type {Record<string, any>} */ (who.ref);
    const pid = Number.isInteger(who.pid) ? who.pid : null;
    const d = db(deps);
    const actor = /** @type {string} */ (ctx.actor);

    const known = /** @type {any} */ (
      d
        .prepare(
          `SELECT * FROM sessions WHERE state <> 'ended'
             AND json_extract(host_ref, '$.host') = ? AND json_extract(host_ref, '$.id') = ?
           ORDER BY created_at DESC`,
        )
        .get(String(ref.host), String(ref.id))
    );
    if (known && known.state !== "starting") {
      const res = await adopt(deps, ctx, known, pid);
      if (args.takeover === true && leaseKey(known.role, known.job)) {
        res.lease = (
          await moveLease(deps, ctx, known.id, known.role, known.job)
        ).lease;
      }
      return res;
    }
    if (!known) registerUsage(args);
    const token = mintToken(PREFIX.agent, deps.randomBytes);
    const target = known
      ? known
      : claimed
        ? /** @type {any} */ (
            d.prepare("SELECT * FROM sessions WHERE id = ?").get(claimed)
          )
        : null;
    if (target === null && claimed) {
      throw new CommandError(
        "not_found",
        `Session ${args.session} does not exist.`,
      );
    }
    if (target && target.state !== "starting") {
      throw new CommandError(
        "conflict",
        `Session ${target.id} is ${target.state}, not starting.`,
      );
    }
    const role = target ? target.role : args.role;
    const job = target ? target.job : (args.job ?? null);
    const lease =
      role === "orchestrator"
        ? "orchestrator"
        : role === "job_orchestrator"
          ? `job_orchestrator:${job}`
          : null;
    if (lease) {
      const holder = liveHolder(d, lease);
      if (holder && holder !== target?.id && args.takeover !== true) {
        const jobFlag = lease === "orchestrator" ? "" : ` --job ${job}`;
        throw new CommandError(
          "conflict",
          `A live session holds ${lease}. To take it over, register with takeover: plexus session register --role ${role}${jobFlag} --takeover`,
          { holder },
        );
      }
    }

    /** @type {string} */
    let id;
    if (target && target.state === "starting") {
      id = target.id;
      await goLive(deps, ctx, id, ref, { token, actor });
    } else {
      id = deps.ids();
      const name = uniqueName(
        d,
        host,
        role === "orchestrator"
          ? "plexus"
          : role === "worker"
            ? `${job}-${args.run}`
            : /** @type {string} */ (job),
      );
      await ctx.write({
        actor,
        job: job ?? undefined,
        rows(tx) {
          const at = deps.clock.nowMs();
          tx.db
            .prepare(
              `INSERT INTO sessions (id, role, job, run, name, host, runtime, host_ref, report_to, credential,
                 token_sha256, state, created_at, started_at, last_seen_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'user', 'agent', ?, 'live', ?, ?, ?)`,
            )
            .run(
              id,
              role,
              job,
              args.run ?? null,
              name,
              host,
              runtime,
              JSON.stringify(ref),
              sha256Hex(token),
              at,
              at,
              at,
            );
          return {
            events: [
              {
                type: "session.started",
                actor,
                job,
                run: args.run ?? null,
                session: id,
                data: { role, host, name },
              },
            ],
          };
        },
      });
    }
    if (lease && args.takeover === true) {
      await moveLease(deps, ctx, id, role, job);
    } else if (lease) {
      await ctx.write({
        actor,
        job: job ?? undefined,
        rows(tx) {
          const e = takeLease(tx.db, lease, id, deps.clock.nowMs(), actor);
          return { events: e ? [e] : [] };
        },
      });
    }
    const held = lease
      ? /** @type {any} */ (
          d
            .prepare(
              "SELECT role, session, acquired_at FROM role_leases WHERE role = ?",
            )
            .get(lease)
        )
      : null;
    return {
      session: view(deps, id),
      lease: held
        ? {
            role: held.role,
            session: held.session,
            since: now({ nowMs: () => held.acquired_at }, tz(deps)),
          }
        : null,
      token,
      environment: [`PLEXUS_TOKEN=${token}`],
      pid,
    };
  };
}

/**
 * Ends every session still `starting` after `sessions.start_timeout`
 * (`start_timeout`); its run stays `planned`. Resolves with the count.
 * @param {Pick<SessionsDeps, "state" | "clock" | "settings">} deps
 */
export async function expireStarting(deps) {
  const timeout = parseDuration(
    deps.settings?.().sessions?.start_timeout ?? "10m",
  );
  const cutoff = deps.clock.nowMs() - timeout;
  return deps.state.writeTransaction((tx) => {
    const rows = /** @type {any[]} */ (
      tx.db
        .prepare(
          "SELECT * FROM sessions WHERE state = 'starting' AND created_at <= ?",
        )
        .all(cutoff)
    );
    const events = rows.map((row) =>
      endRows(/** @type {any} */ (deps), tx, row, "start_timeout", "server"),
    );
    if (events.length > 0) appendEvents(tx, events);
    return rows.length;
  });
}

/** The commands `createSessionCommands` answers. */
export const SESSION_COMMANDS = Object.freeze([
  "session.start",
  "session.ask",
  "session.startOrchestrator",
  "session.confirm",
  "session.register",
]);

/**
 * @param {SessionsDeps} deps
 * @returns {Record<string, Handler>}
 */
export function createSessionCommands(deps) {
  return {
    "session.start": sessionStart(deps),
    "session.ask": sessionAsk(deps),
    "session.startOrchestrator": sessionStartOrchestrator(deps),
    "session.confirm": sessionConfirm(deps),
    "session.register": sessionRegister(deps),
  };
}

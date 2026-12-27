// Run modes on the dashboard (ux/sessions-chat.md section 1.2, ux/board.md
// sections 1.2 and 3.2): the marker of an interactive or yolo session, and
// the two calls that start one. The rules are free of the DOM so they can be
// unit tested.

import { followLink } from "./board/focus.js";
import { errorText } from "./errors.js";

/** @typedef {import("./views.js").ViewContext} ViewContext */

/**
 * The runs' modes by `<job>/<run>`, from `run.list` or `Job.runs` items.
 * @param {{ job?: string, run: string, mode?: string }[]} runs
 * @param {string} [job] The job of each item when the item has none.
 * @returns {Map<string, string>}
 */
export function runModes(runs, job) {
  return new Map(
    runs.map((r) => [`${r.job ?? job}/${r.run}`, r.mode ?? "standard"]),
  );
}

/**
 * The marker mode of a session: `interactive` or `yolo` for a session of
 * such a run, else null.
 * @param {{ job: string | null, run: string | null }} session
 * @param {Map<string, string>} modes `runModes`
 * @returns {"interactive" | "yolo" | null}
 */
export function sessionMode(session, modes) {
  if (!session.job || !session.run) return null;
  const mode = modes.get(`${session.job}/${session.run}`);
  return mode === "interactive" || mode === "yolo" ? mode : null;
}

/**
 * The mode of each job's live worker sessions that is not standard; a job
 * with both an interactive and a yolo session shows yolo.
 * @param {{ job: string | null, run: string | null, role: string, state: string }[]} sessions
 * @param {Map<string, string>} modes `runModes`
 * @returns {Map<string, "interactive" | "yolo">}
 */
export function liveModes(sessions, modes) {
  /** @type {Map<string, "interactive" | "yolo">} */
  const out = new Map();
  for (const s of sessions) {
    if (s.role !== "worker" || s.state !== "live" || !s.job) continue;
    const mode = sessionMode(s, modes);
    if (mode && out.get(s.job) !== "yolo") out.set(s.job, mode);
  }
  return out;
}

/** The tag a board tile shows for a mode. @param {string} mode */
export const modeTag = (mode) => (mode === "yolo" ? "Yolo" : "Interactive");

/**
 * The text of the Run column: `4`, or `4 · interactive`.
 * @param {string | null} run
 * @param {string | null} mode
 */
export function runCellText(run, mode) {
  const base = run ?? "—";
  return mode && run ? `${base} · ${mode}` : base;
}

/**
 * The card Sessions line parts that follow `run <n>`: the mode and the
 * quoted session name, only for a session of an interactive or yolo run.
 * @param {{ job: string | null, run: string | null, name?: string }} session
 * @param {Map<string, string>} modes `runModes`
 * @returns {string[]}
 */
export function modeParts(session, modes) {
  const mode = sessionMode(session, modes);
  if (!mode) return [];
  return session.name ? [mode, `"${session.name}"`] : [mode];
}

/** The warning under the yolo brief box. */
export const YOLO_WARNING =
  "A yolo session bypasses the outbox and has no Plexus permission rules: what it sends goes out without your approval.";

/**
 * The worktrees a job's sessions have run in, from `session.list {job}`
 * (`host_ref.worktree`), each once, in the order of the sessions.
 * @param {{ host_ref?: Record<string, any> | null }[]} sessions
 * @returns {string[]}
 */
export function jobWorktrees(sessions) {
  /** @type {Set<string>} */
  const out = new Set();
  for (const s of sessions) {
    const path = s.host_ref?.worktree;
    if (typeof path === "string" && path) out.add(path);
  }
  return [...out];
}

/** The "Where" choices of the start dialog, in display order. */
export const WHERE = /** @type {const} */ ([
  { id: "default", label: "Default folder" },
  { id: "worktree", label: "Existing worktree" },
  { id: "new_worktree", label: "New worktree" },
  { id: "folder", label: "Folder" },
]);

/**
 * The `session.start` placement of the dialog's Where choice, or null when
 * the choice is not complete (a path, or a repository and branch, is empty).
 * The default folder gives `undefined`: no placement is sent.
 * @param {string} where A `WHERE` id.
 * @param {{ path?: string, repo?: string, branch?: string, base?: string }} fields
 * @returns {Record<string, string> | undefined | null}
 */
export function placementOf(where, fields) {
  const path = (fields.path ?? "").trim();
  const repo = (fields.repo ?? "").trim();
  const branch = (fields.branch ?? "").trim();
  const base = (fields.base ?? "").trim();
  switch (where) {
    case "worktree":
    case "folder":
      return path ? { kind: where, path } : null;
    case "new_worktree":
      return repo && branch
        ? { kind: where, repo, branch, ...(base ? { base } : {}) }
        : null;
    default:
      return undefined;
  }
}

/** @param {unknown} err @param {typeof import("./api.js")} api */
function failureText(err, api) {
  if (err instanceof api.ApiError) return errorText(err, {});
  return String(err);
}

/**
 * Creates the run and starts its worker session, with the user credential.
 * `brief` is required for `interactive` and optional for `yolo`. A failed
 * `session.start` is returned as `error` (the dialog shows it), not toasted;
 * pass the `run` of that result to retry without creating another run.
 * @param {ViewContext} ctx
 * @param {string} job
 * @param {"interactive" | "yolo"} mode
 * @param {string} brief
 * @param {{ placement?: Record<string, string>, run?: string, host?: Record<string, string> }} [options]
 *   `host`: values for the host's own start options.
 * @returns {Promise<{ run: string, session: any, error?: string } | null>} Null when `run.create` failed (its toast is shown).
 */
export async function startModeRun(ctx, job, mode, brief, options = {}) {
  const text = brief.trim();
  if (mode === "interactive" && !text) return null;
  let run = options.run;
  if (!run) {
    const made = await ctx.run(
      "run.create",
      { job, mode, ...(text ? { brief: text } : {}) },
      { thing: job },
    );
    if (made === undefined) return null;
    run = /** @type {string} */ (made.run);
  }
  try {
    const started = await ctx.api.write("session.start", {
      role: "worker",
      job,
      run,
      ...(options.placement ? { placement: options.placement } : {}),
      ...(options.host ? { options: options.host } : {}),
    });
    followLink(started.result);
    return { run, session: started.result.session };
  } catch (err) {
    if (err instanceof ctx.api.NetworkError) return { run, session: null };
    return { run, session: null, error: failureText(err, ctx.api) };
  }
}

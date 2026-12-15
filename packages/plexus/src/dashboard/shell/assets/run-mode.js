// Run modes on the dashboard (ux/sessions-chat.md section 1.2, ux/board.md
// sections 1.2 and 3.2): the marker of an interactive or yolo session, and
// the two calls that start one. The rules are free of the DOM so they can be
// unit tested.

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
 * Creates the run and starts its worker session, with the user credential.
 * `brief` is required for `interactive` and optional for `yolo`.
 * @param {ViewContext} ctx
 * @param {string} job
 * @param {"interactive" | "yolo"} mode
 * @param {string} brief
 * @returns {Promise<{ run: string, session: any } | null>} Null when a call failed (its toast is shown); a started run with no session is reported by a toast.
 */
export async function startModeRun(ctx, job, mode, brief) {
  const text = brief.trim();
  if (mode === "interactive" && !text) return null;
  const made = await ctx.run(
    "run.create",
    { job, mode, ...(text ? { brief: text } : {}) },
    { thing: job },
  );
  if (made === undefined) return null;
  const started = await ctx.run(
    "session.start",
    { role: "worker", job, run: made.run },
    { thing: job },
  );
  if (started === undefined) return null;
  return { run: made.run, session: started.session };
}

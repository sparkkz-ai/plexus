// After an integration's poll: review jobs whose pull request has been merged
// or closed are finished, as there is nothing left to review. Other jobs are
// left alone, because a merge is seldom the end of the user's own work.

import { type JobsDeps, loadJobs } from "../records/jobs.js";
import { errorText } from "../util/index.js";

type Ref = { system: string; kind: string; id: string; role: string };
type RefItem = {
  ref: Ref;
  state: string | null;
  detail: { merged?: boolean } | null;
  error: string | null;
};

export type FinishReviewsDeps = {
  jobs: JobsDeps;
  /** Runs a command as `actor`. */
  run: (
    command: string,
    args: Record<string, unknown>,
    actor: string,
  ) => Promise<any>;
  log: (message: string, error: unknown) => void;
};

/** The pull request a review is of: its primary one, else its only one. */
function reviewed(refs: Ref[], system: string): Ref | undefined {
  const prs = refs.filter((r) => r.system === system && r.kind === "pr");
  const primary = prs.find((r) => r.role === "primary");
  return primary ?? (prs.length === 1 ? prs[0] : undefined);
}

export async function finishReviews(deps: FinishReviewsDeps, pluginId: string) {
  const { jobs, run, log } = deps;
  const actor = `schedule:poll:${pluginId}`;
  const system = pluginId.slice(pluginId.indexOf("-") + 1);
  const { db } = jobs.state;
  const working = db.prepare(
    "SELECT 1 FROM sessions WHERE job = ? AND state IN ('starting', 'live')",
  );
  // One that the user brought back after this finished it stays open.
  const before = db.prepare(
    "SELECT 1 FROM events WHERE job = ? AND type = 'job.status' AND actor = ?",
  );

  const open: { id: string; ref: Ref }[] = [];
  for (const { id, front } of await loadJobs(jobs)) {
    if (front.type !== "review" || front.status === "done") continue;
    const ref = reviewed(front.refs ?? [], system);
    if (ref && !working.get(id) && !before.get(id, actor)) {
      open.push({ id, ref });
    }
  }
  if (open.length === 0) return;

  const { items } = (await run(
    "ref.get",
    { refs: open.map((o) => o.ref), refresh: true },
    actor,
  )) as { items: RefItem[] };
  for (const [i, { id }] of open.entries()) {
    const { state, detail, error } = items[i];
    // With an error the state is an old one.
    if (error || state !== "closed") continue;
    const outcome = detail?.merged ? "completed" : "cancelled";
    try {
      await run("job.move", { id, status: "done", outcome }, actor);
    } catch (err) {
      log(`poll:${pluginId}: could not finish ${id}: ${errorText(err)}`, err);
    }
  }
}

// Intake (behaviour `intake.md`): the scheduler jobs of integration polls
// (`poll:<plugin-id>`) and agent-run sources (`source:<package-id>/<name>`),
// and the source each live poll session runs. The inbox commands are in
// `items/`.

import { loadJobs } from "../records/jobs.js";
import { pollJob } from "./poll.js";
import { createSources } from "./sources.js";

/**
 * @typedef {import("../scheduler/runner.js").Job} Job
 * @typedef {import("./poll.js").PollDeps & Partial<import("./sources.js").SourceDeps>} IntakeDeps
 *   The source fields are needed only for `source:` entries; they may be
 *   getters read at run time.
 */

/**
 * @param {IntakeDeps} deps
 */
export function createIntake(deps) {
  const sources = createSources(
    /** @type {import("./sources.js").SourceDeps} */ (deps),
  );
  /** @type {Map<string, Job>} */
  const made = new Map();

  /**
   * The job of a scheduler entry, or undefined for an entry intake does not
   * run.
   * @param {string} id
   * @returns {Job | undefined}
   */
  function job(id) {
    let found = made.get(id);
    if (found) return found;
    if (id.startsWith("poll:")) found = pollJob(deps, id.slice(5));
    else if (id.startsWith("source:")) found = sources.job(id.slice(7));
    if (found) made.set(id, found);
    return found;
  }

  return {
    job,
    pollSource: sources.pollSource,
    /**
     * The scheduler's `jobs` table with the intake jobs added: an entry the
     * table has no job for gets the intake's.
     * @param {Record<string, Job>} table
     * @returns {Record<string, Job>}
     */
    jobs(table) {
      return new Proxy(table, {
        get: (t, key) =>
          typeof key !== "string" || Object.hasOwn(t, key)
            ? Reflect.get(t, key)
            : job(key),
      });
    },
  };
}

/**
 * PL7: the non-archived jobs with `tracked` refs of `system`, and those refs.
 * @param {import("../records/jobs.js").JobsDeps} jobsDeps
 * @param {string} system
 * @returns {Promise<import("./poll.js").OpenJob[]>}
 */
export async function openJobs(jobsDeps, system) {
  return (await loadJobs(jobsDeps))
    .map((j) => ({
      id: j.id,
      status: String(j.front.status),
      refs: (j.front.refs ?? [])
        .filter(
          (/** @type {any} */ r) => r.system === system && r.role === "tracked",
        )
        .map((/** @type {any} */ r) => ({
          system: r.system,
          kind: r.kind,
          id: r.id,
          role: r.role,
        })),
    }))
    .filter((j) => j.refs.length > 0);
}

/**
 * The manifest `schedules[]` item of an agent-run source.
 * @param {{ id: string, manifest: { schedules?: any[] } }[]} packages
 * @param {string} source `<package-id>/<name>`.
 */
export function scheduleOf(packages, source) {
  for (const p of packages) {
    for (const s of p.manifest.schedules ?? []) {
      if (`${p.id}/${s.id}` === source) return s;
    }
  }
  return null;
}

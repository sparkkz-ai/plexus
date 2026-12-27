// send_policy.<outlet>.auto_when (data `config.md` section 2): the rule
// that sends an action as auto at submit, the glob matcher it uses and the
// `require` ownership conditions.

import { execFile } from "node:child_process";
import { worktreePath } from "../hosts/worktree-path.js";

/** @type {Map<string, RegExp>} */
const compiled = new Map();

/**
 * Whether a glob matches the whole of `text`, case-sensitively. `**` matches
 * any characters, `*` any characters except `/`, `?` one character except
 * `/`; every other character matches itself.
 *
 * @param {string} glob
 * @param {string} text
 */
export function globMatch(glob, text) {
  let re = compiled.get(glob);
  if (re === undefined) {
    let src = "";
    for (let i = 0; i < glob.length; i++) {
      const c = glob[i];
      if (c === "*" && glob[i + 1] === "*") {
        src += ".*";
        i++;
      } else if (c === "*") src += "[^/]*";
      else if (c === "?") src += "[^/]";
      else src += c.replace(/[\\^$.|+()[\]{}]/g, "\\$&");
    }
    re = new RegExp(`^${src}$`, "s");
    compiled.set(glob, re);
  }
  return re.test(text);
}

/**
 * @param {string[]} globs
 * @param {unknown} value
 */
function anyMatch(globs, value) {
  if (typeof value === "number") value = String(value);
  if (typeof value !== "string") return false;
  return globs.some((g) => globMatch(g, /** @type {string} */ (value)));
}

/**
 * The first `auto_when` rule of an outlet policy that matches an action at
 * `nowMs`, or null. `holds(name)` says whether a `require` condition holds
 * for the action; without it every condition fails. A rule whose `action`
 * and `target` match but which does not apply is added to `skipped` as
 * `{rule, reason}`, `why(name)` giving the reason a condition failed.
 *
 * @param {{ auto_when?: Record<string, any>[] }} policy
 * @param {{ action: string, target: Record<string, any>, job?: string | null }} action
 * @param {number} nowMs
 * @param {(name: string) => boolean} [holds]
 * @param {{ skipped?: { rule: string | null, reason: string }[], why?: (name: string) => string }} [notes]
 * @returns {Record<string, any> | null}
 */
export function autoRuleFor(
  policy,
  action,
  nowMs,
  holds = () => false,
  notes = {},
) {
  /** @param {Record<string, any>} rule @param {string} reason */
  const skip = (rule, reason) =>
    notes.skipped?.push({ rule: rule.name ?? null, reason });
  for (const rule of policy.auto_when ?? []) {
    if (rule.action !== action.action) continue;
    const fields = Object.entries(rule.target ?? {});
    if (!fields.every(([k, globs]) => anyMatch(globs, action.target?.[k]))) {
      continue;
    }
    if (rule.jobs !== undefined && !anyMatch(rule.jobs, action.job)) {
      skip(
        rule,
        action.job
          ? `jobs does not include job ${action.job}`
          : "jobs is set and the action has no job",
      );
      continue;
    }
    if (rule.until !== undefined && nowMs > Date.parse(rule.until)) {
      skip(rule, `until ${rule.until} has passed`);
      continue;
    }
    const failed = (rule.require ?? []).find(
      (/** @type {string} */ c) => !holds(c),
    );
    if (failed !== undefined) {
      const why = notes.why?.(failed);
      skip(rule, `require ${failed} not met${why ? `: ${why}` : ""}`);
      continue;
    }
    return rule;
  }
  return null;
}

/** @param {unknown} v */
const text = (v) => (typeof v === "string" && v !== "" ? v : null);

/** @param {string} repo A folder. @returns {Promise<string>} */
const originOf = (repo) =>
  new Promise((resolve) => {
    execFile(
      "git",
      ["remote", "get-url", "origin"],
      { cwd: repo, windowsHide: true },
      (err, stdout) => resolve(err ? "" : String(stdout).trim()),
    );
  });

/** @param {Record<string, any>} t @param {string} action */
const branchOf = (t, action) =>
  action === "push" ? text(t.branch) : text(t.head ?? t.branch);

/**
 * Whether the action's branch is one Plexus made a worktree for, for the
 * action's job, in a clone of the action's repository. An agent that pushes
 * with git leaves no outbox record; this row it cannot forge.
 *
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {{ action: string, target: Record<string, any>, job?: string | null }} action
 * @returns {Promise<boolean>}
 */
export async function isJobBranch(db, action) {
  const job = text(action.job);
  const repo = text(action.target?.repo)?.toLowerCase();
  const branch = branchOf(action.target ?? {}, action.action);
  if (job === null || !repo || branch === null) return false;
  const rows = /** @type {{ repo: string }[]} */ (
    db
      .prepare(
        "SELECT DISTINCT repo FROM worktrees WHERE created_by_job = ? AND branch = ?",
      )
      .all(job, branch)
  );
  for (const row of rows) {
    const url = (await originOf(row.repo)).toLowerCase();
    const name = url.replace(/\/+$/, "").replace(/\.git$/, "");
    if (name.endsWith(`/${repo}`) || name.endsWith(`:${repo}`)) return true;
  }
  return false;
}

/**
 * The `require` conditions for one action of outlet `integration`, read from
 * `db`. A condition the action lacks the fields or the job for fails, and so
 * does an unknown name.
 *
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {string} integration
 * @param {{ id?: string, action: string, target: Record<string, any>, job?: string | null }} action
 * @param {boolean} [jobBranch] What `isJobBranch` gave for the action.
 * @returns {(name: string) => boolean}
 */
export function ownershipConditions(
  db,
  integration,
  action,
  jobBranch = false,
) {
  const job = text(action.job);
  const t = action.target ?? {};
  return (name) => {
    if (job === null) return false;
    if (name === "plexus_worktree") {
      const wt = text(t.worktree);
      const branch = text(t.branch);
      if (wt === null || branch === null) return false;
      return (
        db
          .prepare(
            `SELECT 1 FROM worktrees WHERE path = ? AND branch = ?
               AND created_by_job = ? AND removed_at IS NULL`,
          )
          .get(worktreePath(wt), branch, job) !== undefined
      );
    }
    if (name === "pushed_by_job") {
      const repo = text(t.repo);
      const branch = branchOf(t, action.action);
      if (repo === null || branch === null) return false;
      // A pushed branch is what the other actions work on; a push itself
      // still needs an earlier one, or `plexus_worktree`.
      if (jobBranch && action.action !== "push") return true;
      return (
        db
          .prepare(
            `SELECT 1 FROM actions WHERE integration = ? AND action = 'push'
               AND state = 'sent' AND job = ? AND id <> ?
               AND json_extract(target, '$.repo') = ?
               AND json_extract(target, '$.branch') = ?`,
          )
          .get(integration, job, action.id ?? "", repo, branch) !== undefined
      );
    }
    return false;
  };
}

/**
 * Why a `require` condition fails for an action, in a few words; the reason
 * a skipped `auto_when` rule records. Mirrors `ownershipConditions`.
 *
 * @param {{ action: string, target: Record<string, any>, job?: string | null }} action
 * @returns {(name: string) => string}
 */
export function ownershipReasons(action) {
  const job = text(action.job);
  const t = action.target ?? {};
  return (name) => {
    if (job === null) return "the action has no job";
    if (name === "plexus_worktree") {
      const branch = text(t.branch);
      if (text(t.worktree) === null || branch === null) {
        return "the target has no worktree or branch";
      }
      return `no worktree row for branch ${branch} and job ${job}`;
    }
    if (name === "pushed_by_job") {
      const branch = branchOf(t, action.action);
      if (text(t.repo) === null || branch === null) {
        return "the target has no repo or branch";
      }
      return `no sent push of branch ${branch} by job ${job}, and no worktree for it`;
    }
    return "unknown condition";
  };
}

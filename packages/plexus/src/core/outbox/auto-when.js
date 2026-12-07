// send_policy.<outlet>.auto_when (data `config.md` section 2): the rule
// that sends an action as auto at submit, the glob matcher it uses and the
// `require` ownership conditions.

import { worktreePath } from "../sessions/commands.js";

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
 * for the action; without it every condition fails.
 *
 * @param {{ auto_when?: Record<string, any>[] }} policy
 * @param {{ action: string, target: Record<string, any>, job?: string | null }} action
 * @param {number} nowMs
 * @param {(name: string) => boolean} [holds]
 * @returns {Record<string, any> | null}
 */
export function autoRuleFor(policy, action, nowMs, holds = () => false) {
  for (const rule of policy.auto_when ?? []) {
    if (rule.action !== action.action) continue;
    const fields = Object.entries(rule.target ?? {});
    if (!fields.every(([k, globs]) => anyMatch(globs, action.target?.[k]))) {
      continue;
    }
    if (rule.jobs !== undefined && !anyMatch(rule.jobs, action.job)) continue;
    if (rule.until !== undefined && nowMs > Date.parse(rule.until)) continue;
    if (!(rule.require ?? []).every((/** @type {string} */ c) => holds(c))) {
      continue;
    }
    return rule;
  }
  return null;
}

/** @param {unknown} v */
const text = (v) => (typeof v === "string" && v !== "" ? v : null);

/**
 * The `require` conditions for one action of outlet `integration`, read from
 * `db`. A condition the action lacks the fields or the job for fails, and so
 * does an unknown name.
 *
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {string} integration
 * @param {{ id?: string, action: string, target: Record<string, any>, job?: string | null }} action
 * @returns {(name: string) => boolean}
 */
export function ownershipConditions(db, integration, action) {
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
      const branch =
        action.action === "push" ? text(t.branch) : text(t.head ?? t.branch);
      if (repo === null || branch === null) return false;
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

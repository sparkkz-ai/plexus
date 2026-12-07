// send_policy.<outlet>.auto_when (data `config.md` section 2): the rule
// that sends an action as auto at submit, and the glob matcher it uses.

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
 * `nowMs`, or null.
 *
 * @param {{ auto_when?: Record<string, any>[] }} policy
 * @param {{ action: string, target: Record<string, any>, job?: string | null }} action
 * @param {number} nowMs
 * @returns {Record<string, any> | null}
 */
export function autoRuleFor(policy, action, nowMs) {
  for (const rule of policy.auto_when ?? []) {
    if (rule.action !== action.action) continue;
    // Conditions are not defined yet; a rule that names one fails closed.
    if ((rule.require ?? []).length > 0) continue;
    const fields = Object.entries(rule.target ?? {});
    if (!fields.every(([k, globs]) => anyMatch(globs, action.target?.[k]))) {
      continue;
    }
    if (rule.jobs !== undefined && !anyMatch(rule.jobs, action.job)) continue;
    if (rule.until !== undefined && nowMs > Date.parse(rule.until)) continue;
    return rule;
  }
  return null;
}

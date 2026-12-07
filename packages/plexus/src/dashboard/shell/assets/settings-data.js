// Pure rules of Settings > Send policy (ux/settings.md section 1.1) and of
// command links (ux/README.md section 2.1).

/**
 * @typedef {"ask" | "review" | "auto"} Mode
 * @typedef {object} OutletPolicy As `policy.show` returns it; a draft has
 *   the same shape, an action missing from `actions` inherits the outlet's mode.
 * @property {string} outlet
 * @property {Mode} mode
 * @property {Record<string, Mode>} actions
 * @property {string | null} reviewer
 * @property {boolean} chat_approval
 * @property {AutoRule[]} [auto_when]
 * @typedef {object} AutoRule A `send_policy.<outlet>.auto_when` rule.
 * @property {string} name
 * @property {string} action
 * @property {Record<string, string[]>} [target]
 * @property {string[]} [jobs]
 * @property {string} [until]
 * @property {string[]} [require]
 * @typedef {{ outlet: string, action: string | null, to: Mode | "chat" }} Loosening
 */

export const MODES = /** @type {Mode[]} */ (["ask", "review", "auto"]);

/** "What it trusts", from the design's security table. */
export const TRUST = Object.freeze({
  ask: "Only the user credential, which no agent holds",
  review:
    "That agent's judgement. It reads the action's content, so content written to mislead it can get an action approved",
  auto: "The drafting agent, within the integration's target schema",
  chat: "The agent's report of what the user said; a misled agent can claim words that were never said",
});

/**
 * The changes that need a confirm: an outlet or action moved from `ask` to
 * `review` or `auto`, and chat approval turned on. An action that only
 * follows its outlet is covered by the outlet's line.
 * @param {OutletPolicy} before
 * @param {OutletPolicy} draft
 * @param {string[]} actionNames
 * @returns {Loosening[]}
 */
export function loosening(before, draft, actionNames) {
  /** @type {Loosening[]} */
  const out = [];
  const outletMoved = before.mode === "ask" && draft.mode !== "ask";
  if (outletMoved) {
    out.push({ outlet: draft.outlet, action: null, to: draft.mode });
  }
  const names = new Set([
    ...actionNames,
    ...Object.keys(before.actions),
    ...Object.keys(draft.actions),
  ]);
  for (const action of names) {
    const was = before.actions[action] ?? before.mode;
    const now = draft.actions[action] ?? draft.mode;
    if (was !== "ask" || now === "ask") continue;
    if (outletMoved && draft.actions[action] === undefined) continue;
    out.push({ outlet: draft.outlet, action, to: now });
  }
  if (!before.chat_approval && draft.chat_approval) {
    out.push({ outlet: draft.outlet, action: null, to: "chat" });
  }
  return out;
}

/**
 * The confirm's lines: each names the outlet and action and quotes the trust text.
 * @param {Loosening[]} changes
 */
export function confirmLines(changes) {
  return changes.map((c) => {
    const where = c.action
      ? `Outlet ${c.outlet}, action ${c.action}`
      : `Outlet ${c.outlet}`;
    const what = c.to === "chat" ? "chat approval on" : `ask to ${c.to}`;
    return `${where}: ${what}. It trusts: ${TRUST[c.to]}.`;
  });
}

/**
 * True when `review` is chosen on the outlet or an action and no reviewer is set.
 * @param {OutletPolicy} draft
 */
export function needsReviewer(draft) {
  return (
    !draft.reviewer &&
    (draft.mode === "review" || Object.values(draft.actions).includes("review"))
  );
}

/**
 * The `policy.set` arguments for an outlet: its fields, and the action
 * overrides that changed (`null` for one that now inherits).
 * @param {OutletPolicy} before
 * @param {OutletPolicy} draft
 */
export function policyArgs(before, draft) {
  /** @type {Record<string, Mode | null>} */
  const actions = {};
  const names = new Set([
    ...Object.keys(before.actions),
    ...Object.keys(draft.actions),
  ]);
  for (const name of names) {
    const now = draft.actions[name] ?? null;
    if (now !== (before.actions[name] ?? null)) actions[name] = now;
  }
  return {
    outlet: draft.outlet,
    mode: draft.mode,
    actions,
    reviewer: draft.reviewer,
    chat_approval: draft.chat_approval,
  };
}

/**
 * True when the rule's `until` is before `now`.
 * @param {AutoRule} rule
 * @param {Date} now
 */
export function ruleExpired(rule, now) {
  return rule.until !== undefined && Date.parse(rule.until) < now.getTime();
}

/**
 * Parses the JSON an auto-send rule editor holds. `others` are the names of
 * the outlet's other rules.
 * @param {string} text
 * @param {string[]} actions The outlet's action names.
 * @param {string[]} others
 * @returns {{ rule: AutoRule } | { error: string }}
 */
export function parseRule(text, actions, others) {
  /** @type {any} */
  let rule;
  try {
    rule = JSON.parse(text);
  } catch {
    return { error: "The rule is not valid JSON" };
  }
  if (rule === null || typeof rule !== "object" || Array.isArray(rule)) {
    return { error: "The rule must be a JSON object" };
  }
  if (typeof rule.name !== "string" || rule.name === "") {
    return { error: "The rule needs a name" };
  }
  if (others.includes(rule.name)) {
    return { error: `Another rule is already named ${rule.name}` };
  }
  if (typeof rule.action !== "string" || !actions.includes(rule.action)) {
    return { error: `action must be one of: ${actions.join(", ")}` };
  }
  return { rule };
}

/**
 * True when saving `rule` in place of `before` (null for a new rule) lets
 * more actions go without approval, so it needs the loosening confirm. A new
 * rule always does. An edit does when it changes the action, target or jobs
 * (compared as written, so a narrower glob also asks), moves `until` later
 * or drops it, or drops a `require` condition. Renaming, an earlier `until`
 * or extra `require` conditions do not.
 * @param {AutoRule | null} before
 * @param {AutoRule} rule
 */
export function ruleLoosens(before, rule) {
  if (before === null) return true;
  const same = (/** @type {unknown} */ a, /** @type {unknown} */ b) =>
    JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  if (before.action !== rule.action) return true;
  if (!same(before.target, rule.target)) return true;
  if (!same(before.jobs, rule.jobs)) return true;
  if (before.until !== undefined) {
    if (rule.until === undefined) return true;
    if (Date.parse(rule.until) > Date.parse(before.until)) return true;
  }
  const kept = new Set(rule.require ?? []);
  return (before.require ?? []).some((condition) => !kept.has(condition));
}

/**
 * The rule confirm's line: names the outlet, action and rule and quotes the
 * trust text for `auto`.
 * @param {string} outlet
 * @param {AutoRule} rule
 */
export function ruleConfirmLine(outlet, rule) {
  return `Outlet ${outlet}, action ${rule.action}: rule ${rule.name} sends without approval. It trusts: ${TRUST.auto}.`;
}

/**
 * The outlet's rule list after adding, replacing (`index` set) or removing
 * (`rule` null) one rule.
 * @param {AutoRule[]} rules
 * @param {number | null} index
 * @param {AutoRule | null} rule
 * @returns {AutoRule[]}
 */
export function withRule(rules, index, rule) {
  const next = [...rules];
  if (rule === null) next.splice(/** @type {number} */ (index), 1);
  else if (index === null) next.push(rule);
  else next[index] = rule;
  return next;
}

/**
 * @typedef {object} Field A command link's form field.
 * @property {string} name
 * @property {string} kind `text`, `password`, `number`, `checkbox`, `select`
 *   or `json`.
 * @property {boolean} required
 * @property {string[]} options For `select`.
 * @property {string | boolean} value From the link's query.
 */

/**
 * Why a command cannot be linked, or null when it can.
 * @param {{ effect: string } | undefined} command
 */
export function linkRefusal(command) {
  if (!command) return "Not found";
  if (command.effect !== "user") return "This command does not need a link.";
  return null;
}

/**
 * The form for a command link: a field per input property, filled from the
 * query. `secret.set`'s value is a password field and is never taken from the
 * link.
 * @param {{ name: string, args: any }} command
 * @param {Record<string, string>} query
 * @returns {Field[]}
 */
export function commandFields(command, query) {
  const props = command.args?.properties ?? {};
  const required = new Set(command.args?.required ?? []);
  return Object.entries(props).map(([name, schema]) => {
    let kind = "text";
    if (command.name === "secret.set" && name === "value") kind = "password";
    else if (Array.isArray(schema.enum)) kind = "select";
    else if (schema.type === "boolean") kind = "checkbox";
    else if (schema.type === "integer" || schema.type === "number") {
      kind = "number";
    } else if (schema.type === "array" || schema.type === "object") {
      kind = "json";
    }
    const raw = query[name];
    /** @type {string | boolean} */
    let value = kind === "password" ? "" : (raw ?? "");
    if (kind === "checkbox") value = raw === "true" || raw === "1";
    return {
      name,
      kind,
      required: required.has(name),
      options: kind === "select" ? schema.enum.map(String) : [],
      value,
    };
  });
}

/**
 * The command's arguments from the form's values. Empty optional fields are
 * left out; empty required ones are listed in `missing`. Throws when a JSON
 * field does not parse.
 * @param {Field[]} fields
 * @param {Record<string, string | boolean>} values
 */
export function linkArgs(fields, values) {
  /** @type {Record<string, unknown>} */
  const args = {};
  /** @type {string[]} */
  const missing = [];
  for (const field of fields) {
    const value = values[field.name];
    if (field.kind === "checkbox") {
      args[field.name] = value === true;
      continue;
    }
    const text = typeof value === "string" ? value : "";
    if (text === "") {
      if (field.required) missing.push(field.name);
      continue;
    }
    if (field.kind === "number") args[field.name] = Number(text);
    else if (field.kind === "json") {
      try {
        args[field.name] = JSON.parse(text);
      } catch {
        throw new Error(`${field.name} is not valid JSON`);
      }
    } else args[field.name] = text;
  }
  return { args, missing };
}

const DONE = /** @type {[RegExp, string, string][]} */ ([
  [/^policy\./, "#/settings/policy", "Settings > Send policy"],
  [/^(secret|auth)\./, "#/settings/credentials", "Settings > Credentials"],
  [/^(package|plugin|host)\./, "#/settings/plugins", "Settings > Plugins"],
  [/^backup\./, "#/settings/backup", "Settings > Backup"],
  [/^storage\./, "#/settings/storage", "Settings > Storage"],
  [/Proposal$/, "#/settings/proposals", "Settings > Config proposals"],
  [/^outbox\./, "#/outbox", "Outbox"],
]);

/**
 * The screen where a command's change shows.
 * @param {string} name
 * @returns {{ hash: string, label: string }}
 */
export function doneRoute(name) {
  const hit = DONE.find(([re]) => re.test(name));
  return hit
    ? { hash: hit[1], label: hit[2] }
    : { hash: "#/board", label: "Board" };
}

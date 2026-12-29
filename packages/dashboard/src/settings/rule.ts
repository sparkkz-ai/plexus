// What the auto-send rule form knows (Settings > Send policy): the fields an
// action's rule can be limited by, the rule a filled-in form means, and the
// sentence that says what the rule allows.

import type { AutoRule } from "../../../plexus/src/dashboard/shell/assets/settings-data.js";

/** Each action's `target_schema`, by action name. */
export type Schemas = Record<
  string,
  { required?: string[]; properties?: Record<string, unknown> }
>;

/** What the form holds. A list is text with commas. */
export type Draft = {
  action: string;
  target: Record<string, string>;
  jobs: string;
  /** A day, as a date input gives it. */
  until: string;
  /** Null until the user types one: the rule gets `defaultName`. */
  name: string | null;
  require: string[];
};

/** An action's name in the list, what it sends, and what is done to that. */
const ACTIONS: Record<string, [string, string, string]> = {
  "ci.rerun": ["Rerun CI", "CI runs", "rerun"],
  comment: ["Comment", "Comments", "posted"],
  "comment.add": ["Comment on an issue", "Comments", "posted"],
  "issue.close": ["Close an issue", "Issues", "closed"],
  "issue.create": ["Create an issue", "Issues", "created"],
  "issue.edit": ["Edit an issue", "Issue edits", "made"],
  "issue.link": ["Link two issues", "Issue links", "made"],
  "issue.reopen": ["Reopen an issue", "Issues", "reopened"],
  "issue.transition": ["Move an issue", "Status changes", "made"],
  "message.post": ["Post a message", "Messages", "posted"],
  "message.reply": ["Reply in a thread", "Replies", "posted"],
  "page.create": ["Create a page", "Pages", "created"],
  "page.update": ["Update a page", "Edits", "made"],
  "pr.create": ["Open a pull request", "Pull requests", "opened"],
  "pr.merge": ["Merge a pull request", "Pull requests", "merged"],
  push: ["Push a branch", "Commits", "pushed"],
  review: ["Review a pull request", "Reviews", "posted"],
};

/** The target fields worth a limit: label, and how the sentence says it. */
const FIELDS: Record<string, [string, string, string]> = {
  repo: ["Repository", "in", "repository"],
  head: ["From branch", "from", "branch"],
  base: ["Into branch", "into", "branch"],
  branch: ["Branch", "on", "branch"],
  event: ["Verdict", "with", "verdict"],
  key: ["Issue key", "on", "issue"],
  project: ["Project", "in", "project"],
  type: ["Type", "of", "type"],
  to: ["New status", "to", "status"],
  channel: ["Channel", "in", "channel"],
  space: ["Space", "in", "space"],
  id: ["Page id", "on", "page"],
};

/** The `require` conditions, as the end of "only if". */
export const CONDITIONS: Record<string, string> = {
  plexus_worktree: "Plexus made the branch's worktree for the same job",
  pushed_by_job: "the same job pushed the branch before",
};
const REQUIRE: Record<string, string[]> = {
  push: ["plexus_worktree", "pushed_by_job"],
  "pr.create": ["pushed_by_job"],
};

export const actionLabel = (action: string) =>
  ACTIONS[action] ? `${ACTIONS[action][0]} (${action})` : action;

export const fieldLabel = (field: string) => FIELDS[field]?.[0] ?? field;

const textOf = (list?: string[]) => (list ?? []).join(", ");

/** The local day of a time; "" for none. */
function dayOf(time?: string) {
  const at = new Date(time ?? "");
  if (Number.isNaN(at.getTime())) return "";
  const two = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

/** The form for a rule, or for a new one of `action`. */
export const draftOf = (rule: AutoRule | null, action: string): Draft => ({
  action: rule?.action ?? action,
  target: Object.fromEntries(
    Object.entries(rule?.target ?? {}).map(([k, globs]) => [k, textOf(globs)]),
  ),
  jobs: textOf(rule?.jobs),
  until: dayOf(rule?.until),
  name: rule?.name ?? null,
  require: rule?.require ?? [],
});

/**
 * The target fields to ask for: those every such action has, and any the
 * edited rule (`before`) already limits.
 */
export function targetFields(
  action: string,
  before: AutoRule | null,
  schemas: Schemas,
): string[] {
  const { required = [], properties = {} } = schemas[action] ?? {};
  const held = Object.keys(before?.target ?? {}).filter(
    (k) => action === before?.action || k in properties,
  );
  return [...new Set([...required.filter((k) => k in FIELDS), ...held])];
}

/** The conditions to offer: the action's, and any the edited rule has. */
export const conditions = (action: string, before: AutoRule | null) => [
  ...new Set([
    ...(REQUIRE[action] ?? []),
    ...((action === before?.action && before.require) || []),
  ]),
];

/**
 * The list a text means, undefined for any. Text the user left alone keeps
 * the rule's own list: an empty one matches nothing, and a glob may hold a
 * comma.
 */
function listOf(text = "", was?: string[]): string[] | undefined {
  if (was && text === textOf(was)) return was;
  const list = text
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length > 0 ? list : undefined;
}

/** A free name from the action and the first limit, as `pr-merge-app`. */
function defaultName(rule: Omit<AutoRule, "name">, others: string[]) {
  const about = Object.values(rule.target ?? {})[0]?.[0] ?? "";
  const word = about.split(/[^\w-]+/).filter(Boolean);
  const name = [...rule.action.split("."), ...word.slice(-1)].join("-");
  let free = name;
  for (let n = 2; others.includes(free); n++) free = `${name}-${n}`;
  return free;
}

/** The rule the form means. `others` are the names of the other rules. */
export function ruleOf(
  draft: Draft,
  before: AutoRule | null,
  schemas: Schemas,
  others: string[],
): AutoRule {
  const { action } = draft;
  const fields = targetFields(action, before, schemas);
  // In the rule's own order, so an unchanged target compares as unchanged.
  const names = new Set([...Object.keys(before?.target ?? {}), ...fields]);
  const target: Record<string, string[]> = {};
  for (const name of names) {
    const globs = listOf(draft.target[name], before?.target?.[name]);
    if (globs && fields.includes(name)) target[name] = globs;
  }
  const jobs = listOf(draft.jobs, before?.jobs);
  let until = before?.until;
  if (draft.until !== dayOf(until)) {
    // The whole of the last day, in the user's time.
    until = draft.until
      ? `${new Date(`${draft.until}T23:59:59`).toISOString().slice(0, 19)}Z`
      : undefined;
  }
  const require = conditions(action, before).filter((c) =>
    draft.require.includes(c),
  );
  const rest = {
    action,
    ...((before?.target || Object.keys(target).length > 0) && { target }),
    ...(jobs && { jobs }),
    ...(until !== undefined && { until }),
    ...((before?.require || require.length > 0) && { require }),
  };
  return { name: draft.name?.trim() ?? defaultName(rest, others), ...rest };
}

/** Why a rule cannot be saved, or null. */
export function ruleProblem(rule: AutoRule, others: string[]) {
  if (rule.name === "") return "The rule needs a name";
  if (others.includes(rule.name)) {
    return `Another rule is already named ${rule.name}`;
  }
  return null;
}

const either = (list: string[] | undefined, noun: string) =>
  list ? list.join(" or ") || `no ${noun}` : `any ${noun}`;

/** What the rule lets go, in a sentence. `fields` are the ones on the form. */
export function sayRule(rule: AutoRule, fields: string[]) {
  const [, what, done] = ACTIONS[rule.action] ?? [
    "",
    `${rule.action} actions`,
    "sent",
  ];
  const where = fields.map((k) => {
    const [, word, noun] = FIELDS[k] ?? ["", `with ${k}`, k];
    return ` ${word} ${either(rule.target?.[k], noun)}`;
  });
  const only = (rule.require ?? []).map((c) => CONDITIONS[c] ?? c);
  return [
    `${what}${where.join("")} will be ${done} without asking you`,
    `for ${rule.jobs?.length ? "job " : ""}${either(rule.jobs, "job")}`,
    ...(only.length > 0 ? [`only if ${only.join(" and ")}`] : []),
    ...(rule.until ? [`until ${dayOf(rule.until)}`] : []),
  ].join(", ");
}

// The core permission policy (plugin runtime.md 4.1): the rules for one role,
// built from the policy table and the active packages' `agent_policy`.

export const ROLES = Object.freeze([
  "orchestrator",
  "job_orchestrator",
  "worker",
  "poll",
  "reviewer",
]);

/** Roles that are asked, not denied, about MCP servers other than Plexus. */
const COORDINATORS = ["orchestrator", "job_orchestrator"];
/** Roles that may write the agent workspace. */
const WRITERS = [...COORDINATORS, "worker"];

const JOB_FOLDERS = ["jobs/*", "archive/*/*"];

/** Server-owned paths (zone 2), relative to the data folder. */
export const SERVER_OWNED_PATHS = Object.freeze([
  ".git/**",
  ".gitignore",
  ".plexus/**",
  "STATE.md",
  "actions/**",
  "journal/**",
  ...JOB_FOLDERS.flatMap((j) =>
    [
      "job.md",
      "charter.md",
      "history.md",
      "runs/*/brief.md",
      "runs/*/report.md",
      "runs/*/run.json",
    ].map((p) => `${j}/${p}`),
  ),
]);

/** Agent workspace paths (zone 3), relative to the data folder. */
export const AGENT_WORKSPACE_PATHS = Object.freeze([
  "jobs/*/notes/**",
  "jobs/*/runs/*/work/**",
  "jobs/*/runs/*/attachments/**",
]);

const PLEXUS_DENIED = [
  ["plexus", "open"],
  ["plexus", "init"],
  ["plexus", "restore"],
  ["plexus", "uninstall"],
  ["plexus", "start", "--break-lock"],
];

const RANK = { deny: 0, ask: 1, allow: 2 };

/**
 * @typedef {"deny" | "ask" | "allow"} Effect
 * @typedef {{ action: Record<string, unknown>, effect: Effect }} PolicyRule
 * @typedef {{ action: Record<string, unknown>, effect: string, roles?: string[] }} PackageRule
 * @typedef {{ id?: string, agent_policy?: PackageRule[] }} PolicyPackage
 */

/**
 * @param {Record<string, unknown>} action
 * @param {Effect} effect
 * @returns {PolicyRule}
 */
const rule = (action, effect) => ({ action, effect });

/**
 * The core rules of the runtime.md 4.1 table for one role, in table order.
 * @param {string} role
 * @returns {PolicyRule[]}
 */
function tableRules(role) {
  const rules = [
    rule({ write: "**", folder: "config" }, "deny"),
    ...SERVER_OWNED_PATHS.map((p) => rule({ write: p }, "deny")),
    rule({ read: ".plexus/agent.token" }, "deny"),
    rule({ read: "sessions/**", folder: "cache" }, "deny"),
    rule({ read_secret_store: true }, "deny"),
    rule({ shell: ["git", "push"] }, "deny"),
    ...PLEXUS_DENIED.map((shell) => rule({ shell }, "deny")),
  ];
  if (WRITERS.includes(role)) {
    for (const p of AGENT_WORKSPACE_PATHS)
      rules.push(rule({ write: p }, "allow"));
  }
  rules.push(
    rule(
      { mcp: "*", except: ["plexus"] },
      COORDINATORS.includes(role) ? "ask" : "deny",
    ),
  );
  return rules;
}

/**
 * The policy for one role: the core rules, then each active package's
 * `agent_policy` rule that applies to the role (all roles when `roles` is
 * absent). Package rules may only deny or ask; any other is dropped. Denies
 * come first and allows last, so a runtime that takes the first matching
 * rule also lets a deny win over an allow.
 * @param {string} role
 * @param {PolicyPackage[]} [packages] the active packages
 * @returns {PolicyRule[]}
 */
export function corePolicy(role, packages = []) {
  if (!ROLES.includes(role)) throw new Error(`Unknown role ${role}.`);
  const rules = tableRules(role);
  for (const pkg of packages) {
    for (const r of pkg.agent_policy ?? []) {
      if (r.effect !== "deny" && r.effect !== "ask") continue;
      if (r.roles && !r.roles.includes(role)) continue;
      rules.push(rule(r.action, r.effect));
    }
  }
  return rules
    .map((r, i) => ({ r, i }))
    .sort((a, b) => RANK[a.r.effect] - RANK[b.r.effect] || a.i - b.i)
    .map((x) => x.r);
}

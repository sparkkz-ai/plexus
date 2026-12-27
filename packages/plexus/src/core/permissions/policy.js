// The core permission policy (plugin runtime.md 4.1): the rules for one role,
// built from the policy table and the active packages' `agent_policy`.

export const ROLES = Object.freeze([
  "orchestrator",
  "job_orchestrator",
  "worker",
  "poll",
  "quick",
]);

/**
 * The permission profile of a worker of a run with `mode: yolo` (runtime.md
 * 4.1): no Plexus deny or ask, by the user's choice.
 */
export const YOLO_PROFILE = "worker-yolo";

/** Every permission profile: one per role, and the yolo worker's. */
export const PROFILES = Object.freeze([...ROLES, YOLO_PROFILE]);

/**
 * The role a profile's sessions have.
 * @param {string} profile
 */
export function profileRole(profile) {
  return profile === YOLO_PROFILE ? "worker" : profile;
}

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

/**
 * What a quick session is refused beyond file edits: the usual ways a shell
 * changes a working copy. A shell has others, so its first message says too
 * that it only reads.
 */
const QUICK_DENIED = [
  ...[
    "add",
    "am",
    "apply",
    "branch -D",
    "branch -d",
    "checkout",
    "cherry-pick",
    "clean",
    "commit",
    "merge",
    "mv",
    "pull",
    "rebase",
    "reset",
    "restore",
    "revert",
    "rm",
    "stash",
    "switch",
    "tag",
    "worktree",
  ].map((c) => ["git", ...c.split(" ")]),
  ["rm"],
  ["mv"],
];

const RANK = { deny: 0, ask: 1, allow: 2 };

/**
 * @typedef {"deny" | "ask" | "allow"} Effect
 * @typedef {{ action: Record<string, unknown>, effect: Effect }} PolicyRule
 * @typedef {{ action: Record<string, unknown>, effect: string, roles?: string[], unless_direct?: string }} PackageRule
 * @typedef {{ id?: string, agent_policy?: PackageRule[] }} PolicyPackage
 * @typedef {{ server: string, tools: string[] }} McpRead
 * @typedef {{ access: "read" | "write", allow?: string[], deny?: string[], ask?: string[] }} McpGrant
 * @typedef {Record<string, Record<string, McpGrant>>} AgentMcp
 *   plexus.yaml `agent_mcp`: role to server to grant
 * @typedef {object} GrantState
 * @property {string} server
 * @property {McpGrant} grant
 * @property {string[]} writes the server's write list: package denies for
 *   the role, then the grant's `deny`
 * @property {boolean} applied false for a read grant with no write list and
 *   no `allow`, which stays denied (fails closed)
 */

/**
 * @param {Record<string, unknown>} action
 * @param {Effect} effect
 * @returns {PolicyRule}
 */
const rule = (action, effect) => ({ action, effect });

/**
 * Each package `agent_policy` deny of one MCP tool that applies to `role`,
 * as server to tool names (runtime.md 4.1).
 * @param {string} role
 * @param {PolicyPackage[]} packages
 * @returns {Map<string, string[]>}
 */
function packageWrites(role, packages) {
  /** @type {Map<string, string[]>} */
  const out = new Map();
  for (const pkg of packages) {
    for (const r of pkg.agent_policy ?? []) {
      const { mcp, tool } = /** @type {Record<string, unknown>} */ (r.action);
      if (r.effect !== "deny" || typeof mcp !== "string") continue;
      if (typeof tool !== "string" || mcp === "*") continue;
      if (r.roles && !r.roles.includes(role)) continue;
      out.set(mcp, [...new Set([...(out.get(mcp) ?? []), tool])]);
    }
  }
  return out;
}

const TOOL = /^[A-Za-z0-9_-]+$/;
const SERVER =
  /^(?!plexus$)(?!plugin:plexus:plexus$)([A-Za-z0-9_.-]+|plugin:[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+)$/;

/**
 * Whether a grant has the plexus-yaml.schema.json shape. The server reads
 * plexus.yaml leniently, so a malformed grant is ignored, not applied.
 * @param {string} server @param {unknown} grant
 * @returns {grant is McpGrant}
 */
function wellFormed(server, grant) {
  if (!SERVER.test(server)) return false;
  if (grant === null || typeof grant !== "object" || Array.isArray(grant))
    return false;
  const g = /** @type {Record<string, unknown>} */ (grant);
  if (g.access !== "read" && g.access !== "write") return false;
  return Object.entries(g).every(
    ([k, v]) =>
      k === "access" ||
      (["allow", "deny", "ask"].includes(k) &&
        Array.isArray(v) &&
        v.every((t) => typeof t === "string" && TOOL.test(t))),
  );
}

/**
 * The `agent_mcp` grants of one role with their write lists (config.md
 * section 2). The write list of a server is the union of the packages'
 * `{mcp, tool}` denies that apply to the role and the grant's `deny`. A read
 * grant with no write list and no `allow` is not applied. Grants the config
 * rules refuse are dropped here too (the server reads plexus.yaml
 * leniently): a malformed grant, any grant to `poll`, `allow` with `access: write`. `ask` is ignored for roles other
 * than the coordinators.
 * @param {string} role
 * @param {AgentMcp} [agentMcp]
 * @param {PolicyPackage[]} [packages]
 * @returns {GrantState[]}
 */
export function mcpGrants(role, agentMcp = {}, packages = []) {
  if (role === "poll") return [];
  const writes = packageWrites(role, packages);
  /** @type {GrantState[]} */
  const out = [];
  const servers = agentMcp?.[role];
  if (servers === null || typeof servers !== "object") return [];
  for (const [server, grant] of Object.entries(servers)) {
    if (!wellFormed(server, grant)) continue;
    if (grant.access === "write" && grant.allow !== undefined) continue;
    const list = [
      ...new Set([...(writes.get(server) ?? []), ...(grant.deny ?? [])]),
    ];
    const applied =
      grant.access === "write" || list.length > 0 || grant.allow !== undefined;
    out.push({ server, grant, writes: list, applied });
  }
  return out;
}

/**
 * The core rules of the runtime.md 4.1 table for one role, in table order.
 * Role `poll` also gets its schedule's `mcp_read`: each server joins the
 * `except` of the MCP deny, and each tool is an `{mcp, tool}` allow. Each
 * applied grant of the role's `agent_mcp` joins the `except` too, with an
 * allow of the server (or of each `allow` tool), a deny of each `deny` tool
 * and, for coordinators, an ask of each `ask` tool. Package write denies are
 * added by `corePolicy`.
 * @param {string} role
 * @param {McpRead[]} mcpRead
 * @param {GrantState[]} grants
 * @returns {PolicyRule[]}
 */
function tableRules(role, mcpRead, grants) {
  const rules = [
    rule({ write: "**", folder: "config" }, "deny"),
    ...SERVER_OWNED_PATHS.map((p) => rule({ write: p }, "deny")),
    rule({ read: ".plexus/agent.token" }, "deny"),
    rule({ read: "sessions/**", folder: "cache" }, "deny"),
    rule({ read_secret_store: true }, "deny"),
    rule({ shell: ["git", "push"] }, "deny"),
    ...PLEXUS_DENIED.map((shell) => rule({ shell }, "deny")),
  ];
  if (role === "quick") {
    rules.push(...QUICK_DENIED.map((shell) => rule({ shell }, "deny")));
  }
  if (WRITERS.includes(role)) {
    for (const p of AGENT_WORKSPACE_PATHS)
      rules.push(rule({ write: p }, "allow"));
  }
  const reads = role === "poll" ? mcpRead : [];
  const applied = grants.filter((g) => g.applied);
  const except = [
    ...new Set([
      "plexus",
      ...reads.map((r) => r.server),
      ...applied.map((g) => g.server),
    ]),
  ];
  const coordinator = COORDINATORS.includes(role);
  rules.push(rule({ mcp: "*", except }, coordinator ? "ask" : "deny"));
  for (const { server, tools } of reads) {
    for (const tool of tools) rules.push(rule({ mcp: server, tool }, "allow"));
  }
  for (const { server: mcp, grant } of applied) {
    if (grant.access === "read" && grant.allow !== undefined) {
      for (const tool of grant.allow) rules.push(rule({ mcp, tool }, "allow"));
    } else {
      rules.push(rule({ mcp }, "allow"));
    }
    for (const tool of grant.deny ?? [])
      rules.push(rule({ mcp, tool }, "deny"));
    if (coordinator) {
      for (const tool of grant.ask ?? [])
        rules.push(rule({ mcp, tool }, "ask"));
    }
  }
  return rules;
}

/** The outlet an integration package sends for, or null. @param {PolicyPackage} pkg */
const outletOf = (pkg) =>
  pkg.id?.startsWith("integration-")
    ? pkg.id.slice("integration-".length)
    : null;

/** @param {Record<string, unknown>} a @param {Record<string, unknown>} b */
const sameAction = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The package rules that direct work turns from deny to allow: those naming
 * in `unless_direct` an action of their own integration whose mode is
 * `direct`. The permission files and the agents' instructions both come from
 * this, so they cannot disagree.
 * @param {PolicyPackage[]} packages the active packages
 * @param {ReadonlySet<string>} direct `<outlet>/<action>` of each direct action
 * @returns {{ outlet: string, name: string, action: Record<string, unknown> }[]}
 */
export function directRules(packages, direct) {
  return packages.flatMap((pkg) => {
    const outlet = outletOf(pkg);
    return (pkg.agent_policy ?? []).flatMap((r) =>
      outlet !== null &&
      r.unless_direct !== undefined &&
      direct.has(`${outlet}/${r.unless_direct}`)
        ? [{ outlet, name: r.unless_direct, action: r.action }]
        : [],
    );
  });
}

/**
 * The actions each outlet's integration lets agents take themselves, by
 * outlet: those its rules name in `unless_direct`.
 * @param {{ id: string, manifest: { agent_policy?: PackageRule[] } }[]} packages
 * @returns {Record<string, string[]>}
 */
export function directable(packages) {
  /** @type {Record<string, string[]>} */
  const out = {};
  for (const { id, manifest } of packages) {
    const outlet = outletOf({ id });
    if (outlet === null) continue;
    const names = (manifest.agent_policy ?? []).flatMap(
      (r) => r.unless_direct ?? [],
    );
    out[outlet] = [...new Set(names)].sort();
  }
  return out;
}

/**
 * The policy for one role, or for the profile `worker-yolo`: the core rules, then each active package's
 * `agent_policy` rule that applies to the role (all roles when `roles` is
 * absent). Package rules may only deny or ask; any other is dropped. Denies
 * come first and allows last, so a runtime that takes the first matching
 * rule also lets a deny win over an allow.
 * @param {string} role a role, or `worker-yolo`
 * @param {PolicyPackage[]} [packages] the active packages
 * @param {McpRead[]} [mcpRead] a poll run's schedule `mcp_read`; ignored for
 *   other roles
 * @param {AgentMcp} [agentMcp] plexus.yaml `agent_mcp`; ignored for `poll`
 * @param {ReadonlySet<string>} [direct] `<outlet>/<action>` of each action
 *   the roles that do work take themselves; ignored for the others
 * @returns {PolicyRule[]}
 */
export function corePolicy(
  role,
  packages = [],
  mcpRead = [],
  agentMcp = {},
  direct = new Set(),
) {
  // A yolo worker gets only the agent workspace allows: no Plexus deny or
  // ask, and no package rule.
  if (role === YOLO_PROFILE) {
    return AGENT_WORKSPACE_PATHS.map((p) => rule({ write: p }, "allow"));
  }
  if (!ROLES.includes(role)) throw new Error(`Unknown role ${role}.`);
  const lifted = WRITERS.includes(role) ? directRules(packages, direct) : [];
  // `git push` is denied by the table too, for a server with no integration.
  const rules = tableRules(
    role,
    mcpRead,
    mcpGrants(role, agentMcp, packages),
  ).filter((r) => !lifted.some((l) => sameAction(l.action, r.action)));
  rules.push(...lifted.map((l) => rule(l.action, "allow")));
  for (const pkg of packages) {
    for (const r of pkg.agent_policy ?? []) {
      if (r.effect !== "deny" && r.effect !== "ask") continue;
      if (r.roles && !r.roles.includes(role)) continue;
      // Only the rule itself is lifted: another package's deny still holds.
      if (
        lifted.length > 0 &&
        directRules([{ id: pkg.id, agent_policy: [r] }], direct).length > 0
      ) {
        continue;
      }
      if (
        rules.some(
          (x) => x.effect === r.effect && sameAction(x.action, r.action),
        )
      ) {
        continue;
      }
      rules.push(rule(r.action, r.effect));
    }
  }
  return rules
    .map((r, i) => ({ r, i }))
    .sort((a, b) => RANK[a.r.effect] - RANK[b.r.effect] || a.i - b.i)
    .map((x) => x.r);
}

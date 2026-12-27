// The doctor checks of OP-3b (behaviour `doctor.md`, data `operations.md`
// section 4): lock, port, version_mismatch, permissions,
// agent_mcp, overrides, delivery, schedules, backup, and proposals under `schema`. Each
// reads only; the live ones read the running server's database.

import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import {
  activePackages,
  firstPartyPackages,
  loadLayers,
} from "../assembler/assembly.js";
import { directActions } from "../config/index.js";
import { sha256Hex } from "../jcs/index.js";
import { changedOverrides, resolveLayers } from "../layers/index.js";
import { lockPath, serverJsonPath } from "../lock/index.js";
import {
  corePolicy,
  MCP_COMMAND,
  mcpGrants,
  PLEXUS_COMMAND,
  PROFILES,
  permissionsDir,
  profileRole,
  ROLES,
} from "../permissions/index.js";
import { overdueBoxes, overdueMs, renoticeNote } from "../records/overdue.js";
import { finding, withStateCopy } from "./checks.js";

/**
 * @typedef {import("./checks.js").Finding} Finding
 * @typedef {import("./checks.js").CheckContext} CheckContext
 * @typedef {import("node:sqlite").DatabaseSync} Db
 *
 * @typedef {object} LockProbe How `lock` tells a live lock from a stale one.
 * @property {string} hostname This machine.
 * @property {(pid: number) => boolean} isAlive
 * @property {(port: number) => Promise<number | null>} probeHealth
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** @param {string} file @returns {Promise<any>} */
async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Runs `fn` on the live database when there is one, else on a read-only
 * copy of `state.db`; null when there is no database or it does not open
 * (`store` reports why).
 * @template T
 * @param {CheckContext} c
 * @param {Db | undefined} db
 * @param {(db: Db) => T} fn
 * @returns {Promise<T | null>}
 */
async function readState(c, db, fn) {
  try {
    return db ? fn(db) : await withStateCopy(c.dataDir, fn);
  } catch {
    return null;
  }
}

/**
 * `lock`: a lock with a dead pid, another host, or a live pid that
 * `/health` does not confirm.
 * @param {CheckContext} c
 * @param {LockProbe} probe
 * @returns {Promise<Finding[]>}
 */
export async function checkLock(c, probe) {
  const held = await readJson(lockPath(c.dataDir));
  if (!held) return [];
  /** @param {string} why */
  const stale = (why) => [
    finding(
      "lock",
      "error",
      `The lock .plexus/server.lock ${why}`,
      "plexus start --break-lock",
    ),
  ];
  if (typeof held.host === "string" && held.host !== probe.hostname) {
    return stale(`is held by another host, ${held.host}`);
  }
  if (!Number.isInteger(held.pid) || !probe.isAlive(held.pid)) {
    return stale(`names pid ${held.pid}, which is not running`);
  }
  const port = (await readJson(serverJsonPath(c.dataDir)))?.port;
  if (!Number.isInteger(port) || (await probe.probeHealth(port)) !== held.pid) {
    return stale(`names pid ${held.pid}, which /health does not confirm`);
  }
  return [];
}

/**
 * `port`: the configured port is held by another process.
 * @param {CheckContext} c
 * @returns {Promise<Finding[]>}
 */
export async function checkPort(c) {
  const port = c.settings.server?.port;
  if (!Number.isInteger(port)) return [];
  const held = await new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", (err) =>
      resolve(/** @type {any} */ (err)?.code === "EADDRINUSE"),
    );
    server.listen({ host: "127.0.0.1", port }, () =>
      server.close(() => resolve(false)),
    );
  });
  return held
    ? [
        finding(
          "port",
          "error",
          `Port ${port} (server.port) is held by another process`,
          "Set server.port in config/local.yaml",
        ),
      ]
    : [];
}

/**
 * `version_mismatch`: this version differs from `server.json` `version`.
 * @param {CheckContext} c
 * @param {string} version
 * @returns {Promise<Finding[]>}
 */
export async function checkVersion(c, version) {
  const info = await readJson(serverJsonPath(c.dataDir));
  if (typeof info?.version !== "string" || info.version === version) return [];
  return [
    finding(
      "version_mismatch",
      "warn",
      `The CLI is version ${version}; server.json names version ${info.version}`,
      "plexus restart",
    ),
  ];
}

/**
 * `plugin_state`: agents run the `plexus` command by name, so it must be on
 * the PATH they inherit from the server.
 * @param {Record<string, string | undefined>} env The server's environment.
 * @param {string} platform
 * @returns {Finding[]}
 */
export function checkAgentCommand(env, platform) {
  const win = platform === "win32";
  const key = Object.keys(env).find(
    (k) => k === "PATH" || (win && k.toLowerCase() === "path"),
  );
  if (!key) return [];
  const command = PLEXUS_COMMAND[0];
  const names = win
    ? [".exe", ".cmd", ".bat"].map((ext) => command + ext)
    : [command];
  const found = String(env[key])
    .split(win ? ";" : ":")
    .map((dir) => dir.replaceAll('"', "").trim())
    .some(
      (dir) => dir !== "" && names.some((n) => existsSync(path.join(dir, n))),
    );
  if (found) return [];
  return [
    finding(
      "plugin_state",
      "warn",
      `No ${command} command on the server's PATH, so agents cannot reach Plexus.`,
      "Install the plexus command globally, then run plexus restart",
    ),
  ];
}

/**
 * The active packages (installed and enabled first-party) as the policy
 * takes them.
 * @param {CheckContext} c
 */
async function policyPackages(c) {
  const active = activePackages(await firstPartyPackages(c.plexus), c.packages);
  return active.map((p) => ({
    id: p.id,
    agent_policy: p.manifest.agent_policy ?? [],
  }));
}

/** The runtime's `unmapped` note for a server it cannot load (runtime.md 6). */
const NOT_FOUND =
  /^MCP server (\S+) is not in ~\/\.claude\.json or an enabled plugin/;

/**
 * `agent_mcp`: each grant of plexus.yaml `agent_mcp` (config.md section 2).
 * A read grant with no write list and no `allow` is not applied (error);
 * each write grant and each read grant without `allow` is stated (info).
 * With the server running, a granted server the runtime plugin cannot find
 * is a warning.
 * @param {CheckContext} c
 * @param {{ call: (id: string, method: string, params: Record<string, unknown>) => Promise<Record<string, any>>, cacheDir?: string } | null} live
 * @returns {Promise<Finding[]>}
 */
export async function checkAgentMcp(c, live) {
  const agentMcp = c.plexus.agent_mcp;
  if (!agentMcp || typeof agentMcp !== "object") return [];
  const file = path.join(c.configDir, "plexus.yaml");
  const packages = await policyPackages(c);
  /** @type {Finding[]} */
  const out = [];
  for (const role of ROLES) {
    const grants = mcpGrants(role, agentMcp, packages);
    for (const { server, grant, applied } of grants) {
      const key = `agent_mcp.${role}.${server}`;
      if (!applied) {
        out.push(
          finding(
            "agent_mcp",
            "error",
            `${key}: no write list and no allow, so the read grant is not applied and ${server} stays denied`,
            `Edit ${file}: ${key}.deny or ${key}.allow`,
          ),
        );
      } else if (grant.access === "write") {
        out.push(
          finding(
            "agent_mcp",
            "info",
            `${key}: ${role} may call every tool of ${server} without approval`,
          ),
        );
      } else if (grant.allow === undefined) {
        out.push(
          finding(
            "agent_mcp",
            "info",
            `${key}: tools ${server} adds after its write list is written are allowed`,
          ),
        );
      }
    }
    if (!live?.call || typeof c.plexus.runtime !== "string") continue;
    const granted = new Set(
      grants.filter((g) => g.applied).map((g) => g.server),
    );
    if (granted.size === 0) continue;
    let res;
    try {
      res = await live.call(`runtime-${c.plexus.runtime}`, "permissions", {
        role,
        policy: corePolicy(
          role,
          packages,
          [],
          agentMcp,
          directActions(c.plexus),
        ),
        plexus_command: [...PLEXUS_COMMAND],
        mcp_command: [...MCP_COMMAND],
        data_dir: c.dataDir,
        config_dir: c.configDir,
        cache_dir: live.cacheDir ?? "",
      });
    } catch {
      continue;
    }
    if (res?.ok !== true) continue;
    for (const u of /** @type {{ note: string }[]} */ (res.unmapped ?? [])) {
      const server = NOT_FOUND.exec(u.note)?.[1];
      if (server === undefined || !granted.has(server)) continue;
      out.push(
        finding(
          "agent_mcp",
          "warn",
          `agent_mcp.${role}.${server}: ${server} is not in ~/.claude.json or an enabled plugin`,
          `Edit ${file}: agent_mcp.${role}.${server} (name the server as Claude Code lists it: <name>, or plugin:<plugin>:<server>)`,
        ),
      );
    }
  }
  return out;
}

/**
 * `permissions`: each launch file the runtime plugin would write now is on
 * disk with that content. Asks the plugin (its `permissions` has no side
 * effects); a plugin that does not answer is left to `plugin_state`.
 * @param {CheckContext} c
 * @param {{ call: (id: string, method: string, params: Record<string, unknown>) => Promise<Record<string, any>>, cacheDir?: string }} live
 * @returns {Promise<Finding[]>}
 */
export async function checkPermissions(c, live) {
  if (typeof c.plexus.runtime !== "string") return [];
  const runtime = `runtime-${c.plexus.runtime}`;
  const packages = await policyPackages(c);
  /** @type {Finding[]} */
  const out = [];
  for (const profile of PROFILES) {
    const role = profileRole(profile);
    const which = profile === role ? `role ${role}` : `profile ${profile}`;
    let res;
    try {
      res = await live.call(runtime, "permissions", {
        role,
        policy: corePolicy(
          profile,
          packages,
          [],
          c.plexus.agent_mcp,
          directActions(c.plexus),
        ),
        plexus_command: [...PLEXUS_COMMAND],
        mcp_command: [...MCP_COMMAND],
        data_dir: c.dataDir,
        config_dir: c.configDir,
        cache_dir: live.cacheDir ?? "",
      });
    } catch {
      return out;
    }
    if (res?.ok !== true) return out;
    const dir = permissionsDir(c.dataDir, runtime, profile);
    for (const f of /** @type {{ name: string, content: string }[]} */ (
      res.launch?.files ?? []
    )) {
      const file = path.join(dir, f.name);
      const text = await fs.readFile(file, "utf8").catch(() => null);
      if (text === f.content) continue;
      out.push(
        finding(
          "permissions",
          "warn",
          text === null
            ? `Permission file ${file} for ${which} is missing`
            : `permission files out of date: ${file} for ${which}`,
          "plexus restart",
        ),
      );
    }
    for (const u of /** @type {{ rule: unknown, note: string }[]} */ (
      res.unmapped ?? []
    )) {
      const rule = typeof u.rule === "string" ? u.rule : JSON.stringify(u.rule);
      out.push(
        finding(
          "permissions",
          "info",
          `${runtime} cannot enforce rule ${rule} for ${which} fully: ${u.note}`,
        ),
      );
    }
  }
  return out;
}

/** Repositories `checkBranchProtection` asks about, most recent first. */
const MAX_REPOS = 20;

/**
 * `permissions`: where agents push themselves, the default branch of each
 * GitHub repository Plexus has seen a pull request of should be protected,
 * since a push rule cannot tell branches apart. A repository the plugin
 * cannot read is left out.
 * @param {CheckContext} c
 * @param {{ call: (id: string, method: string, params: Record<string, unknown>) => Promise<Record<string, any>> }} live
 * @param {Db} db
 * @returns {Promise<Finding[]>}
 */
export async function checkBranchProtection(c, live, db) {
  const projects = Object.keys(c.plexus.send_policy?.github?.projects ?? {});
  const pushes = [null, ...projects].some((p) =>
    directActions(c.plexus, p).has("github/push"),
  );
  if (!pushes) return [];
  const rows = /** @type {{ ref_id: string }[]} */ (
    /** @type {unknown} */ (
      db
        .prepare(
          "SELECT ref_id FROM ref_cache WHERE system = 'github' AND kind = 'pr' ORDER BY fetched_at DESC",
        )
        .all()
    )
  );
  const repos = [...new Set(rows.map((r) => r.ref_id.split("#")[0]))];
  if (repos.length === 0) return [];
  let res;
  try {
    res = await live.call("integration-github", "refs.get", {
      refs: repos
        .slice(0, MAX_REPOS)
        .map((id) => ({ system: "github", kind: "repo", id })),
    });
  } catch {
    return [];
  }
  if (res?.ok !== true) return [];
  return /** @type {any[]} */ (res.items)
    .filter((i) => i.ok && i.state === "open" && i.detail?.protected === false)
    .map((i) =>
      finding(
        "permissions",
        "warn",
        `Agents may push to ${i.ref.id} themselves, and its default branch ${i.detail.default_branch} is not protected`,
        `Protect ${i.detail.default_branch} on GitHub, or set push to ask in Settings > Send policy`,
      ),
    );
}

/**
 * `overrides`: instruction files that are not used and why, the user's
 * versions of a built-in file that has changed since, and leftover overlays.
 * @param {CheckContext} c
 * @param {Db | undefined} db
 * @returns {Promise<Finding[]>}
 */
export async function checkOverrides(c, db) {
  const layers = await loadLayers({
    configDir: c.configDir,
    packages: c.packages,
    log: () => {},
    plexus: c.plexus,
  });
  const { findings, overrides } = resolveLayers(layers);
  const out = findings
    .filter((f) => f.severity === "error")
    .map((f) =>
      finding(
        "overrides",
        "error",
        `${f.path} (${f.layer}): ${f.message}`,
        f.layer === "user"
          ? "Correct it in Settings > Config files"
          : `Update or remove the package ${f.layer}`,
      ),
    );
  const changed = await readState(c, db, (d) => changedOverrides(d, overrides));
  for (const file of changed ?? []) {
    out.push(
      finding(
        "overrides",
        "warn",
        `${file}: the built-in version changed since you wrote yours`,
        "Compare the two in Settings > Config files, then save yours",
      ),
    );
  }
  const old = await fs
    .readdir(path.join(c.configDir, "custom", "overlays"), {
      recursive: true,
      withFileTypes: true,
    })
    .catch(() => []);
  if (old.some((e) => e.isFile())) {
    out.push(
      finding(
        "overrides",
        "warn",
        "The files in custom/overlays are no longer read",
        "Ask an agent to turn each into a whole-file version in custom/skills or custom/roles, then delete the folder",
      ),
    );
  }
  return out;
}

/**
 * `delivery`: overdue messages, with counts per mailbox.
 * @param {CheckContext} c
 * @param {Db} db
 * @returns {Finding[]}
 */
export function checkDelivery(c, db) {
  const boxes = overdueBoxes(db, c.now, overdueMs(c.settings));
  if (!boxes.length) return [];
  const total = boxes.reduce((n, b) => n + b.count, 0);
  return [
    finding(
      "delivery",
      "warn",
      `${total} overdue message${total === 1 ? "" : "s"}: ${boxes.map((b) => `${b.box} ${b.count}${renoticeNote(b)}`).join(", ")}`,
      "Open the dashboard header",
    ),
  ];
}

/** Exits that count as a run for `schedules`; `skipped` is not a run. */
const RUN_EXITS = new Set(["ok", "failed", "timeout"]);

/**
 * `schedules`: an entry whose last 3 runs exited `failed` or `timeout`.
 * @param {Db} db
 * @returns {Finding[]}
 */
export function checkSchedules(db) {
  /** @type {Map<string, string[]>} */
  const last = new Map();
  const rows = db
    .prepare(
      "SELECT data FROM events WHERE type = 'schedule.run' ORDER BY seq DESC",
    )
    .all();
  for (const row of rows) {
    let data;
    try {
      data = JSON.parse(String(row.data));
    } catch {
      continue;
    }
    if (typeof data?.entry !== "string" || !RUN_EXITS.has(data.exit)) continue;
    const exits = last.get(data.entry) ?? [];
    if (exits.length < 3) exits.push(data.exit);
    last.set(data.entry, exits);
  }
  return [...last.entries()]
    .filter(([, e]) => e.length === 3 && e.every((x) => x !== "ok"))
    .map(([entry]) => entry)
    .sort()
    .map((entry) =>
      finding(
        "schedules",
        "warn",
        `Schedule ${entry}: the last 3 runs exited failed or timeout`,
        "plexus doctor --check schedules --json",
      ),
    );
}

/**
 * `backup`: no backup, or the last older than `backup.warn_after_days`.
 * @param {CheckContext} c
 * @param {Db | undefined} db
 * @returns {Promise<Finding[]>}
 */
export async function checkBackup(c, db) {
  const value = await readState(c, db, (d) => {
    const row = /** @type {any} */ (
      d.prepare("SELECT value FROM meta WHERE key = 'last_backup_at'").get()
    );
    return row ? String(row.value) : "";
  });
  if (value === null) return [];
  const fix = "Back up from the dashboard (Settings, Backup)";
  const at = /^\d+$/.test(value) ? Number(value) : Date.parse(value);
  if (value === "" || Number.isNaN(at)) {
    return [finding("backup", "warn", "No backup has been made", fix)];
  }
  const days = c.settings.backup?.warn_after_days ?? 7;
  if (c.now - at <= days * DAY_MS) return [];
  const age = Math.floor((c.now - at) / DAY_MS);
  return [
    finding(
      "backup",
      "warn",
      `The last backup is ${age} days old (backup.warn_after_days is ${days})`,
      fix,
    ),
  ];
}

/**
 * `schema`: every `proposed` proposal's folder exists and its files still
 * have their recorded hashes.
 * @param {CheckContext} c
 * @param {Db | undefined} db
 * @returns {Promise<Finding[]>}
 */
export async function checkProposals(c, db) {
  const rows =
    (await readState(c, db, (d) =>
      d
        .prepare(
          "SELECT name, path, files FROM proposals WHERE state = 'proposed' ORDER BY path",
        )
        .all(),
    )) ?? [];
  /** @type {Finding[]} */
  const out = [];
  for (const row of rows) {
    const name = String(row.name);
    const folder = String(row.path);
    /** @type {{ path: string, sha256: string }[]} */
    let files = [];
    try {
      files = JSON.parse(String(row.files));
    } catch {
      // The table's CHECK keeps this valid JSON.
    }
    for (const f of files) {
      const file = path.join(
        c.dataDir,
        ...folder.split("/"),
        ...f.path.split("/"),
      );
      const bytes = await fs.readFile(file).catch(() => null);
      if (bytes && sha256Hex(bytes) === f.sha256) continue;
      out.push(
        finding(
          "schema",
          "warn",
          `Proposal ${name} (${folder}): ${f.path} is ${bytes ? "changed since it was proposed" : "missing"}`,
          `Reject proposal ${name} in the dashboard`,
        ),
      );
    }
  }
  return out;
}

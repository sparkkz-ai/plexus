// The permission files (plugin runtime.md 4.2): calls the runtime plugin's
// `permissions` for one profile, writes the launch files under
// `.plexus/permissions/<runtime plugin id>/<profile>/` (a poll run with `mcp_read`
// uses `<role>/<hash of its MCP rules>/`), and tracks the hashes of
// folder files in `plugin_state` key `core.permissions`.

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { atomicWrite } from "../store/documents/store.js";
import { corePolicy, directRules, PROFILES, profileRole } from "./policy.js";

/** argv prefix of the Plexus CLI, as agents type it. */
export const PLEXUS_COMMAND = Object.freeze(["plexus"]);
/** argv that starts the Plexus MCP server (API `mcp.md`). */
export const MCP_COMMAND = Object.freeze(["plexus", "mcp"]);
/** The `plugin_state` key holding the hashes of written folder files. */
export const STATE_KEY = "core.permissions";

/** Launch file names (runtime.schema.json permissionsResult). */
const FILE_NAME = /^[A-Za-z0-9._-]+$/;
const FILE_REF = /\{file:([^}]*)\}/g;

/**
 * @typedef {import("./policy.js").PolicyPackage} PolicyPackage
 * @typedef {{ path: string, content: string, replace_if: string[] }} FolderFile
 * @typedef {{ permission_argv: string[], folder_files: FolderFile[] }} Permissions
 * @typedef {object} PermissionsDeps
 * @property {string} dataDir
 * @property {string} configDir
 * @property {string} cacheDir `<OS cache dir>/plexus`
 * @property {import("../store/state/index.js").StateDb} state
 * @property {{ call(id: string, method: string, params?: Record<string, unknown>): Promise<Record<string, any>> }} plugins
 * @property {() => PolicyPackage[] | Promise<PolicyPackage[]>} [packages]
 *   the active packages, whose `agent_policy` rules join the core policy
 * @property {() => import("./policy.js").AgentMcp | undefined} [agentMcp]
 *   plexus.yaml `agent_mcp`, read at each call
 * @property {(project?: string) => ReadonlySet<string>} [direct]
 *   `<outlet>/<action>` of each action with mode `direct`, for a job of
 *   `project` or for no project
 * @property {() => string} [randomHex] temporary file names for atomic writes
 */

/** @param {string} text */
const sha256 = (text) =>
  crypto.createHash("sha256").update(text, "utf8").digest("hex");

/** @param {ReadonlySet<string>} a @param {ReadonlySet<string>} b */
const sameSet = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));

/**
 * The folder of one profile's launch files: a role, or `worker-yolo`.
 * @param {string} dataDir @param {string} runtime runtime plugin id
 * @param {string} role
 */
export function permissionsDir(dataDir, runtime, role) {
  return path.join(dataDir, ".plexus", "permissions", runtime, role);
}

/** @param {string} file */
async function readOrNull(file) {
  try {
    return await fs.readFile(file, "utf8");
  } catch (err) {
    if (/** @type {any} */ (err)?.code === "ENOENT") return null;
    throw err;
  }
}

/**
 * Checks the runtime's answer before anything is written.
 * @param {Record<string, any>} res
 * @param {string} where
 */
function checkResult(res, where) {
  if (res?.ok !== true) {
    throw new Error(
      `${where} failed: ${res?.code ?? "internal"}: ${res?.reason ?? ""}`.trim(),
    );
  }
  const files = /** @type {{ name: string, content: string }[]} */ (
    res.launch?.files ?? []
  );
  const names = new Set();
  for (const f of files) {
    if (!FILE_NAME.test(f.name) || f.name === "." || f.name === "..") {
      throw new Error(`${where} returned an invalid file name ${f.name}.`);
    }
    names.add(f.name);
  }
  for (const arg of /** @type {string[]} */ (res.launch?.argv ?? [])) {
    for (const [, name] of arg.matchAll(FILE_REF)) {
      if (!names.has(name)) {
        throw new Error(`${where} refers to a missing file ${name}.`);
      }
    }
  }
  for (const f of /** @type {{ path: string }[]} */ (res.folder ?? [])) {
    const parts = f.path.split(/[\\/]/);
    if (
      path.isAbsolute(f.path) ||
      /^[A-Za-z]:/.test(f.path) ||
      parts.includes("..")
    ) {
      throw new Error(`${where} returned an invalid folder path ${f.path}.`);
    }
  }
}

/**
 * @param {PermissionsDeps} deps
 */
export function createPermissions(deps) {
  /**
   * Records the hash of each folder file's content and returns the files
   * with the hashes recorded before this call as `replace_if`.
   * @param {string} runtime
   * @param {{ path: string, content: string }[]} folder
   * @returns {Promise<FolderFile[]>}
   */
  function trackFolderFiles(runtime, folder) {
    return deps.state.writeTransaction((tx) => {
      const row = /** @type {{ value: string } | undefined} */ (
        tx.db
          .prepare(
            "SELECT value FROM plugin_state WHERE plugin = ? AND key = ?",
          )
          .get(runtime, STATE_KEY)
      );
      /** @type {Record<string, string[]>} */
      const known = row ? JSON.parse(row.value) : {};
      /** @type {Record<string, string[]>} */
      const next = { ...known };
      const out = folder.map((f) => {
        const earlier = known[f.path] ?? [];
        next[f.path] = [
          ...new Set([...(next[f.path] ?? []), sha256(f.content)]),
        ].sort();
        return { path: f.path, content: f.content, replace_if: [...earlier] };
      });
      if (JSON.stringify(next) !== JSON.stringify(known)) {
        tx.db
          .prepare(
            `INSERT INTO plugin_state (plugin, key, value, updated_at) VALUES (?, ?, ?, ?)
             ON CONFLICT (plugin, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
          )
          .run(runtime, STATE_KEY, JSON.stringify(next), tx.nowMs);
      }
      return out;
    });
  }

  /**
   * The permission argv and folder files of one role (the seam
   * `session.start` takes), or of the profile `profile` of that role (the
   * yolo worker's `worker-yolo`). Writes each launch file only when its content
   * changed. A poll run's `mcp_read` (its schedule's) becomes MCP rules in
   * the policy for role `poll` only; its files then go in a subfolder named
   * by the hash of those rules, so schedules with different lists do not
   * share a launch file. A project whose direct actions differ from the
   * default gets a subfolder in the same way.
   * @param {{ runtime: string, role: string, profile?: string, project?: string, mcp_read?: import("./policy.js").McpRead[] }} a
   *   `runtime` is the runtime plugin id; `profile` defaults to `role`
   * @returns {Promise<Permissions>}
   */
  async function permissionsFor({
    runtime,
    role,
    profile = role,
    project,
    mcp_read,
  }) {
    if (!PROFILES.includes(profile) || profileRole(profile) !== role) {
      throw new Error(`Profile ${profile} is not one of role ${role}.`);
    }
    const reads = role === "poll" && mcp_read?.length ? mcp_read : [];
    const packages = (await deps.packages?.()) ?? [];
    const direct = deps.direct?.(project) ?? new Set();
    const policy = corePolicy(
      profile,
      packages,
      reads,
      deps.agentMcp?.(),
      direct,
    );
    const own =
      profile === role &&
      project !== undefined &&
      !sameSet(direct, deps.direct?.() ?? new Set());
    const mcp = reads.length
      ? corePolicy(role, [], reads).filter((r) => "mcp" in r.action)
      : null;
    const where = `${runtime} permissions`;
    const res = await deps.plugins.call(runtime, "permissions", {
      role,
      policy,
      plexus_command: [...PLEXUS_COMMAND],
      mcp_command: [...MCP_COMMAND],
      data_dir: deps.dataDir,
      config_dir: deps.configDir,
      cache_dir: deps.cacheDir,
    });
    checkResult(res, where);

    const base = permissionsDir(deps.dataDir, runtime, profile);
    const key = mcp ?? (own ? [...direct].sort() : null);
    const dir = key
      ? path.join(base, sha256(JSON.stringify(key)).slice(0, 12))
      : base;
    for (const f of /** @type {{ name: string, content: string }[]} */ (
      res.launch.files
    )) {
      const file = path.join(dir, f.name);
      if ((await readOrNull(file)) === f.content) continue;
      await atomicWrite(
        file,
        f.content,
        deps.randomHex ? { randomHex: deps.randomHex } : {},
      );
    }
    const permission_argv = /** @type {string[]} */ (res.launch.argv).map(
      (arg) => arg.replace(FILE_REF, (_, name) => path.join(dir, name)),
    );
    const folder_files = await trackFolderFiles(runtime, res.folder ?? []);
    return { permission_argv, folder_files };
  }

  /**
   * What an agent working for `project` (or no project) does itself: each
   * direct action with the commands it may use, for its instructions.
   * @param {string} [project]
   * @returns {Promise<{ outlet: string, name: string, commands: string[] }[]>}
   */
  async function directWork(project) {
    const packages = (await deps.packages?.()) ?? [];
    /** @type {Map<string, { outlet: string, name: string, commands: string[] }>} */
    const out = new Map();
    for (const { outlet, name, action } of directRules(
      packages,
      deps.direct?.(project) ?? new Set(),
    )) {
      const key = `${outlet}/${name}`;
      const entry = out.get(key) ?? { outlet, name, commands: [] };
      if (Array.isArray(action.shell)) {
        entry.commands.push(action.shell.join(" "));
      }
      out.set(key, entry);
    }
    return [...out.values()];
  }

  return { permissionsFor, directWork };
}

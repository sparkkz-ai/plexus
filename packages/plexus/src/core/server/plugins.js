// The `starting_plugins` step's assembly (SV-8): the plugin list built from
// the first-party plugins and the installed packages (plugin README 2.3, 2.6
// and 3), and the runtime's agent files kept current at start-up
// (migrations.md "Upgrade" step 4; runtime.md 4.3 and 5).

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { MANIFEST_FILE } from "../packages/index.js";
import { MCP_COMMAND, ROLES } from "../permissions/index.js";

/**
 * @typedef {import("../supervisor/index.js").PluginDef} PluginDef
 * @typedef {import("./assembly.js").InstalledPackage} InstalledPackage
 */

/** The first-party packages shipped inside the plexus package. */
export const FIRST_PARTY_DIR = fileURLToPath(
  new URL("../../../plugins/", import.meta.url),
);

/** The `plugin_state` key holding the hash of the last installed skills. */
export const SKILLS_KEY = "core.skills";

/** @param {unknown} err */
const errorText = (err) => (err instanceof Error ? err.message : String(err));

/** @param {string} text */
const sha256 = (text) =>
  crypto.createHash("sha256").update(text, "utf8").digest("hex");

/**
 * The plugin definitions of one package manifest.
 * @param {string} dir
 * @param {Record<string, any>} manifest
 * @returns {PluginDef[]}
 */
function defsOf(dir, manifest) {
  /** @type {any[]} */
  const declared = manifest.secrets ?? [];
  /** @param {any} s */
  const nameOf = (s) => (typeof s === "string" ? s : s?.name);
  return (manifest.plugins ?? []).map((/** @type {any} */ p) => ({
    id: p.id,
    interface: p.interface,
    dir,
    entry: p.entry ?? {},
    secrets: Array.isArray(p.secrets)
      ? declared.filter((s) => p.secrets.includes(nameOf(s)))
      : declared,
    env_passthrough: p.env_passthrough ?? [],
    whoami_env: p.whoami_env ?? [],
    package: manifest.id,
    version: manifest.version,
  }));
}

/**
 * Every plugin that can run: the first-party plugins, then those of the
 * installed packages. A first-party package that cannot be read is logged
 * and left out.
 * @param {InstalledPackage[]} packages
 * @param {(message: string, error: unknown) => void} log
 * @param {string} [firstPartyDir]
 * @returns {Promise<PluginDef[]>}
 */
export async function pluginDefs(
  packages,
  log,
  firstPartyDir = FIRST_PARTY_DIR,
) {
  /** @type {PluginDef[]} */
  const out = [];
  const names = (await fs.readdir(firstPartyDir, { withFileTypes: true }))
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  for (const name of names) {
    const dir = path.join(firstPartyDir, name);
    try {
      const manifest = YAML.parse(
        await fs.readFile(path.join(dir, MANIFEST_FILE), "utf8"),
        { version: "1.2" },
      );
      out.push(...defsOf(dir, manifest ?? {}));
    } catch (err) {
      log(`reading plugin package ${name}: ${errorText(err)}`, err);
    }
  }
  for (const p of packages) out.push(...defsOf(p.dir, p.manifest));
  return out;
}

/**
 * Whether `startAll` starts a plugin (README 2.6): its id is in `plugins:`,
 * and a host or runtime is the one `host:` or `runtime:` selects, or a host
 * that still has a live session. With no `plugins:` list, only plugins the
 * caller passed in start.
 * @param {object} o
 * @param {() => Record<string, any>} o.plexus
 * @param {PluginDef[]} o.defs
 * @param {Set<string>} o.liveHosts
 * @param {boolean} o.given The plugins came from `options.plugins`.
 */
export function enabledRule({ plexus, defs, liveHosts, given }) {
  const kinds = new Map(defs.map((d) => [d.id, d.interface]));
  return (/** @type {string} */ id) => {
    const p = plexus();
    if (!Array.isArray(p.plugins)) return given;
    if (!p.plugins.includes(id)) return false;
    const kind = kinds.get(id);
    if (kind === "host") return id === `host-${p.host}` || liveHosts.has(id);
    if (kind === "runtime") return id === `runtime-${p.runtime}`;
    return true;
  };
}

/**
 * Runs `after` once each named handler in `table` succeeds: the commands
 * after which the runtime's agent files are regenerated (runtime.md 4.3 and
 * 5).
 * @param {Record<string, import("../registry/handlers.js").Handler>} table
 *   Changed in place.
 * @param {string[]} names
 * @param {(name: string) => Promise<void>} after
 */
export function runAfter(table, names, after) {
  for (const name of names) {
    const base = table[name];
    if (!base) continue;
    table[name] = async (args, ctx) => {
      const result = await base(args, ctx);
      await after(name);
      return result;
    };
  }
}

/**
 * Writes the runtime's permission files for every role, and installs the
 * resolved skills when they differ from the last install (hash in
 * `plugin_state` key `core.skills`). Never throws: each failure is logged.
 * @param {object} o
 * @param {string} o.dataDir
 * @param {string} o.runtime The runtime plugin id.
 * @param {import("../store/state/index.js").StateDb} o.state
 * @param {{ call(id: string, method: string, params?: Record<string, unknown>): Promise<Record<string, any>> }} o.plugins
 * @param {(a: { runtime: string, role: string }) => Promise<unknown>} o.permissionsFor
 * @param {{ name: string, text: string }[]} o.skills The resolved skills.
 * @param {(message: string, error: unknown) => void} o.log
 */
export async function syncAgentFiles(o) {
  for (const role of ROLES) {
    try {
      await o.permissionsFor({ runtime: o.runtime, role });
    } catch (err) {
      log(o, `writing the ${role} permission files`, err);
    }
  }
  try {
    await installSkills(o);
  } catch (err) {
    log(o, "installing skills", err);
  }
}

/**
 * @param {{ runtime: string, log: (message: string, error: unknown) => void }} o
 * @param {string} what @param {unknown} err
 */
function log(o, what, err) {
  o.log(`${o.runtime}: ${what} failed: ${errorText(err)}`, err);
}

/** @param {Parameters<typeof syncAgentFiles>[0]} o */
async function installSkills(o) {
  const skills = [...o.skills].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  const hash = sha256(
    JSON.stringify({
      skills: skills.map((s) => [s.name, s.text]),
      mcp_command: MCP_COMMAND,
    }),
  );
  const read = /** @type {{ value: string } | undefined} */ (
    o.state.db
      .prepare("SELECT value FROM plugin_state WHERE plugin = ? AND key = ?")
      .get(o.runtime, SKILLS_KEY)
  );
  if (read && JSON.parse(read.value) === hash) return;

  const root = path.join(o.dataDir, ".plexus", "cache", "skills");
  await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  const list = [];
  for (const s of skills) {
    const dir = path.join(root, s.name);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "SKILL.md"), s.text);
    list.push({ name: s.name, path: dir });
  }
  const res = await o.plugins.call(o.runtime, "installSkills", {
    skills: list,
    mcp_command: [...MCP_COMMAND],
  });
  if (res?.ok !== true) {
    throw new Error(`${res?.code ?? "internal"}: ${res?.reason ?? ""}`.trim());
  }
  await o.state.writeTransaction((tx) => {
    tx.db
      .prepare(
        `INSERT INTO plugin_state (plugin, key, value, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (plugin, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(o.runtime, SKILLS_KEY, JSON.stringify(hash), tx.nowMs);
  });
}

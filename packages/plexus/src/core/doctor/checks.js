// The doctor checks of OP-3a (behaviour `doctor.md`, data `operations.md`
// section 4). Each reads files only: `state.db` is read from a copy and git
// runs without optional locks, so nothing in either folder changes.

import { execFile as nodeExecFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import YAML from "yaml";
import { pluginSettings } from "../assembler/plugin-config.js";
import {
  ConfigError,
  LAYER_LOCAL,
  LAYER_PLEXUS,
  LAYER_SETTINGS,
  loadPlexusYaml,
} from "../config/index.js";
import { reviewerLeftovers } from "../config/reviewer-mode.ts";
import { isValidJobId } from "../ids/index.js";
import { loadSteps } from "../migrations/index.js";
import { secretName } from "../packages/validate.js";
import { validate } from "../schemas/index.js";
import { secretAccount, USER_TOKEN } from "../secrets/store.js";
import {
  activePackages,
  firstPartyPackages,
  installedPackages,
} from "../server/assembly.js";
import { measureSize, sizeFinding } from "../storage/size.js";
import { FORMAT_VERSION, stateDbPath } from "../store/state/index.js";
import { GITIGNORE_LINES } from "../store/write.js";

/**
 * @typedef {{ check: string, severity: "error" | "warn" | "info", message: string, fix: string | null }} Finding
 *
 * @typedef {object} CheckContext
 * @property {string} dataDir
 * @property {string} configDir
 * @property {string} platform
 * @property {{ status(account: string): Promise<{ present: boolean }> } | undefined} secrets
 * @property {Record<string, any>} settings Effective settings, or the
 *   defaults when they do not load (`config` reports why).
 * @property {Record<string, string>} sources The layer of each setting.
 * @property {Record<string, any>} plexus plexus.yaml as parsed, `{}` when it
 *   does not parse (`config` reports why).
 * @property {import("../server/assembly.js").InstalledPackage[]} packages
 * @property {(args: string[], cwd: string) => Promise<string>} git
 * @property {number} now Epoch milliseconds when the run began.
 */

const run = promisify(nodeExecFile);

const GIT_TIMEOUT_MS = 30000;

/**
 * Runs git read-only: no index refresh (`--no-optional-locks`).
 * @param {string[]} args
 * @param {string} cwd
 */
export async function readGit(args, cwd) {
  const { stdout } = await run("git", ["--no-optional-locks", ...args], {
    cwd,
    windowsHide: true,
    // A git that never exits fails its check instead of blocking the doctor.
    timeout: GIT_TIMEOUT_MS,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout;
}

/**
 * @param {string} check
 * @param {Finding["severity"]} severity
 * @param {string} message
 * @param {string | null} [fix]
 * @returns {Finding}
 */
export const finding = (check, severity, message, fix = null) => ({
  check,
  severity,
  message,
  fix,
});

/** @param {string} root @param {string} file */
const rel = (root, file) => path.relative(root, file).split(path.sep).join("/");

/** @param {unknown} err */
const errorText = (err) => (err instanceof Error ? err.message : String(err));

/** @param {string} file */
async function exists(file) {
  try {
    await fs.lstat(file);
    return true;
  } catch {
    return false;
  }
}

/** @param {string} dir @returns {Promise<string[]>} */
async function subFolders(dir) {
  try {
    return (await fs.readdir(dir, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

const MIN_NODE = [22, 13, 0];

/**
 * `node`: Node 22.18 or later (D18).
 * @param {string} version
 * @returns {Finding[]}
 */
export function checkNode(version) {
  const plain = version.replace(/^v/, "");
  const v = plain.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((v[i] ?? 0) > MIN_NODE[i]) return [];
    if ((v[i] ?? 0) < MIN_NODE[i]) {
      return [
        finding(
          "node",
          "error",
          `Node ${plain} is older than 22.18`,
          "Install Node 22.18 or later",
        ),
      ];
    }
  }
  return [];
}

/**
 * Runs `fn` on a read-only copy of `state.db` (and its WAL) in a temporary
 * folder: opening the database in place would create `-shm` and `-wal`
 * files in the data folder. Resolves null when there is no database.
 * @template T
 * @param {string} dataDir
 * @param {(db: DatabaseSync) => T} fn
 * @returns {Promise<T | null>}
 */
export async function withStateCopy(dataDir, fn) {
  const file = stateDbPath(dataDir);
  if (!(await exists(file))) return null;
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "px-doctor-"));
  /** @type {DatabaseSync | undefined} */
  let db;
  try {
    const copy = path.join(tmp, "state.db");
    await fs.copyFile(file, copy);
    await fs.copyFile(`${file}-wal`, `${copy}-wal`).catch(() => {});
    db = new DatabaseSync(copy, { readOnly: true });
    return fn(db);
  } finally {
    db?.close();
    await fs.rm(tmp, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
  }
}

/**
 * `user_version` of `state.db`, or null when it is missing, empty or cannot
 * be read (`store` reports a database that does not open).
 * @param {string} dataDir
 * @returns {Promise<number | null>}
 */
async function userVersion(dataDir) {
  try {
    return await withStateCopy(dataDir, (db) => {
      const version = Number(
        /** @type {any} */ (db.prepare("PRAGMA user_version").get())
          ?.user_version,
      );
      const tables = Number(
        /** @type {any} */ (
          db
            .prepare(
              "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
            )
            .get()
        )?.n,
      );
      return version === 0 && tables === 0 ? null : version;
    });
  } catch {
    return null;
  }
}

/**
 * `format_version`: the data format, the `migrations` list and
 * `user_version` (`migrations.md` MG-06).
 * @param {CheckContext} c
 * @returns {Promise<Finding[]>}
 */
export async function checkFormatVersion(c) {
  /** @type {Finding[]} */
  const out = [];
  let raw;
  try {
    raw = YAML.parse(
      await fs.readFile(path.join(c.configDir, "plexus.yaml"), "utf8"),
      { version: "1.2" },
    );
  } catch {
    return out; // `config` reports a missing or unreadable plexus.yaml.
  }
  const F = raw?.format_version;
  if (!Number.isInteger(F)) return out;
  if (F !== FORMAT_VERSION) {
    out.push(
      finding(
        "format_version",
        "error",
        `Data is format ${F}; this Plexus uses ${FORMAT_VERSION}`,
        F > FORMAT_VERSION ? "Upgrade Plexus" : "plexus restart",
      ),
    );
  } else {
    const steps = (await loadSteps()).sort((a, b) => a.to - b.to);
    const expected = steps.filter((s) => s.to <= F).map((s) => s.id);
    const listed = Array.isArray(raw.migrations) ? raw.migrations : [];
    if (expected.join(",") !== listed.join(",")) {
      out.push(
        finding(
          "format_version",
          "error",
          `plexus.yaml migrations are [${listed.join(", ")}]; format ${F} expects [${expected.join(", ")}]`,
        ),
      );
    }
  }
  const U = await userVersion(c.dataDir);
  if (U !== null && U !== F) {
    out.push(
      finding(
        "format_version",
        "error",
        `plexus.yaml format_version ${F} differs from state.db user_version ${U}`,
        "Restore the matching database snapshot from .plexus/backups/",
      ),
    );
  }
  return out;
}

/**
 * Symbolic links under `root` (not in `.git`) whose target is outside it.
 * @param {string} root
 * @returns {Promise<string[]>}
 */
async function linksLeaving(root) {
  /** @type {string[]} */
  const out = [];
  const real = await fs.realpath(root).catch(() => root);
  /** @param {string} dir */
  async function walk(dir) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isSymbolicLink()) {
        const target = await fs.realpath(abs).catch(() => null);
        const inside =
          target !== null &&
          (target === real || target.startsWith(`${real}${path.sep}`));
        if (!inside) out.push(abs);
      } else if (e.isDirectory() && !(dir === root && e.name === ".git")) {
        await walk(abs);
      }
    }
  }
  await walk(root);
  return out;
}

/**
 * `store`: the database, the git repositories, `.gitignore` lines and
 * symbolic links.
 * @param {CheckContext} c
 * @returns {Promise<Finding[]>}
 */
export async function checkStore(c) {
  /** @type {Finding[]} */
  const out = [];
  try {
    await withStateCopy(c.dataDir, (db) => {
      const integrity = /** @type {any} */ (
        db.prepare("PRAGMA integrity_check").get()
      )?.integrity_check;
      const mode = /** @type {any} */ (db.prepare("PRAGMA journal_mode").get())
        ?.journal_mode;
      if (integrity !== "ok") throw new Error(`integrity check: ${integrity}`);
      if (mode !== "wal") throw new Error(`journal mode is ${mode}, not wal`);
    });
  } catch (err) {
    out.push(
      finding(
        "store",
        "error",
        `.plexus/state.db: ${errorText(err)}`,
        "plexus restore <latest backup>",
      ),
    );
  }
  /** @type {["data" | "config", string][]} */
  const repos = [
    ["data", c.dataDir],
    ["config", c.configDir],
  ];
  for (const [repo, dir] of repos) {
    if (!(await exists(path.join(dir, ".git")))) {
      if (c.plexus.git_commits !== false) {
        out.push(
          finding(
            "store",
            "error",
            `The ${repo} folder ${dir} is not a git repository`,
            "plexus restart",
          ),
        );
      }
      continue;
    }
    const text = await fs
      .readFile(path.join(dir, ".gitignore"), "utf8")
      .catch(() => "");
    const have = new Set(text.split(/\r?\n/).map((l) => l.trim()));
    const missing = GITIGNORE_LINES[repo].filter((l) => !have.has(l));
    if (missing.length) {
      out.push(
        finding(
          "store",
          "error",
          `The ${repo} folder's .gitignore lacks ${missing.join(", ")}`,
          "plexus restart",
        ),
      );
    }
    const ignored = await c
      .git(["ls-files", "-ci", "--exclude-standard"], dir)
      .catch(() => "");
    const tracked = ignored.split("\n").filter(Boolean);
    if (tracked.length) {
      out.push(
        finding(
          "store",
          "error",
          `The ${repo} folder tracks ignored paths: ${tracked.join(", ")}`,
          "plexus restart",
        ),
      );
    }
  }
  for (const [, dir] of repos) {
    for (const link of await linksLeaving(dir)) {
      const name = rel(dir, link);
      out.push(
        finding(
          "store",
          "warn",
          `${name} is a symbolic link that leaves its folder`,
          `Remove ${name}`,
        ),
      );
    }
  }
  return out;
}

/**
 * The front matter of a document, parsed; throws when it does not parse.
 * @param {string} text
 */
function frontMatter(text) {
  const t = text.replace(/\r\n?/g, "\n");
  if (!t.startsWith("---\n")) throw new Error("no front matter");
  const end = t.indexOf("\n---\n", 3);
  if (end < 0) throw new Error("front matter is not closed");
  return YAML.parse(t.slice(4, end + 1), { version: "1.2" }) ?? {};
}

/**
 * The most specific schema error as `<pointer> <message>`.
 * @param {{ pointer: string, message: string }[]} errors
 */
function firstError(errors) {
  const e = [...errors].sort((a, b) => b.pointer.length - a.pointer.length)[0];
  return `${e.pointer || "/"} ${e.message}`;
}

/**
 * A finding for a document that fails its schema, or null.
 * @param {string} name Path relative to the data folder.
 * @param {() => import("../schemas/index.js").ValidationResult} check
 * @returns {Finding | null}
 */
function documentFinding(name, check) {
  let problem = null;
  try {
    const result = check();
    if (!result.ok) problem = firstError(result.errors);
  } catch (err) {
    problem = `/ ${errorText(err)}`;
  }
  return problem
    ? finding(
        "schema",
        "error",
        `${name}: ${problem}`,
        `Edit ${name}: ${problem}`,
      )
    : null;
}

/**
 * `schema`: job folder names, job cards and run records.
 * @param {CheckContext} c
 * @returns {Promise<Finding[]>}
 */
export async function checkSchema(c) {
  /** @type {Finding[]} */
  const out = [];
  /** @type {string[]} */
  const dirs = [];
  const live = new Set(await subFolders(path.join(c.dataDir, "jobs")));
  for (const id of live) dirs.push(path.join(c.dataDir, "jobs", id));
  const archive = path.join(c.dataDir, "archive");
  for (const year of await subFolders(archive)) {
    for (const id of await subFolders(path.join(archive, year))) {
      const dir = path.join(archive, year, id);
      dirs.push(dir);
      if (live.has(id)) {
        out.push(
          finding(
            "schema",
            "error",
            `Job ${id} is in both jobs/ and archive/`,
            `Rename or merge ${rel(c.dataDir, dir)}`,
          ),
        );
      }
    }
  }
  for (const dir of dirs) {
    const where = rel(c.dataDir, dir);
    if (!isValidJobId(path.basename(dir))) {
      out.push(
        finding(
          "schema",
          "error",
          `${where} is not a valid job id`,
          `Rename or merge ${where}`,
        ),
      );
    }
    const card = path.join(dir, "job.md");
    const text = await fs.readFile(card, "utf8").catch(() => null);
    if (text !== null) {
      const f = documentFinding(rel(c.dataDir, card), () =>
        validate("job", frontMatter(text)),
      );
      if (f) out.push(f);
    }
    for (const runId of await subFolders(path.join(dir, "runs"))) {
      const file = path.join(dir, "runs", runId, "run.json");
      const json = await fs.readFile(file, "utf8").catch(() => null);
      if (json === null) continue;
      const f = documentFinding(rel(c.dataDir, file), () =>
        validate("run", JSON.parse(json)),
      );
      if (f) out.push(f);
    }
  }
  return out;
}

/**
 * The plugins of the installed packages with their config schemas.
 * @param {CheckContext["packages"]} packages
 * @returns {Promise<import("../assembler/plugin-config.js").PluginConfigSource[]>}
 */
export async function pluginSources(packages) {
  /** @param {string} dir @param {unknown} file */
  const schema = async (dir, file) => {
    if (typeof file !== "string") return undefined;
    try {
      return JSON.parse(await fs.readFile(path.join(dir, file), "utf8"));
    } catch {
      return undefined;
    }
  };
  const out = [];
  for (const p of packages) {
    const packageSchema = await schema(p.dir, p.manifest.config_schema);
    for (const plugin of p.manifest.plugins ?? []) {
      if (typeof plugin?.id !== "string") continue;
      out.push({
        pluginId: plugin.id,
        packageId: p.id,
        pluginSchema: await schema(p.dir, plugin.config_schema),
        packageSchema,
      });
    }
  }
  return out;
}

/**
 * The plugins of the installed packages and the enabled first-party packages
 * with their config schemas.
 * @param {Record<string, any> | undefined} plexus
 * @param {CheckContext["packages"]} packages
 */
export async function activePluginSources(plexus, packages) {
  return pluginSources(
    activePackages(await firstPartyPackages(plexus), packages),
  );
}

/**
 * The key in a `<layer>: <key> <message>` config error.
 * @param {string} message
 * @param {string} layer
 */
function keyOf(message, layer) {
  const prefix = `${layer}: `;
  if (!message.startsWith(prefix)) return null;
  const word = message.slice(prefix.length).split(" ")[0];
  return /^[A-Za-z0-9_.-]+$/.test(word) ? word : null;
}

/**
 * The keys of the removed reviewer mode that the config files still hold.
 * @param {CheckContext} c
 * @returns {Promise<Finding[]>}
 */
async function leftoverFindings(c) {
  const plexusFile = path.join(c.configDir, "plexus.yaml");
  const out = reviewerLeftovers(c.plexus).map((l) =>
    finding(
      "config",
      "warn",
      l.message,
      `Edit ${plexusFile}: ${l.path.join(".")}`,
    ),
  );
  for (const layer of [LAYER_SETTINGS, LAYER_LOCAL]) {
    let value;
    try {
      value = YAML.parse(
        await fs.readFile(path.join(c.configDir, layer), "utf8"),
        { version: "1.2" },
      );
    } catch {
      continue; // Missing, or reported as the settings error.
    }
    if (value?.review === undefined) continue;
    out.push(
      finding(
        "config",
        "warn",
        "review: reviewer mode was removed; this key is ignored",
        `Edit ${layer}: review`,
      ),
    );
  }
  return out;
}

/**
 * `config`: plexus.yaml, the effective settings and plugin settings.
 * @param {CheckContext} c
 * @param {unknown} settingsError Why the settings did not load, if they did not.
 * @returns {Promise<Finding[]>}
 */
export async function checkConfig(c, settingsError) {
  /** @type {Finding[]} */
  const out = [];
  try {
    await loadPlexusYaml(c.configDir);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    const file = path.join(c.configDir, "plexus.yaml");
    const key = err.key ?? keyOf(err.message, LAYER_PLEXUS);
    out.push(
      finding(
        "config",
        "error",
        err.message,
        key ? `Edit ${file}: ${key}` : `Edit ${file}`,
      ),
    );
  }
  out.push(...(await leftoverFindings(c)));
  if (settingsError) {
    const e = /** @type {ConfigError} */ (settingsError);
    const layer = e.layer ?? LAYER_SETTINGS;
    const key = e.key ?? keyOf(e.message, layer);
    out.push(
      finding(
        "config",
        "error",
        errorText(settingsError),
        key ? `Edit ${layer}: ${key}` : `Edit ${layer}`,
      ),
    );
    return out;
  }
  const { plugins, findings } = pluginSettings({
    settings: c.settings,
    sources: c.sources,
    plugins: await activePluginSources(c.plexus, c.packages),
  });
  for (const p of plugins.values()) {
    if (p.ok || !p.error) continue;
    out.push(
      finding(
        "config",
        "error",
        p.error.message,
        `Edit ${p.error.layer}: ${p.error.key}`,
      ),
    );
  }
  for (const f of findings) {
    out.push(
      finding("config", f.severity, f.message, `Edit ${f.layer}: ${f.key}`),
    );
  }
  if (c.plexus.git_commits === false) {
    out.push(finding("config", "info", "git_commits is false"));
  }
  return out;
}

/**
 * `secrets`: the agent file token, the user credential and declared
 * secrets. Secret values are never read.
 * @param {CheckContext} c
 * @returns {Promise<Finding[]>}
 */
export async function checkSecrets(c) {
  /** @type {Finding[]} */
  const out = [];
  const token = path.join(c.dataDir, ".plexus", "agent.token");
  const st = await fs.stat(token).catch(() => null);
  if (!st) {
    out.push(
      finding(
        "secrets",
        "error",
        "The agent file token .plexus/agent.token is missing",
        "plexus restart",
      ),
    );
  } else if (c.platform !== "win32" && (st.mode & 0o077) !== 0) {
    out.push(
      finding(
        "secrets",
        "error",
        "The agent file token .plexus/agent.token is not owner-only (0600)",
        "plexus restart",
      ),
    );
  }
  const store = c.secrets;
  if (!store) return out;
  /** @param {string} account */
  const present = async (account) => {
    try {
      return (await store.status(account)).present;
    } catch {
      return false;
    }
  };
  if (!(await present(USER_TOKEN))) {
    out.push(
      finding(
        "secrets",
        "error",
        "The user credential is missing from the secret store",
        "plexus init",
      ),
    );
  }
  /** @type {Map<string, Set<string>>} */
  const declared = new Map();
  for (const p of c.packages) {
    const names = [
      ...(p.manifest.secrets ?? []),
      ...(p.manifest.plugins ?? []).flatMap(
        (/** @type {any} */ pl) => pl?.secrets ?? [],
      ),
    ].map(secretName);
    for (const name of names) {
      if (typeof name !== "string") continue;
      if (!declared.has(name)) declared.set(name, new Set());
      declared.get(name)?.add(p.id);
    }
  }
  for (const name of [...declared.keys()].sort()) {
    if (await present(secretAccount(name))) continue;
    const by = [...(declared.get(name) ?? [])].sort().join(", ");
    out.push(
      finding(
        "secrets",
        "error",
        `Secret ${name}, declared by ${by}, has no value`,
        `plexus secret set ${name}`,
      ),
    );
  }
  return out;
}

/**
 * `size`: the data folder against `storage.warn_size_gb`.
 * @param {CheckContext} c
 * @returns {Promise<Finding[]>}
 */
export async function checkSize(c) {
  const bytes = await measureSize(c.dataDir);
  const total = Object.values(bytes).reduce((a, b) => a + b, 0);
  const f = sizeFinding({ at: "", bytes, total }, c.settings);
  return f ? [/** @type {Finding} */ (f)] : [];
}

/**
 * `git_uncommitted`: tracked changes while the server is stopped.
 * @param {CheckContext} c
 * @returns {Promise<Finding[]>}
 */
export async function checkGitUncommitted(c) {
  /** @type {Finding[]} */
  const out = [];
  for (const [repo, dir] of [
    ["data", c.dataDir],
    ["config", c.configDir],
  ]) {
    if (!(await exists(path.join(dir, ".git")))) continue;
    const status = await c
      .git(["status", "--porcelain", "--untracked-files=no"], dir)
      .catch(() => "");
    const files = status
      .split("\n")
      .filter(Boolean)
      .map((l) => l.slice(3));
    if (files.length) {
      out.push(
        finding(
          "git_uncommitted",
          "info",
          `The ${repo} folder has uncommitted tracked changes: ${files.join(", ")}`,
          "plexus start",
        ),
      );
    }
  }
  return out;
}

/**
 * plexus.yaml read leniently (`config` reports its problems) and the
 * installed packages it names.
 * @param {string} dataDir
 * @param {string} configDir
 */
export async function readInstall(dataDir, configDir) {
  /** @type {Record<string, any>} */
  let plexus = {};
  try {
    const raw = YAML.parse(
      await fs.readFile(path.join(configDir, "plexus.yaml"), "utf8"),
      { version: "1.2" },
    );
    if (raw && typeof raw === "object") plexus = raw;
  } catch {
    // Missing or unparseable.
  }
  return {
    plexus,
    packages: await installedPackages(dataDir, plexus, () => {}),
  };
}

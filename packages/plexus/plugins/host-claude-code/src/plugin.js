// host-claude-code: Claude Code background sessions (plugin/host.md 7).
// HC-1a builds spawn into a folder or worktree, list and whoami by pid;
// send, release and new_worktree placements are HC-1b.

import fsp from "node:fs/promises";
import path from "node:path";

export const HOST = "claude-code";
const RUNTIME = "claude-code";
const DEFAULT_BIN = "claude";
const MAX_NAME = 120;
const MAX_REASON = 2000;
// README 3.2: variables a spawned session must not inherit.
const IDENTITY_PREFIXES = Object.freeze([
  "ORCA_",
  "CLAUDE",
  "TMUX",
  "TERM_SESSION_ID",
  "VSCODE_",
]);
const EXITED_STATES = Object.freeze(["stopped", "done", "failed"]);
const RECORD_FILE = /^([1-9][0-9]*)\.json$/;
// `claude --bg` prints `backgrounded · <id> · <name>` on its first line.
const BACKGROUNDED = /^\s*backgrounded\s+\u00b7\s+(\S+)\s+\u00b7\s+(.+?)\s*$/;

/**
 * @typedef {"running" | "idle" | "exited"} Liveness
 * @typedef {{host: string, id: string, name: string, worktree?: string, data?: Record<string, unknown>}} SessionRef
 * @typedef {{exit: number, stdout: string, stderr: string}} ExecResult
 * @typedef {{cwd?: string, env?: Record<string, string | undefined>, stdin?: string}} ExecOptions
 * @typedef {{exec: (argv: string[], options?: ExecOptions) => Promise<ExecResult>}} Ctx
 * @typedef {{pid: number, record: Record<string, any>}} SessionRecord
 */

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObject = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** @param {unknown} v @returns {v is string} */
const isText = (v) => typeof v === "string" && v.length > 0;

/** @param {unknown} v @returns {v is Record<string, string>} */
const isStringMap = (v) =>
  isObject(v) && Object.values(v).every((x) => typeof x === "string");

/** @param {string} reason @param {string} [field] */
const invalid = (reason, field) => ({
  ok: /** @type {const} */ (false),
  code: "invalid",
  reason,
  ...(field ? { field } : {}),
});

/** @param {string} code @param {string} reason */
const failure = (code, reason) => ({
  ok: /** @type {const} */ (false),
  code,
  reason: reason.slice(0, MAX_REASON) || code,
});

/** @param {string} name @param {NodeJS.Platform} platform */
const envKey = (name, platform) =>
  platform === "win32" ? name.toUpperCase() : name;

/**
 * Whether `name` starts with a session-identity prefix. Windows environment
 * names are case-insensitive.
 * @param {string} name @param {NodeJS.Platform} [platform]
 */
export function isIdentityName(name, platform = process.platform) {
  const n = envKey(name, platform);
  return IDENTITY_PREFIXES.some((p) => n.startsWith(p));
}

/**
 * The session id and name from `claude --bg` output, or null.
 * @param {string} stdout
 * @returns {{id: string, name: string} | null}
 */
export function parseBackgrounded(stdout) {
  for (const line of String(stdout).split(/\r?\n/)) {
    const m = BACKGROUNDED.exec(line);
    if (m) return { id: m[1], name: m[2] };
  }
  return null;
}

/**
 * The folder holding Claude Code's session records: config `sessions_dir`
 * (a relative one is taken from the package folder), else
 * `$CLAUDE_CONFIG_DIR/sessions`, else `~/.claude/sessions` (host.md 7,
 * SCR-017).
 * @param {{sessionsDir?: unknown, env: Record<string, string | undefined>, homedir: string, packageDir: string, platform?: NodeJS.Platform}} where
 */
export function resolveSessionsDir({
  sessionsDir,
  env,
  homedir,
  packageDir,
  platform = process.platform,
}) {
  const p = platform === "win32" ? path.win32 : path.posix;
  if (isText(sessionsDir)) return p.resolve(packageDir, sessionsDir);
  const configDir = env.CLAUDE_CONFIG_DIR;
  if (isText(configDir)) return p.join(configDir, "sessions");
  return p.join(homedir, ".claude", "sessions");
}

/**
 * Liveness of one `claude agents --all --json` entry (host.md 7, SCR-017).
 * `state: "blocked"` (waiting for the user) keeps the liveness of `status`.
 * @param {Record<string, any>} entry
 * @returns {Liveness}
 */
export function agentLiveness(entry) {
  if (EXITED_STATES.includes(entry.state)) return "exited";
  if (entry.status === "busy") return "running";
  if (entry.status === "idle") return "idle";
  // No pid: a finished session. A live process of unknown status is running.
  return Number.isSafeInteger(entry.pid) ? "running" : "exited";
}

/** @param {unknown} name @param {string} id */
const refName = (name, id) => (isText(name) ? name : id).slice(0, MAX_NAME);

/**
 * The ref id of a session record: the background job id, else the session id.
 * @param {Record<string, any>} record
 * @returns {string | null}
 */
function recordId(record) {
  if (isText(record.jobId)) return record.jobId;
  return isText(record.sessionId) ? record.sessionId : null;
}

/**
 * The ref id of an agents entry with no record.
 * @param {Record<string, any>} entry
 * @returns {string | null}
 */
function entryId(entry) {
  if (entry.kind !== "background" && isText(entry.sessionId))
    return entry.sessionId;
  if (isText(entry.id)) return entry.id;
  return isText(entry.sessionId) ? entry.sessionId : null;
}

/** @param {string} file @returns {Promise<Record<string, any> | null>} */
async function readRecord(file) {
  try {
    const parsed = JSON.parse(await fsp.readFile(file, "utf8"));
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Reads the session records `<pid>.json` in `dir`; unreadable ones are left
 * out. A missing folder has none.
 * @param {string} dir
 * @returns {Promise<SessionRecord[]>}
 */
export async function readSessionRecords(dir) {
  /** @type {string[]} */
  let names;
  try {
    names = await fsp.readdir(dir);
  } catch {
    return [];
  }
  /** @type {SessionRecord[]} */
  const out = [];
  for (const name of names.sort()) {
    const m = RECORD_FILE.exec(name);
    if (!m) continue;
    const record = await readRecord(path.join(dir, name));
    if (record) out.push({ pid: Number(m[1]), record });
  }
  return out;
}

/**
 * The sessions `list` reports: each agents entry, then each record no entry
 * covers. `claude agents` reports every live session, so a record it does
 * not report is one whose process is gone: `exited`.
 * @param {Record<string, any>[]} agents
 * @param {SessionRecord[]} records
 * @returns {{ref: SessionRef, liveness: Liveness}[]}
 */
export function mergeSessions(agents, records) {
  /** @type {{ref: SessionRef, liveness: Liveness}[]} */
  const sessions = [];
  const seen = new Set();
  const covered = new Set();
  /** @param {string | null} id @param {unknown} name @param {Liveness} liveness */
  const add = (id, name, liveness) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    sessions.push({
      ref: { host: HOST, id, name: refName(name, id) },
      liveness,
    });
  };
  for (const entry of agents) {
    const rec = records.find(
      (r) =>
        (Number.isSafeInteger(entry.pid) && r.pid === entry.pid) ||
        (isText(entry.id) &&
          (r.record.jobId === entry.id || r.record.sessionId === entry.id)),
    );
    if (rec) covered.add(rec);
    add(
      rec ? recordId(rec.record) : entryId(entry),
      entry.name ?? rec?.record.name,
      agentLiveness(entry),
    );
  }
  for (const rec of records) {
    if (!covered.has(rec)) add(recordId(rec.record), rec.record.name, "exited");
  }
  return sessions;
}

/**
 * The launched session's environment: `runtime.env` without session-identity
 * variables, then `env` exactly; every other identity variable of the
 * plugin's own environment is unset (host.md 2.1, README 3.2).
 * @param {Record<string, string>} runtimeEnv
 * @param {Record<string, string>} env
 * @param {Record<string, string | undefined>} own the plugin's environment
 * @param {NodeJS.Platform} [platform]
 * @returns {{set: Record<string, string>, unset: string[]}}
 */
export function sessionEnv(runtimeEnv, env, own, platform = process.platform) {
  /** @type {Record<string, string>} */
  const set = {};
  for (const [k, v] of Object.entries(runtimeEnv)) {
    if (!isIdentityName(k, platform)) set[k] = v;
  }
  Object.assign(set, env);
  const given = new Set(Object.keys(env).map((k) => envKey(k, platform)));
  const unset = Object.keys(own).filter(
    (k) => isIdentityName(k, platform) && !given.has(envKey(k, platform)),
  );
  return { set, unset };
}

/**
 * Checks spawn params beyond the schema the server applies (host.md 2.1).
 * @param {any} p
 */
function checkSpawn(p) {
  if (!isObject(p)) return invalid("params must be an object");
  if (!isText(p.name) || p.name.length > MAX_NAME)
    return invalid("name must be 1 to 120 characters", "/name");
  if (!isText(p.prompt)) return invalid("prompt must be a string", "/prompt");
  if (!isObject(p.placement))
    return invalid("placement must be an object", "/placement");
  if (!isObject(p.runtime))
    return invalid("runtime must be an object", "/runtime");
  if (p.runtime.name !== RUNTIME)
    return invalid(`runtime must be ${RUNTIME}`, "/runtime/name");
  const argv = p.runtime.argv;
  if (!Array.isArray(argv) || !argv.every(isText) || argv.length === 0)
    return invalid(
      "runtime.argv must be a non-empty list of strings",
      "/runtime/argv",
    );
  if (p.runtime.env !== undefined && !isStringMap(p.runtime.env))
    return invalid("runtime.env must map names to strings", "/runtime/env");
  if (!isStringMap(p.env))
    return invalid("env must map names to strings", "/env");
  if (Array.isArray(p.folder_files) && p.folder_files.length > 0)
    return invalid(
      "folder_files are for runtime_launch: agent; this host runs runtime.argv",
      "/folder_files",
    );
  return null;
}

/** @param {string} text */
const firstLine = (text) =>
  String(text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean) ?? "";

/** @param {unknown} err */
const message = (err) => (err instanceof Error ? err.message : String(err));

/**
 * @param {{env: Record<string, string | undefined>, homedir: string, packageDir: string, platform?: NodeJS.Platform}} deps
 *   `env` is the plugin's own environment; `homedir` the user's home folder.
 */
export function createPlugin({ env, homedir, packageDir, platform }) {
  const os = platform ?? process.platform;
  let bin = DEFAULT_BIN;
  let sessionsDir = resolveSessionsDir({
    env,
    homedir,
    packageDir,
    platform: os,
  });

  return {
    describe: {
      id: "host-claude-code",
      interface: "host",
      protocol: 1,
      version: "0.1.0",
      capabilities: {
        spawn: "cli",
        wake: "live",
        completion_push: false,
        runtime_launch: "argv",
        runtimes: [RUNTIME],
      },
      max_concurrency: 4,
    },

    /** @param {any} params */
    async init(params) {
      const config = isObject(params?.config) ? params.config : {};
      bin = isText(config.claude_bin) ? config.claude_bin : DEFAULT_BIN;
      sessionsDir = resolveSessionsDir({
        sessionsDir: config.sessions_dir,
        env,
        homedir,
        packageDir,
        platform: os,
      });
      return { ok: true };
    },

    /**
     * Runs `runtime.argv` in the placement folder; the printed id is the
     * ref id (host.md 7). The prompt goes on stdin when the runtime left it
     * out of argv (runtime.md 3).
     * @param {any} params @param {Ctx} ctx
     */
    async spawn(params, ctx) {
      const bad = checkSpawn(params);
      if (bad) return bad;
      const { placement, runtime } = params;
      if (placement.kind === "new_worktree")
        return failure(
          "unsupported",
          "new_worktree placements are not built yet",
        );
      if (!["folder", "worktree"].includes(placement.kind))
        return invalid("unknown placement kind", "/placement/kind");
      const paths = os === "win32" ? path.win32 : path.posix;
      if (!isText(placement.path) || !paths.isAbsolute(placement.path))
        return invalid("placement.path must be absolute", "/placement/path");
      const { set, unset } = sessionEnv(runtime.env ?? {}, params.env, env, os);
      /** @type {Record<string, string | undefined>} */
      const childEnv = { ...set };
      // An undefined value leaves the variable out of the child's environment.
      for (const k of unset) childEnv[k] = undefined;
      /** @type {ExecOptions} */
      const options = { cwd: placement.path, env: childEnv };
      if (!runtime.argv.includes(params.prompt)) options.stdin = params.prompt;
      /** @type {ExecResult} */
      let out;
      try {
        out = await ctx.exec([...runtime.argv], options);
      } catch (err) {
        return failure(
          "unavailable",
          `could not start ${runtime.argv[0]}: ${message(err)}`,
        );
      }
      if (out.exit !== 0)
        return failure(
          "unavailable",
          `${runtime.argv[0]} exited ${out.exit}: ${firstLine(out.stderr) || firstLine(out.stdout)}`,
        );
      const started = parseBackgrounded(out.stdout);
      if (!started)
        return failure(
          "unavailable",
          `${runtime.argv[0]} printed no background session id`,
        );
      return {
        ok: true,
        ref: { host: HOST, id: started.id, name: params.name },
      };
    },

    /**
     * `claude agents --all --json` plus the session records (host.md 7).
     * @param {any} _params @param {Ctx} ctx
     */
    async list(_params, ctx) {
      /** @type {ExecResult} */
      let out;
      try {
        out = await ctx.exec([bin, "agents", "--all", "--json"]);
      } catch (err) {
        return failure("unavailable", `could not run ${bin}: ${message(err)}`);
      }
      if (out.exit !== 0)
        return failure(
          "unavailable",
          `${bin} agents exited ${out.exit}: ${firstLine(out.stderr)}`,
        );
      /** @type {unknown} */
      let agents;
      try {
        agents = JSON.parse(out.stdout);
      } catch {
        agents = null;
      }
      if (!Array.isArray(agents))
        return failure("unavailable", `${bin} agents printed no JSON list`);
      const records = await readSessionRecords(sessionsDir);
      return {
        ok: true,
        sessions: mergeSessions(agents.filter(isObject), records),
      };
    },

    /**
     * The first of `pids` with a session record, its `sessionId` as the ref
     * id (host.md 7). `takeover_of` needs nothing: Claude Code has no
     * host-side routing.
     * @param {any} params
     */
    async whoami(params) {
      if (!isObject(params)) return invalid("params must be an object");
      if (!isStringMap(params.env))
        return invalid("env must map names to strings", "/env");
      const pids = params.pids ?? [];
      if (!Array.isArray(pids) || !pids.every((p) => Number.isSafeInteger(p)))
        return invalid("pids must be a list of integers", "/pids");
      for (const pid of pids) {
        if (pid < 1) continue;
        const record = await readRecord(path.join(sessionsDir, `${pid}.json`));
        if (!record || !isText(record.sessionId)) continue;
        const id = record.sessionId;
        return {
          ok: true,
          ref: { host: HOST, id, name: refName(record.name, id) },
          pid,
        };
      }
      return failure(
        "not_found",
        "no caller process is in a Claude Code session",
      );
    },
  };
}

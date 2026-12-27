// host-claude-code: Claude Code background sessions (plugin/host.md 7).
// spawn (into a folder, a worktree or a new worktree), send through the
// session socket, release with `claude stop`, list, and whoami by pid.

import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { writeSocket as defaultWriteSocket } from "./socket.js";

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
// plugin/README.md 3: the plugin process's own variables, not the session's.
const PLUGIN_PREFIX = "PLEXUS_PLUGIN_";
const PLUGIN_PROTOCOL = "PLEXUS_PROTOCOL";
const MAX_WAKE = 500;
const GIT = "git";
const RECORD_FILE = /^([1-9][0-9]*)\.json$/;
// A Windows named pipe path, `\\.\pipe\<name>` in either slash direction.
const PIPE_PATH = /^[\\/]{2}[.?][\\/]pipe[\\/](.+)$/i;
// `claude --bg` prints `backgrounded · <id> · <name>` on its first line.
const BACKGROUNDED = /^\s*backgrounded\s+\u00b7\s+(\S+)\s+\u00b7\s+(.+?)\s*$/;

/**
 * @typedef {"running" | "idle" | "exited"} Liveness
 * @typedef {{host: string, id: string, name: string, worktree?: string, data?: Record<string, unknown>}} SessionRef
 * @typedef {{exit: number, stdout: string, stderr: string}} ExecResult
 * @typedef {{cwd?: string, env?: Record<string, string | undefined>, stdin?: string}} ExecOptions
 * @typedef {{exec: (argv: string[], options?: ExecOptions) => Promise<ExecResult>}} Ctx
 * @typedef {{pid: number, record: Record<string, any>}} SessionRecord
 * @typedef {{ref: SessionRef, liveness: Liveness, ids: Set<string>, jobId: string | null}} SeenSession
 * @typedef {(socketPath: string, payload: string) => Promise<void>} SocketWriter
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
 * Whether `name` is one the server sets for the plugin process itself
 * (`PLEXUS_PLUGIN_*`, `PLEXUS_PROTOCOL`), which a session must not inherit.
 * @param {string} name @param {NodeJS.Platform} [platform]
 */
export function isPluginProcessName(name, platform = process.platform) {
  const n = envKey(name, platform);
  return n.startsWith(PLUGIN_PREFIX) || n === PLUGIN_PROTOCOL;
}

/** @param {string} name @param {NodeJS.Platform} platform */
const keptFromSession = (name, platform) =>
  isIdentityName(name, platform) || isPluginProcessName(name, platform);

/**
 * The socket path as Claude Code spells it when naming the key file: a named
 * pipe lower-cased with backslashes on Windows, else a resolved POSIX path.
 * @param {string} socketPath @param {NodeJS.Platform} platform
 */
function canonicalSocketPath(socketPath, platform) {
  if (platform === "win32") {
    const m = PIPE_PATH.exec(socketPath);
    if (m) return `\\\\.\\pipe\\${m[1].replace(/\//g, "\\").toLowerCase()}`;
  }
  return path.posix.resolve(socketPath.replace(/\\/g, "/"));
}

/**
 * The name of a session's peer key file, `<pid>.<sha256 of the canonical
 * socket path>.key` (spike SP-3 4.2, 7.4).
 * @param {number} pid @param {string} socketPath
 * @param {NodeJS.Platform} [platform]
 */
export function peerKeyFileName(pid, socketPath, platform = process.platform) {
  const digest = crypto
    .createHash("sha256")
    .update(canonicalSocketPath(socketPath, platform))
    .digest("hex");
  return `${pid}.${digest}.key`;
}

/**
 * What `send` writes to a session socket: the auth line, then one user
 * message carrying `text`, each a JSON line.
 * @param {string} token @param {string} text
 */
export function sendFrames(token, text) {
  return `${JSON.stringify({ type: "auth", token })}\n${JSON.stringify({
    type: "user",
    message: { role: "user", content: text },
  })}\n`;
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
 * Liveness of one `claude agents --all --json` entry (host.md 7, SCR-017).
 * Only `state: "stopped"` or an entry with no pid is `exited`, except that
 * `working` with no pid is a session that is starting (about 2 s after
 * `claude --bg`) and is `running`. `done` and
 * `failed` describe the last turn of a session that is still alive, and
 * `blocked` (waiting for the user) is too, so all take the liveness of
 * `status`. Interactive entries have `status` and no `state`.
 * @param {Record<string, any>} entry
 * @returns {Liveness}
 */
export function agentLiveness(entry) {
  if (entry.state === "working" && entry.pid === undefined) return "running";
  if (entry.state === "stopped" || !Number.isSafeInteger(entry.pid))
    return "exited";
  return entry.status === "idle" ? "idle" : "running";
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
  return collectSessions(agents, records).map(({ ref, liveness }) => ({
    ref,
    liveness,
  }));
}

/**
 * The sessions of `mergeSessions`, each with every id it answers to and the
 * background job id `claude stop` takes (null for a session Claude Code did
 * not start with `--bg`).
 * @param {Record<string, any>[]} agents
 * @param {SessionRecord[]} records
 * @returns {SeenSession[]}
 */
function collectSessions(agents, records) {
  /** @type {SeenSession[]} */
  const sessions = [];
  const seen = new Set();
  const covered = new Set();
  /**
   * @param {string | null} id @param {unknown} name @param {Liveness} liveness
   * @param {unknown[]} ids @param {unknown} jobId
   */
  const add = (id, name, liveness, ids, jobId) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    sessions.push({
      ref: { host: HOST, id, name: refName(name, id) },
      liveness,
      ids: new Set([id, ...ids.filter(isText)]),
      jobId: isText(jobId) ? jobId : null,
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
      [entry.id, entry.sessionId, rec?.record.jobId, rec?.record.sessionId],
      rec ? rec.record.jobId : entry.kind === "background" ? entry.id : null,
    );
  }
  for (const rec of records) {
    if (!covered.has(rec))
      add(
        recordId(rec.record),
        rec.record.name,
        "exited",
        [rec.record.jobId, rec.record.sessionId],
        rec.record.jobId,
      );
  }
  return sessions;
}

/**
 * The launched session's environment: `runtime.env` without session-identity
 * or plugin-process variables, then `env` exactly; every other such variable
 * of the plugin's own environment is unset (host.md 2.1, README 3.2,
 * review:HC-1a#1).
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
    if (!keptFromSession(k, platform)) set[k] = v;
  }
  Object.assign(set, env);
  const given = new Set(Object.keys(env).map((k) => envKey(k, platform)));
  const unset = Object.keys(own).filter(
    (k) => keptFromSession(k, platform) && !given.has(envKey(k, platform)),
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
  if (p.runtime.stdin !== undefined && typeof p.runtime.stdin !== "string")
    return invalid("runtime.stdin must be a string", "/runtime/stdin");
  if (!isStringMap(p.env))
    return invalid("env must map names to strings", "/env");
  if (Array.isArray(p.folder_files) && p.folder_files.length > 0)
    return invalid(
      "folder_files are for runtime_launch: agent; this host runs runtime.argv",
      "/folder_files",
    );
  if (p.takeover_of !== undefined && !isRef(p.takeover_of))
    return invalid("takeover_of must be a session ref", "/takeover_of");
  return null;
}

/** @param {unknown} v @returns {v is SessionRef} */
const isRef = (v) => isObject(v) && isText(v.id);

/**
 * Checks a new_worktree placement and the name that becomes its folder.
 * @param {any} placement @param {string} name @param {path.PlatformPath} paths
 */
function checkNewWorktree(placement, name, paths) {
  if (!isText(placement.repo) || !paths.isAbsolute(placement.repo))
    return invalid("placement.repo must be absolute", "/placement/repo");
  if (!isText(placement.root) || !paths.isAbsolute(placement.root))
    return invalid("placement.root must be absolute", "/placement/root");
  if (!isText(placement.branch))
    return invalid(
      "placement.branch must be a branch name",
      "/placement/branch",
    );
  // A base starting with "-" would be read by git as an option.
  if (
    placement.base !== undefined &&
    (!isText(placement.base) || placement.base.startsWith("-"))
  )
    return invalid(
      "placement.base must be a commit or branch",
      "/placement/base",
    );
  if (/[\\/]/.test(name) || name === "." || name === "..")
    return invalid(
      "name must be usable as a folder name under placement.root",
      "/name",
    );
  return null;
}

/**
 * Checks release params beyond the schema the server applies (host.md 2.3).
 * @param {any} p @param {path.PlatformPath} paths
 */
function checkRelease(p, paths) {
  if (!isObject(p)) return invalid("params must be an object");
  if (!isRef(p.ref)) return invalid("ref must be a session ref", "/ref");
  if (!["keep", "stop"].includes(p.children))
    return invalid("children must be keep or stop", "/children");
  if (!["keep", "remove"].includes(p.worktree))
    return invalid("worktree must be keep or remove", "/worktree");
  if (p.worktree === "remove" && p.ref.worktree !== undefined) {
    if (!isText(p.ref.worktree) || !paths.isAbsolute(p.ref.worktree))
      return invalid("ref.worktree must be absolute", "/ref/worktree");
    const repo = isObject(p.ref.data) ? p.ref.data.repo : undefined;
    if (!isText(repo) || !paths.isAbsolute(repo))
      return invalid(
        "ref.data.repo must name the repository of ref.worktree",
        "/ref/data/repo",
      );
  }
  return null;
}

/**
 * Checks send params beyond the schema the server applies (host.md 2.2).
 * @param {any} p
 */
function checkSend(p) {
  if (!isObject(p)) return invalid("params must be an object");
  if (!isRef(p.ref)) return invalid("ref must be a session ref", "/ref");
  if (!isText(p.text) || p.text.length > MAX_WAKE || /[\r\n]/.test(p.text))
    return invalid("text must be one line of 1 to 500 characters", "/text");
  return null;
}

/** @param {unknown} err */
const errCode = (err) =>
  isObject(err) && typeof err.code === "string" ? err.code : "";

/** @param {string} text */
const firstLine = (text) =>
  String(text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean) ?? "";

/** @param {unknown} err */
const message = (err) => (err instanceof Error ? err.message : String(err));

const RETRY_DELAY_MS = 500;
const RETRY_BUDGET_MS = 10000;
const IN_USE =
  /Permission denied|Device or resource busy|in use|EBUSY|EPERM|EACCES/i;

/**
 * Runs `argv` through `ctx.exec`, turning a failure to start or a non-zero
 * exit into an `unavailable` result.
 * @param {Ctx} ctx @param {string[]} argv @param {ExecOptions} [options]
 * @returns {Promise<{ok: true, out: ExecResult} | ReturnType<typeof failure>>}
 */
async function run(ctx, argv, options) {
  /** @type {ExecResult} */
  let out;
  try {
    out = await ctx.exec(argv, options);
  } catch (err) {
    return failure("unavailable", `could not run ${argv[0]}: ${message(err)}`);
  }
  if (out.exit !== 0)
    return failure(
      "unavailable",
      `${argv[0]} ${argv[argv[0] === GIT ? 3 : 1]} exited ${out.exit}: ${firstLine(out.stderr) || firstLine(out.stdout)}`,
    );
  return { ok: true, out };
}

/**
 * @param {{env: Record<string, string | undefined>, homedir: string, platform?: NodeJS.Platform, writeSocket?: SocketWriter, sleep?: (ms: number) => Promise<void>, rm?: (folder: string) => Promise<void>}} deps
 *   `env` is the plugin's own environment; `homedir` the user's home folder,
 *   whose `.claude/sessions` holds Claude Code's session records (host.md 7);
 *   `writeSocket` writes one payload to a session socket; `sleep` and `rm`
 *   pace and perform the folder-removal retry of `release`.
 */
export function createPlugin({
  env,
  homedir,
  platform,
  writeSocket = defaultWriteSocket,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  rm = (folder) => fsp.rm(folder, { recursive: true, force: true }),
}) {
  const os = platform ?? process.platform;
  const paths = os === "win32" ? path.win32 : path.posix;
  const sessionsDir = paths.join(homedir, ".claude", "sessions");
  let bin = DEFAULT_BIN;

  /**
   * `git worktree remove`, retried every 500 ms for up to 10 s while the
   * folder is in use (a stopped Claude process holds it for a moment on
   * Windows). Once git has deregistered the worktree after a failed attempt,
   * only the leftover folder remains: remove it, with the same retry.
   * @param {Ctx} ctx @param {string} repo @param {string} worktree
   */
  async function removeWorktree(ctx, repo, worktree) {
    const attempts = RETRY_BUDGET_MS / RETRY_DELAY_MS;
    for (let n = 0; ; n++) {
      const r = await run(ctx, [
        GIT,
        "-C",
        repo,
        "worktree",
        "remove",
        worktree,
      ]);
      if ("out" in r) return { ok: true };
      if (n > 0 && /is not a working tree/i.test(r.reason)) {
        for (let m = n; ; m++) {
          try {
            await rm(worktree);
            return { ok: true };
          } catch (err) {
            if (
              m >= attempts ||
              (!IN_USE.test(message(err)) && !IN_USE.test(errCode(err)))
            )
              return failure(
                "unavailable",
                `could not remove ${worktree}: ${message(err)}`,
              );
            await sleep(RETRY_DELAY_MS);
          }
        }
      }
      if (n >= attempts || !IN_USE.test(r.reason)) return r;
      await sleep(RETRY_DELAY_MS);
    }
  }

  /**
   * Every session Claude Code reports, with its records (host.md 7).
   * @param {Ctx} ctx
   * @returns {Promise<{ok: true, sessions: SeenSession[]} | ReturnType<typeof failure>>}
   */
  async function survey(ctx) {
    const r = await run(ctx, [bin, "agents", "--all", "--json"]);
    if (!("out" in r)) return r;
    /** @type {unknown} */
    let agents;
    try {
      agents = JSON.parse(r.out.stdout);
    } catch {
      agents = null;
    }
    if (!Array.isArray(agents))
      return failure("unavailable", `${bin} agents printed no JSON list`);
    const records = await readSessionRecords(sessionsDir);
    return {
      ok: true,
      sessions: collectSessions(agents.filter(isObject), records),
    };
  }

  /**
   * The peer token for the session `pid` whose socket is `socketPath`: the
   * key file named from the socket path, else the only `<pid>.*.key`.
   * @param {number} pid @param {string} socketPath
   * @returns {Promise<{token: string} | {code: "not_found" | "unavailable", reason: string}>}
   */
  async function peerToken(pid, socketPath) {
    /** @type {string[]} */
    let names;
    try {
      names = await fsp.readdir(sessionsDir);
    } catch {
      names = [];
    }
    const keys = names.filter(
      (n) =>
        n.startsWith(`${pid}.`) &&
        n.endsWith(".key") &&
        n.split(".").length === 3,
    );
    const derived = peerKeyFileName(pid, socketPath, os);
    const file = keys.includes(derived)
      ? derived
      : keys.length === 1
        ? keys[0]
        : null;
    if (!file)
      return keys.length
        ? {
            code: "unavailable",
            reason: `several key files for pid ${pid}, none for its socket`,
          }
        : { code: "not_found", reason: `no key file for session pid ${pid}` };
    const key = await readRecord(path.join(sessionsDir, file));
    if (!key)
      return { code: "unavailable", reason: `key file ${file} is unreadable` };
    if (!isText(key.peerToken))
      return {
        code: "unavailable",
        reason: `key file ${file} holds no peerToken`,
      };
    return { token: key.peerToken };
  }

  return {
    describe: {
      id: "host-claude-code",
      name: "Claude Code",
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
      return { ok: true };
    },

    /**
     * Runs `runtime.argv` in the placement folder; the printed id is the
     * ref id (host.md 7). For `new_worktree` it first adds a worktree of
     * `repo` on the new branch at `<root>/<name>`. `runtime.stdin`, when
     * given, goes on stdin (host.md 2.1); without it, so does a prompt the
     * runtime left out of argv (runtime.md 3). `takeover_of`
     * needs nothing: Claude Code has no host-side routing (host.md 4, 7).
     * @param {any} params @param {Ctx} ctx
     */
    async spawn(params, ctx) {
      const bad = checkSpawn(params);
      if (bad) return bad;
      const { placement, runtime } = params;
      /** @type {string} */
      let cwd;
      /** @type {{worktree?: string, data?: Record<string, unknown>}} */
      let extra = {};
      // Named in a failure after the worktree was added; it is left in place.
      let leftBehind = "";
      if (placement.kind === "new_worktree") {
        const badPlace = checkNewWorktree(placement, params.name, paths);
        if (badPlace) return badPlace;
        const { repo, branch, base, root } = placement;
        const probe = [
          GIT,
          "-C",
          repo,
          "rev-parse",
          "--verify",
          "--quiet",
          `refs/heads/${branch}`,
        ];
        /** @type {ExecResult} */
        let found;
        try {
          found = await ctx.exec(probe);
        } catch (err) {
          return failure(
            "unavailable",
            `could not run ${GIT}: ${message(err)}`,
          );
        }
        // rev-parse --verify --quiet exits 0 for a branch, 1 for none.
        if (found.exit === 0)
          return invalid(
            `branch ${branch} already exists`,
            "/placement/branch",
          );
        if (found.exit !== 1)
          return failure(
            "unavailable",
            `${GIT} rev-parse exited ${found.exit}: ${firstLine(found.stderr)}`,
          );
        cwd = paths.join(root, params.name);
        const add = await run(ctx, [
          GIT,
          "-C",
          repo,
          "worktree",
          "add",
          "-b",
          branch,
          cwd,
          ...(isText(base) ? [base] : []),
        ]);
        if (!("out" in add)) return add;
        extra = { worktree: cwd, data: { repo } };
        leftBehind = ` (worktree ${cwd} and branch ${branch} were left in place)`;
      } else if (["folder", "worktree"].includes(placement.kind)) {
        if (!isText(placement.path) || !paths.isAbsolute(placement.path))
          return invalid("placement.path must be absolute", "/placement/path");
        cwd = placement.path;
      } else {
        return invalid("unknown placement kind", "/placement/kind");
      }
      const { set, unset } = sessionEnv(runtime.env ?? {}, params.env, env, os);
      /** @type {Record<string, string | undefined>} */
      const childEnv = { ...set };
      // An undefined value leaves the variable out of the child's environment.
      for (const k of unset) childEnv[k] = undefined;
      /** @type {ExecOptions} */
      const options = { cwd, env: childEnv };
      if (typeof runtime.stdin === "string") options.stdin = runtime.stdin;
      else if (!runtime.argv.includes(params.prompt))
        options.stdin = params.prompt;
      /** @type {ExecResult} */
      let out;
      try {
        out = await ctx.exec([...runtime.argv], options);
      } catch (err) {
        return failure(
          "unavailable",
          `could not start ${runtime.argv[0]}: ${message(err)}${leftBehind}`,
        );
      }
      if (out.exit !== 0)
        return failure(
          "unavailable",
          `${runtime.argv[0]} exited ${out.exit}: ${firstLine(out.stderr) || firstLine(out.stdout)}${leftBehind}`,
        );
      const started = parseBackgrounded(out.stdout);
      if (!started)
        return failure(
          "unavailable",
          `${runtime.argv[0]} printed no background session id${leftBehind}`,
        );
      return {
        ok: true,
        ref: { host: HOST, id: started.id, name: params.name, ...extra },
      };
    },

    /**
     * Writes `text` as a user message to the session's socket, after the
     * auth line with its peer token (host.md 2.2, 7). Runs no command.
     * @param {any} params @param {Ctx} _ctx
     */
    async send(params, _ctx) {
      const bad = checkSend(params);
      if (bad) return bad;
      const id = params.ref.id;
      const rec = (await readSessionRecords(sessionsDir)).find(
        (r) => r.record.jobId === id || r.record.sessionId === id,
      );
      if (!rec) return failure("not_found", `no Claude Code session ${id}`);
      const socketPath = rec.record.messagingSocketPath;
      if (!isText(socketPath))
        return failure("not_found", `session ${id} has no messaging socket`);
      const key = await peerToken(rec.pid, socketPath);
      if (!("token" in key)) return failure(key.code, key.reason);
      try {
        await writeSocket(socketPath, sendFrames(key.token, params.text));
      } catch (err) {
        const code = errCode(err);
        if (code === "ENOENT" || code === "ECONNREFUSED")
          return failure("not_found", `session ${id} socket is gone (${code})`);
        return failure(
          "unavailable",
          `could not write to session ${id}: ${message(err)}`,
        );
      }
      return { ok: true };
    },

    /**
     * Claude Code has no window of its own to bring forward, so the answer
     * is the command that opens the session in a terminal. A session the
     * user opened is already in one.
     * @param {any} params @param {Ctx} ctx
     */
    async focus(params, ctx) {
      if (!isObject(params) || !isObject(params.ref) || !isText(params.ref.id))
        return invalid("ref must be a session ref", "/ref");
      const { ref } = params;
      const seen = await survey(ctx);
      if (!("sessions" in seen)) return seen;
      const session = seen.sessions.find((s) => s.ids.has(ref.id));
      if (!session || session.liveness === "exited")
        return failure("not_found", `no live Claude Code session ${ref.id}`);
      if (!session.jobId)
        return {
          ok: true,
          focused: "none",
          hint: "It is in the terminal you opened it in.",
        };
      return {
        ok: true,
        focused: "none",
        hint: "Run this in a terminal to open the session.",
        command: `${bin} attach ${session.jobId}`,
      };
    },

    /**
     * `claude stop <job id>`, never `claude rm`; then, for `worktree:
     * remove`, `git worktree remove` without `--force` (host.md 2.3, 7).
     * `claude stop` stops only the session itself, so `children` changes
     * nothing. A live session Claude Code did not start with `--bg` cannot
     * be stopped by it: `refused`, so the user closes it (host.md 4).
     * @param {any} params @param {Ctx} ctx
     */
    async release(params, ctx) {
      const bad = checkRelease(params, paths);
      if (bad) return bad;
      const { ref } = params;
      const seen = await survey(ctx);
      if (!("sessions" in seen)) return seen;
      const session = seen.sessions.find((s) => s.ids.has(ref.id));
      if (!session)
        return failure("not_found", `no Claude Code session ${ref.id}`);
      if (session.liveness !== "exited") {
        if (!session.jobId)
          return failure(
            "refused",
            `session ${ref.id} was opened by the user, not started with ${bin} --bg, so ${bin} stop cannot end it; close it in its terminal`,
          );
        const stop = await run(ctx, [bin, "stop", session.jobId]);
        if (!("out" in stop)) return stop;
      }
      if (params.worktree === "remove" && isText(ref.worktree)) {
        const removed = await removeWorktree(ctx, ref.data.repo, ref.worktree);
        if (!removed.ok) return removed;
      }
      return { ok: true };
    },

    /**
     * `claude agents --all --json` plus the session records (host.md 7).
     * @param {any} _params @param {Ctx} ctx
     */
    async list(_params, ctx) {
      const seen = await survey(ctx);
      if (!("sessions" in seen)) return seen;
      return {
        ok: true,
        sessions: seen.sessions.map(({ ref, liveness }) => ({ ref, liveness })),
      };
    },

    /**
     * The first of `pids` with a session record: its `jobId` as the ref id
     * when it has one, else its `sessionId`; its `name`, else the
     * `sessionId`, as the ref name (host.md 7). `takeover_of` needs nothing: Claude Code has no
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
        const id = record && recordId(record);
        if (!id) continue;
        const fallback = isText(record.sessionId) ? record.sessionId : id;
        return {
          ok: true,
          ref: { host: HOST, id, name: refName(record.name, fallback) },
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

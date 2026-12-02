// HC-2: the pure parts of the host-claude-code live smoke script (smoke.js):
// arguments, the step list, and the requests it sends as the core would.

import path from "node:path";

/** The steps, in the order the script runs them. */
export const STEPS = Object.freeze([
  "preflight",
  "start",
  "launch",
  "spawn",
  "ready",
  "send",
  "woke",
  "list",
  "release",
  "released",
  "interactive",
]);

/** The worker's first turn: short, so it costs little. */
export const PROMPT =
  "This is a Plexus smoke test. Reply with the single word ready and do nothing else.";

/** The wake-up `send` delivers: one line, at most 500 characters (host.md 2.2). */
export const WAKE_TEXT =
  "Plexus smoke test wake-up: reply with the single word awake and do nothing else.";

export const DEFAULT_TIMEOUT_S = 180;
const MAX_TIMEOUT_S = 3600;

export const USAGE = `Usage: node packages/plexus/plugins/host-claude-code/smoke/smoke.js --repo <path> [options]

Runs host-claude-code against the real Claude Code: spawns a worker in a new
worktree of <path>, sends it a wake-up, lists it and releases it.

  --repo <path>       A throwaway git repository with at least one commit, that
                      Claude Code already trusts (required)
  --claude <path>     The claude executable (default: claude; on Windows, for
                      an npm install, give the full path of claude.cmd)
  --model <id>        Model id (default: the runtime's cheap tier)
  --base <ref>        Commit or branch the worktree starts from (default: HEAD)
  --timeout <s>       Seconds to wait for the session at each step (default ${DEFAULT_TIMEOUT_S})
  -h, --help          Show this help`;

/**
 * @typedef {{repo: string, claude: string, model: string | undefined, base: string | undefined, timeoutS: number}} SmokeOptions
 * @typedef {{ok: true, options: SmokeOptions, help?: undefined, error?: undefined}
 *   | {ok: true, help: true, options?: undefined, error?: undefined}
 *   | {ok: false, error: string, options?: undefined, help?: undefined}} ParsedArgs
 */

const VALUED = new Set([
  "--repo",
  "--claude",
  "--model",
  "--base",
  "--timeout",
]);

/**
 * Reads the command line. `--name value` and `--name=value` both work; a
 * relative `--repo` is taken from `cwd`.
 * @param {string[]} argv @param {string} cwd
 * @returns {ParsedArgs}
 */
export function parseArgs(argv, cwd) {
  /** @type {Record<string, string>} */
  const seen = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") return { ok: true, help: true };
    const eq = arg.indexOf("=");
    const name = eq > 0 ? arg.slice(0, eq) : arg;
    if (!VALUED.has(name))
      return { ok: false, error: `unknown argument ${arg}` };
    const value = eq > 0 ? arg.slice(eq + 1) : argv[++i];
    if (value === undefined || value === "")
      return { ok: false, error: `${name} needs a value` };
    seen[name] = value;
  }
  if (!seen["--repo"]) return { ok: false, error: "--repo is required" };
  const timeout = seen["--timeout"];
  let timeoutS = DEFAULT_TIMEOUT_S;
  if (timeout !== undefined) {
    timeoutS = Number(timeout);
    if (!/^[0-9]+$/.test(timeout) || timeoutS < 1 || timeoutS > MAX_TIMEOUT_S)
      return {
        ok: false,
        error: `--timeout must be a whole number of seconds from 1 to ${MAX_TIMEOUT_S}`,
      };
  }
  const base = seen["--base"];
  // git would read a base starting with "-" as an option.
  if (base?.startsWith("-"))
    return { ok: false, error: "--base must be a commit or branch" };
  return {
    ok: true,
    options: {
      repo: path.resolve(cwd, seen["--repo"]),
      claude: seen["--claude"] ?? "claude",
      model: seen["--model"],
      base,
      timeoutS,
    },
  };
}

/**
 * The core's session id, the session and worktree folder name, and the
 * branch of one run.
 * @param {string} stamp
 */
export function smokeNames(stamp) {
  return {
    session: `smoke-${stamp}`,
    name: `px-smoke-${stamp}`,
    branch: `px-smoke-${stamp}`,
  };
}

/**
 * runtime `launch` params for the worker (runtime.md 1, 3).
 * @param {{model: string, cwd: string, name: string}} p
 */
export function launchParams({ model, cwd, name }) {
  return {
    role: "worker",
    prompt: PROMPT,
    model,
    cwd,
    name,
    interactive: true,
  };
}

/**
 * host `spawn` params for a new worktree (host.md 2.1).
 * @param {{names: ReturnType<typeof smokeNames>, repo: string, root: string, base: string | undefined, model: string, launch: {argv: string[], env?: Record<string, string>}}} p
 */
export function spawnParams({ names, repo, root, base, model, launch }) {
  return {
    session: names.session,
    role: "worker",
    name: names.name,
    prompt: PROMPT,
    placement: {
      kind: "new_worktree",
      repo,
      branch: names.branch,
      ...(base === undefined ? {} : { base }),
      root,
    },
    runtime: {
      name: "claude-code",
      model,
      argv: launch.argv,
      env: launch.env ?? {},
    },
    env: {},
    keep_open: false,
  };
}

/**
 * host `release` params: keep children, remove the worktree (host.md 2.3).
 * @param {Record<string, unknown>} ref
 */
export function releaseParams(ref) {
  return { ref, children: "keep", worktree: "remove" };
}

/**
 * The commands that undo a run without the plugin: stop the session, remove
 * the worktree, delete the branch. None forces anything; `-d` refuses an
 * unmerged branch.
 * @param {{claude: string, repo: string, id: string | null, worktree: string, branch: string}} p
 * @returns {string[][]}
 */
export function fallbackCommands({ claude, repo, id, worktree, branch }) {
  return [
    ...(id ? [[claude, "stop", id]] : []),
    ["git", "-C", repo, "worktree", "remove", worktree],
    ["git", "-C", repo, "branch", "-d", branch],
  ];
}

/**
 * Session records of sessions the user opened (no `jobId`) whose process is
 * alive: the sessions assumption A3 says `claude agents` reports.
 * @template {{pid: number, record: Record<string, any>}} R
 * @param {R[]} records @param {(pid: number) => boolean} isAlive
 * @returns {R[]}
 */
export function liveInteractive(records, isAlive) {
  return records.filter(
    (r) =>
      !r.record.jobId &&
      typeof r.record.sessionId === "string" &&
      r.record.sessionId.length > 0 &&
      isAlive(r.pid),
  );
}

/**
 * A `list` result fit to print: other sessions keep their id and liveness
 * only, so the user's session names and folders are not shown.
 * @param {{ref: Record<string, any>, liveness: string}[]} sessions
 * @param {string} ownId
 */
export function redactList(sessions, ownId) {
  return sessions.map((s) =>
    s.ref.id === ownId
      ? s
      : {
          ref: { host: s.ref.host, id: s.ref.id, name: "<redacted>" },
          liveness: s.liveness,
        },
  );
}

const KEEP = new Set([
  "pid",
  "id",
  "sessionId",
  "kind",
  "status",
  "state",
  "startedAt",
]);

/**
 * A `claude agents --json` entry fit to print, through an allow-list: the
 * keys stay, but only the KEEP fields, numbers, booleans and the smoke
 * session's own `name` keep their values.
 * @param {Record<string, any>} entry @param {string} ownName
 */
export function redactEntry(entry, ownName) {
  return Object.fromEntries(
    Object.entries(entry).map(([k, v]) => [
      k,
      (KEEP.has(k) && (v === null || typeof v !== "object")) ||
      typeof v === "number" ||
      typeof v === "boolean" ||
      (k === "name" && v === ownName)
        ? v
        : "<redacted>",
    ]),
  );
}

/**
 * The command line for `cmd.exe /d /s /c`: each part quoted when it needs it, and the whole line
 * wrapped in one more pair of quotes, which `/s` strips. Without the wrapper a path with a space
 * (`C:\\Program Files\\nodejs\\claude.cmd`) is split at the space.
 * @param {string} file @param {string[]} args
 */
export function cmdLine(file, args) {
  const q = (/** @type {string} */ a) =>
    /[\s"]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a;
  return `"${[file, ...args].map(q).join(" ")}"`;
}

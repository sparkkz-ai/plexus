// HO-2: the pure parts of the host-orca live smoke script (smoke.js):
// arguments, the step list, and the requests it sends as the core would.

import path from "node:path";

/** The steps, in the order the script runs them. */
export const STEPS = Object.freeze([
  "preflight",
  "start",
  "model",
  "spawn",
  "ready",
  "send",
  "woke",
  "list",
  "whoami",
  "release",
  "released",
]);

/** The worker's first turn: short, so it costs little. */
export const PROMPT =
  "This is a Plexus smoke test. Reply with the single word ready and do nothing else.";

/** The wake-up `send` delivers: one line, at most 500 characters (host.md 2.2). */
export const WAKE_TEXT =
  "Plexus smoke test wake-up: reply with the single word awake and do nothing else.";

export const DEFAULT_TIMEOUT_S = 180;
const MAX_TIMEOUT_S = 3600;
const PLACEMENTS = ["new_worktree", "folder"];

export const USAGE = `Usage: node packages/plexus/plugins/host-orca/smoke/smoke.js --repo <path> [options]

Runs host-orca against the real Orca: starts a worker as a child of your
coordinator session, sends it a wake-up, lists it and releases it.

  --repo <path>            A throwaway git repository with at least one commit
                           (required)
  --parent-handle <handle> The Orca terminal handle of the coordinator session the
                           worker is a child of (default: ORCA_TERMINAL_HANDLE)
  --orca <path>            The orca executable (default: orca; on Windows, a
                           .cmd or .exe path is fine)
  --placement <kind>       new_worktree (default: a new worktree of the repo) or
                           folder (the repo folder itself)
  --model <id>             Model id (default: the runtime's cheap tier)
  --base <ref>             Commit or branch a new worktree starts from (default: HEAD)
  --timeout <s>            Seconds to wait for the worker at each step (default ${DEFAULT_TIMEOUT_S})
  -h, --help               Show this help`;

/**
 * @typedef {{repo: string, orca: string, parentHandle: string, placement: "new_worktree" | "folder", model: string | undefined, base: string | undefined, timeoutS: number}} SmokeOptions
 * @typedef {{ok: true, options: SmokeOptions, help?: undefined, error?: undefined}
 *   | {ok: true, help: true, options?: undefined, error?: undefined}
 *   | {ok: false, error: string, options?: undefined, help?: undefined}} ParsedArgs
 */

const VALUED = new Set([
  "--repo",
  "--orca",
  "--parent-handle",
  "--placement",
  "--model",
  "--base",
  "--timeout",
]);

/**
 * Reads the command line. `--name value` and `--name=value` both work; a
 * relative `--repo` is taken from `cwd`.
 * @param {string[]} argv @param {string} cwd @param {Record<string, string | undefined>} env
 * @returns {ParsedArgs}
 */
export function parseArgs(argv, cwd, env) {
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
  const parentHandle = seen["--parent-handle"] ?? env.ORCA_TERMINAL_HANDLE;
  if (!parentHandle)
    return {
      ok: false,
      error:
        "--parent-handle is required: host-orca refuses a spawn with no parent session (ORCA_TERMINAL_HANDLE is not set)",
    };
  const placement = seen["--placement"] ?? "new_worktree";
  if (!PLACEMENTS.includes(placement))
    return {
      ok: false,
      error: `--placement must be ${PLACEMENTS.join(" or ")}`,
    };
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
      orca: seen["--orca"] ?? "orca",
      parentHandle,
      placement: /** @type {"new_worktree" | "folder"} */ (placement),
      model: seen["--model"],
      base,
      timeoutS,
    },
  };
}

/**
 * The core's session id, the worker and worktree name, and the branch of one
 * run.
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
 * The `parent` ref the core passes for a coordinator session: `whoami`'s
 * ref of a terminal, whose `data.handle` becomes `--from` (host.md 6).
 * @param {string} handle
 */
export function parentRef(handle) {
  return { host: "orca", id: handle, name: handle, data: { handle } };
}

/**
 * host `spawn` params (host.md 2.1). `root` is advisory for host-orca.
 * @param {{names: ReturnType<typeof smokeNames>, repo: string, root: string, base: string | undefined, model: string, placement: "new_worktree" | "folder", parent: ReturnType<typeof parentRef>}} p
 */
export function spawnParams({
  names,
  repo,
  root,
  base,
  model,
  placement,
  parent,
}) {
  return {
    session: names.session,
    role: "worker",
    name: names.name,
    prompt: PROMPT,
    placement:
      placement === "folder"
        ? { kind: "folder", path: repo }
        : {
            kind: "new_worktree",
            repo,
            branch: names.branch,
            ...(base === undefined ? {} : { base }),
            root,
          },
    runtime: { name: "claude-code", model },
    env: {},
    keep_open: true,
    parent,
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
 * The commands that undo a run without the plugin, for what exists: stop and
 * release the worker, remove the worktree with Orca, delete the branch. None
 * forces anything; `-d` refuses an unmerged branch.
 * @param {{orca: string, repo: string, id: string | null, worktree: string | null, branch: string | null}} p
 * @returns {string[][]}
 */
export function fallbackCommands({ orca, repo, id, worktree, branch }) {
  return [
    ...(id
      ? [
          [orca, "orchestration", "worker-stop", "--dispatch", id, "--json"],
          [orca, "orchestration", "worker-release", "--dispatch", id, "--json"],
        ]
      : []),
    ...(worktree
      ? [[orca, "worktree", "rm", "--worktree", `path:${worktree}`, "--json"]]
      : []),
    ...(branch ? [["git", "-C", repo, "branch", "-d", branch]] : []),
  ];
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

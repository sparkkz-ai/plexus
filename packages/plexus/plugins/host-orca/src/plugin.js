// host-orca: sessions in Orca through its orchestration CLI (plugin/host.md 6).
// spawn (into a folder, a worktree or a new worktree, with folder files),
// send, release with the children rules, list, whoami and takeover.

import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  errorText,
  firstLine,
  invalid,
  isObject,
  isText,
} from "plexus-plugin-sdk";

export const HOST = "orca";
const RUNTIMES = Object.freeze(["claude-code"]);
const DEFAULT_BIN = "orca";
const DEFAULT_AGENTS = Object.freeze({ "claude-code": "claude" });
const GIT = "git";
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
// How a session the user starts opens. Sessions an orchestrator starts are
// Orca workers, which take none of these.
const START_OPTIONS = Object.freeze([
  {
    id: "surface",
    label: "Open as",
    choices: [
      { id: "orca", label: "Orca's own setting" },
      { id: "chat", label: "Chat" },
      { id: "terminal", label: "Terminal" },
    ],
    default: "orca",
  },
  {
    id: "window",
    label: "Where",
    choices: [
      { id: "tab", label: "A tab in its workspace" },
      { id: "own", label: "Its own window" },
    ],
    default: "tab",
  },
  {
    id: "front",
    label: "Bring to the front",
    choices: [
      { id: "started", label: "When I start it" },
      { id: "never", label: "Never" },
    ],
    default: "started",
  },
]);
const SUBJECT = "Plexus";
// worker-show `state` values of a worker that has settled (host.md 6).
const SETTLED = Object.freeze(["succeeded", "failed", "stopped"]);
// Most `handedOnTo` links followed from one ref before giving up.
const MAX_HAND_ONS = 10;
// Orca's prefix on the incarnation of a worker that runs as a chat.
const CHAT_INCARNATION = "structured:";
// Raises Orca when the user's browser opens it. Windows lets only the program
// in front hand over the screen, so `window focus` alone does nothing there.
const RAISE_LINK = "orca://";
// The handle of a session in a terminal; a chat's is `structworker_`.
const TERMINAL_HANDLE = "term_";
// `agent send` refuses a worker that runs as a terminal (host.md 6).
const TERMINAL_AGENT = "agent_terminal_unsupported";
// What the handle of a chat starts with; the rest is its Orca session id.
const CHAT_PREFIX = "orca_session_id:";

/**
 * @typedef {"running" | "idle" | "exited"} Liveness
 * @typedef {{host: string, id: string, name: string, worktree?: string, data?: Record<string, unknown>}} SessionRef
 * @typedef {{exit: number, stdout: string, stderr: string}} ExecResult
 * @typedef {{cwd?: string, env?: Record<string, string | undefined>, stdin?: string}} ExecOptions
 * @typedef {{info: (m: string, f?: object) => void, warn: (m: string, f?: object) => void}} Log
 * @typedef {{exec: (argv: string[], options?: ExecOptions) => Promise<ExecResult>, log?: Log}} Ctx
 * @typedef {{ok: false, code: string, reason: string, field?: string}} Failure
 * @typedef {{path: string, content: string, replace_if?: string[]}} FolderFile
 */

/** @param {unknown} v @returns {v is Record<string, string>} */
const isStringMap = (v) =>
  isObject(v) && Object.values(v).every((x) => typeof x === "string");

/** @param {unknown} v @returns {v is SessionRef} */
const isRef = (v) => isObject(v) && isText(v.id);

/** @param {string} code @param {string} reason @returns {Failure} */
const failure = (code, reason) => ({
  ok: false,
  code,
  reason: reason.slice(0, MAX_REASON) || code,
});

/** @param {string | Buffer} text */
const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

/** @param {string} name @param {NodeJS.Platform} platform */
const envKey = (name, platform) =>
  platform === "win32" ? name.toUpperCase() : name;

/** @param {string} name @param {NodeJS.Platform} platform */
const isOrcaName = (name, platform) =>
  envKey(name, platform).startsWith("ORCA_");

/**
 * Whether a session must not inherit `name`: a session-identity prefix
 * (README 3.2) or the plugin process's own variables.
 * @param {string} name @param {NodeJS.Platform} platform
 */
function keptFromSession(name, platform) {
  const n = envKey(name, platform);
  return (
    IDENTITY_PREFIXES.some((p) => n.startsWith(p)) ||
    n.startsWith(PLUGIN_PREFIX) ||
    n === PLUGIN_PROTOCOL
  );
}

/**
 * The environment of an `orca` call: the plugin's own without any `ORCA_`
 * variable, which would make Orca take the call as that session's and refuse
 * `--from` (host.md 6). An undefined value unsets the variable.
 * @param {Record<string, string | undefined>} own @param {NodeJS.Platform} platform
 * @returns {Record<string, string | undefined>}
 */
export function orcaEnv(own, platform = process.platform) {
  /** @type {Record<string, string | undefined>} */
  const out = {};
  for (const k of Object.keys(own))
    if (isOrcaName(k, platform)) out[k] = undefined;
  return out;
}

/**
 * The environment of the `worker-start` call: `env` exactly, with every
 * other session-identity or plugin-process variable unset (host.md 2.1).
 * @param {Record<string, string>} env
 * @param {Record<string, string | undefined>} own
 * @param {NodeJS.Platform} platform
 * @returns {Record<string, string | undefined>}
 */
export function sessionEnv(env, own, platform = process.platform) {
  const given = new Set(Object.keys(env).map((k) => envKey(k, platform)));
  /** @type {Record<string, string | undefined>} */
  const out = {};
  for (const k of Object.keys(own)) {
    if (keptFromSession(k, platform) && !given.has(envKey(k, platform)))
      out[k] = undefined;
  }
  return { ...out, ...env };
}

/**
 * Liveness of one `worker-list --full` row (host.md 6). Orca stops the
 * process of a chat left idle for about 30 minutes and starts it again on
 * the next message. Its worker then reads `exited` though it has not settled
 * and its chat is still open: that is an idle session, not a gone one.
 * @param {Record<string, any>} row
 * @param {Set<string>} [openChats] Orca session ids of the open chats.
 * @returns {Liveness}
 */
export function rowLiveness(row, openChats = new Set()) {
  const p = isObject(row.projection) ? row.projection : {};
  if (p.liveness?.verdict === "exited") {
    const chat = chatOf(row.resource?.endpointIncarnation);
    const asleep =
      row.workerState === "ready" &&
      row.terminalState !== "released" &&
      chat !== null &&
      openChats.has(chat);
    return asleep ? "idle" : "exited";
  }
  return p.stage?.activity === "working" ? "running" : "idle";
}

/**
 * The Orca session id in a worker's incarnation (`structured:<id>`), or
 * null when the worker does not run as a chat.
 * @param {unknown} incarnation
 */
function chatOf(incarnation) {
  if (!isText(incarnation) || !incarnation.startsWith(CHAT_INCARNATION))
    return null;
  return incarnation.slice(CHAT_INCARNATION.length) || null;
}

/**
 * Whether a `worker-list --full` row is superseded: Orca handed its terminal
 * on to a follow-up dispatch that owns it now.
 * @param {Record<string, any>} row
 */
function isSuperseded(row) {
  const owner = row.resource?.ownerDispatchId;
  const own = isText(row.dispatchId)
    ? row.dispatchId
    : row.projection?.dispatchId;
  return isText(owner) && isText(own) && owner !== own;
}

/**
 * The ref of one `worker-list --full` row, or null when it has no dispatch
 * id. Its id is the dispatch `spawn` returned, which Orca keeps as the
 * resource's `originDispatchId` across follow-ups.
 * @param {Record<string, any>} row
 * @returns {SessionRef | null}
 */
function rowRef(row) {
  const origin = row.resource?.originDispatchId;
  const id = isText(origin)
    ? origin
    : isText(row.dispatchId)
      ? row.dispatchId
      : row.projection?.dispatchId;
  if (!isText(id)) return null;
  /** @type {Record<string, string>} */
  const data = {};
  if (isText(row.runId)) data.run = row.runId;
  if (isText(row.taskId)) data.task = row.taskId;
  if (isText(row.agentTerminalHandle)) data.handle = row.agentTerminalHandle;
  const chat = chatOf(row.resource?.endpointIncarnation);
  if (chat) data.chat = chat;
  return { host: HOST, id, name: id.slice(0, MAX_NAME), data };
}

/**
 * A ref `whoami` returned: a session the user opened, not an Orca worker.
 * @param {SessionRef} ref
 */
const isUserSession = (ref) =>
  ref.data?.kind === "chat" || ref.data?.kind === "terminal";

/**
 * The ref of a session that is no Orca worker.
 * @param {"chat" | "terminal"} kind @param {string} id
 * @returns {SessionRef}
 */
const userRef = (kind, id) => ({
  host: HOST,
  id,
  name: id.slice(0, MAX_NAME),
  data: { kind, handle: kind === "chat" ? `orca_session_id:${id}` : id },
});

/**
 * A ref this plugin's `spawn` returned: it names the coordinator it was
 * started from, or is marked `root` (the orchestrator, which has none).
 * Release stops only these.
 * @param {SessionRef} ref
 */
const isSpawned = (ref) =>
  !isUserSession(ref) && (isText(ref.data?.from) || ref.data?.root === "1");

/**
 * Maps Orca's `dispatch_not_found` to `not_found`; other failures as they are.
 * @param {Failure & {orca?: string}} f @returns {Failure}
 */
const notFoundOr = (f) =>
  f.orca === "dispatch_not_found"
    ? failure("not_found", f.reason)
    : failure(f.code, f.reason);

/** @param {unknown} workspace */
const workspacePath = (workspace) => {
  if (!isText(workspace)) return null;
  const at = workspace.indexOf("::");
  return at < 0 ? null : workspace.slice(at + 2) || null;
};

/**
 * Checks spawn params beyond the schema the server applies (host.md 2.1).
 * @param {any} p
 */
function checkSpawn(p) {
  if (!isObject(p)) return invalid("params must be an object");
  if (!isText(p.session))
    return invalid("session must be a string", "/session");
  if (!isText(p.name) || p.name.length > MAX_NAME)
    return invalid("name must be 1 to 120 characters", "/name");
  if (p.title !== undefined && typeof p.title !== "string")
    return invalid("title must be a string", "/title");
  if (!isText(p.prompt)) return invalid("prompt must be a string", "/prompt");
  if (!isObject(p.placement))
    return invalid("placement must be an object", "/placement");
  if (!isObject(p.runtime))
    return invalid("runtime must be an object", "/runtime");
  if (!RUNTIMES.includes(p.runtime.name))
    return invalid(
      `runtime must be one of ${RUNTIMES.join(", ")}`,
      "/runtime/name",
    );
  if (!isText(p.runtime.model))
    return invalid("runtime.model must be a model id", "/runtime/model");
  if (p.runtime.agent !== undefined && !isText(p.runtime.agent))
    return invalid("runtime.agent must be an Orca agent id", "/runtime/agent");
  if (!isStringMap(p.env))
    return invalid("env must map names to strings", "/env");
  if (typeof p.keep_open !== "boolean")
    return invalid("keep_open must be a boolean", "/keep_open");
  if (p.folder_files !== undefined) {
    if (!Array.isArray(p.folder_files))
      return invalid("folder_files must be a list", "/folder_files");
    for (const [i, f] of p.folder_files.entries()) {
      if (!isObject(f) || !isText(f.path) || typeof f.content !== "string")
        return invalid(
          "a folder file needs a path and content",
          `/folder_files/${i}`,
        );
      if (
        f.replace_if !== undefined &&
        (!Array.isArray(f.replace_if) || !f.replace_if.every(isText))
      )
        return invalid(
          "replace_if must list SHA-256 values",
          `/folder_files/${i}/replace_if`,
        );
    }
  }
  if (p.parent !== undefined && !isRef(p.parent))
    return invalid("parent must be a session ref", "/parent");
  if (p.takeover_of !== undefined && !isRef(p.takeover_of))
    return invalid("takeover_of must be a session ref", "/takeover_of");
  return null;
}

/**
 * Checks a new_worktree placement (host.md 2.1). A branch or base starting
 * with "-" would be read as an option.
 * @param {any} placement @param {path.PlatformPath} paths
 */
function checkNewWorktree(placement, paths) {
  if (!isText(placement.repo) || !paths.isAbsolute(placement.repo))
    return invalid("placement.repo must be absolute", "/placement/repo");
  if (!isText(placement.root) || !paths.isAbsolute(placement.root))
    return invalid("placement.root must be absolute", "/placement/root");
  if (!isText(placement.branch) || placement.branch.startsWith("-"))
    return invalid(
      "placement.branch must be a branch name",
      "/placement/branch",
    );
  if (
    placement.base !== undefined &&
    (!isText(placement.base) || placement.base.startsWith("-"))
  )
    return invalid(
      "placement.base must be a commit or branch",
      "/placement/base",
    );
  return null;
}

/**
 * The relative path segments of each folder file, or the first bad one.
 * @param {FolderFile[]} files @param {path.PlatformPath} paths
 * @returns {{segments: string[][]} | Failure}
 */
function folderFileSegments(files, paths) {
  /** @type {string[][]} */
  const segments = [];
  for (const [i, f] of files.entries()) {
    const parts = f.path.split(/[\\/]/).filter((s) => s !== "" && s !== ".");
    if (
      paths.isAbsolute(f.path) ||
      path.posix.isAbsolute(f.path) ||
      parts.length === 0 ||
      parts.includes("..")
    )
      return invalid(
        `folder file ${f.path} must be a path inside the placement folder`,
        `/folder_files/${i}/path`,
      );
    segments.push(parts);
  }
  return { segments };
}

/** @param {string} p */
async function exists(p) {
  try {
    await fsp.lstat(p);
    return true;
  } catch {
    return false;
  }
}

/** @param {string} p */
async function isDirectory(p) {
  try {
    return (await fsp.stat(p)).isDirectory();
  } catch {
    return false;
  }
}

/** @param {string} file @returns {Promise<Buffer | null>} */
async function readIfThere(file) {
  try {
    return await fsp.readFile(file);
  } catch (err) {
    if (/** @type {any} */ (err)?.code === "ENOENT") return null;
    throw err;
  }
}

/**
 * @param {{env: Record<string, string | undefined>, platform?: NodeJS.Platform}} deps
 *   `env` is the plugin's own environment.
 */
export function createPlugin({ env, platform }) {
  const os = platform ?? process.platform;
  const paths = os === "win32" ? path.win32 : path.posix;
  const raise = os === "win32" ? { link: RAISE_LINK } : {};
  let bin = DEFAULT_BIN;
  /** @type {Record<string, string>} */
  let agents = { ...DEFAULT_AGENTS };

  /**
   * Runs one `orca` command and reads its JSON answer: `{ok:true, result}`,
   * or a failure carrying Orca's error code in `orca`.
   * @param {Ctx} ctx @param {string[]} args @param {ExecOptions} [options]
   * @returns {Promise<{ok: true, result: any} | (Failure & {orca?: string})>}
   */
  async function orca(ctx, args, options = {}) {
    const argv = [bin, ...args];
    const what = `${bin} ${args.slice(0, 2).join(" ")}`;
    /** @type {ExecResult} */
    let out;
    try {
      out = await ctx.exec(argv, {
        ...options,
        env: { ...orcaEnv(env, os), ...options.env },
      });
    } catch (err) {
      return failure("unavailable", `could not run ${bin}: ${errorText(err)}`);
    }
    /** @type {any} */
    let parsed = null;
    try {
      parsed = JSON.parse(out.stdout);
    } catch {
      parsed = null;
    }
    if (out.exit === 0 && parsed?.ok === true)
      return { ok: true, result: parsed.result };
    if (isObject(parsed?.error)) {
      const code = String(parsed.error.code ?? "error");
      return {
        ...failure(
          "unavailable",
          `${what}: ${code}: ${firstLine(parsed.error.message ?? "")}`,
        ),
        orca: code,
      };
    }
    return failure(
      "unavailable",
      `${what} exited ${out.exit}: ${firstLine(out.stderr) || firstLine(out.stdout) || "no JSON answer"}`,
    );
  }

  /**
   * Adds each written path to the file `git rev-parse --git-path
   * info/exclude` names (host.md 2.1). Exclusion keeps `git status` clean;
   * failing to add it does not stop the spawn.
   * @param {Ctx} ctx @param {string} folder @param {string[][]} segments
   */
  async function exclude(ctx, folder, segments) {
    try {
      const out = await ctx.exec([
        GIT,
        "-C",
        folder,
        "rev-parse",
        "--git-path",
        "info/exclude",
      ]);
      const named = firstLine(out.stdout);
      if (out.exit !== 0 || !named)
        throw new Error(firstLine(out.stderr) || `exit ${out.exit}`);
      const file = paths.resolve(folder, named);
      const text = (await readIfThere(file))?.toString("utf8") ?? "";
      const have = new Set(text.split(/\r?\n/));
      const add = segments
        .map((s) => `/${s.join("/")}`)
        .filter((l) => !have.has(l));
      if (add.length === 0) return;
      await fsp.mkdir(paths.dirname(file), { recursive: true });
      const sep = text === "" || text.endsWith("\n") ? "" : "\n";
      await fsp.writeFile(file, `${text}${sep}${add.join("\n")}\n`);
    } catch (err) {
      ctx.log?.warn(
        `folder files in ${folder} were not added to git's exclude file`,
        {
          error: errorText(err),
        },
      );
    }
  }

  /**
   * Makes Orca know a plain folder (`repo add --kind folder`, idempotent).
   * @param {Ctx} ctx @param {string} folder
   */
  async function addFolder(ctx, folder) {
    return orca(ctx, [
      "repo",
      "add",
      "--path",
      folder,
      "--kind",
      "folder",
      "--json",
    ]);
  }

  /**
   * Runs `start`. A plain folder Orca does not know yet (the folder Plexus
   * gives a session with no worktree) is added first, then it runs once more.
   * @param {Ctx} ctx @param {string} folder @param {string} kind
   * @param {() => ReturnType<typeof orca>} start
   */
  async function startIn(ctx, folder, kind, start) {
    const started = await start();
    if (
      "result" in started ||
      started.orca !== "selector_not_found" ||
      kind !== "folder" ||
      !(await isDirectory(folder)) ||
      (await exists(paths.join(folder, ".git")))
    )
      return started;
    const added = await addFolder(ctx, folder);
    return "result" in added ? start() : started;
  }

  /**
   * Starts a session that has no coordinator with `agent launch`, as a chat
   * or a terminal. Its ref is the one `whoami` gives inside it, marked
   * `launched`.
   * @param {Ctx} ctx @param {any} params @param {string} agent
   * @param {string} folder @param {string} leftBehind
   * @returns {Promise<any>}
   */
  async function launch(ctx, params, agent, folder, leftBehind) {
    const { placement, options = {} } = params;
    const front = params.foreground === true && options.front !== "never";
    const ownWindow = options.window === "own";
    const started = await startIn(ctx, folder, placement.kind, () =>
      orca(
        ctx,
        [
          "agent",
          "launch",
          "--agent",
          agent,
          "--worktree",
          `path:${folder}`,
          "--model",
          params.runtime.model,
          "--prompt",
          params.prompt,
          ...(["chat", "terminal"].includes(options.surface)
            ? ["--surface", options.surface]
            : []),
          ...(front && !ownWindow ? ["--focus"] : []),
          "--json",
        ],
        { env: sessionEnv(params.env, env, os) },
      ),
    );
    if (!("result" in started))
      return failure(started.code, `${started.reason}${leftBehind}`);
    const { outcome } = started.result ?? {};
    const chat = outcome?.sessionId;
    const id = isText(chat) ? chat : outcome?.handle;
    if (!isText(id))
      return failure(
        "unavailable",
        `${bin} agent launch gave no session id${leftBehind}`,
      );
    // What follows is for show: the session runs whether it works or not.
    if (isText(chat))
      await orca(ctx, [
        "chat",
        "rename",
        "--session",
        chat,
        "--name",
        params.name,
        "--json",
      ]);
    else
      await orca(ctx, [
        "terminal",
        "rename",
        "--terminal",
        id,
        "--title",
        params.name,
        "--json",
      ]);
    if (ownWindow && isText(outcome.paneKey))
      await orca(ctx, [
        "tab",
        "move",
        "--tab",
        outcome.paneKey.split(":")[0],
        "--new-window",
        ...(front ? ["--focus"] : []),
        "--json",
      ]);
    else if (front) await orca(ctx, ["window", "focus", "main", "--json"]);
    /** @type {SessionRef} */
    const ref = { host: HOST, id, name: params.name };
    if (placement.kind === "new_worktree") ref.worktree = folder;
    ref.data = {
      launched: "1",
      ...(isText(chat)
        ? { kind: "chat", handle: `orca_session_id:${chat}` }
        : { kind: "terminal", handle: id }),
    };
    return { ok: true, ref, ...(front ? raise : {}) };
  }

  /**
   * Removes the worktree of an ended session.
   * @param {Ctx} ctx @param {SessionRef} ref
   * @returns {Promise<{ ok: true } | Failure>}
   */
  async function removeWorktree(ctx, ref) {
    const removed = await orca(ctx, [
      "worktree",
      "rm",
      "--worktree",
      `path:${ref.worktree}`,
      "--json",
    ]);
    if (!("result" in removed))
      return failure(
        removed.code,
        `session ${ref.id} ended, but its worktree ${ref.worktree} was not removed: ${removed.reason}`,
      );
    return { ok: true };
  }

  /**
   * Closes a terminal the plugin opened; failures are not worth reporting.
   * @param {Ctx} ctx @param {string} terminal
   */
  async function closeTerminal(ctx, terminal) {
    await orca(ctx, ["terminal", "close", "--terminal", terminal, "--json"]);
  }

  /**
   * Writes the folder files after checking every existing one against its
   * `replace_if` (host.md 2.1): a conflict writes nothing.
   * @param {string} folder @param {FolderFile[]} files @param {string[][]} segments
   * @returns {Promise<Failure | null>}
   */
  async function writeFolderFiles(folder, files, segments) {
    // The placement folder must exist: creating it would leave a folder
    // behind wherever a mistaken path pointed.
    if (!(await isDirectory(folder)))
      return invalid(
        `placement folder ${folder} does not exist`,
        "/placement/path",
      );
    const targets = segments.map((s) => paths.join(folder, ...s));
    for (const [i, f] of files.entries()) {
      const existing = await readIfThere(targets[i]);
      if (existing && !(f.replace_if ?? []).includes(sha256(existing)))
        return failure(
          "conflict",
          `${f.path} exists in ${folder} and was not written by Plexus`,
        );
    }
    for (const [i, f] of files.entries()) {
      await fsp.mkdir(paths.dirname(targets[i]), { recursive: true });
      await fsp.writeFile(targets[i], f.content);
    }
    return null;
  }

  /**
   * The ref to base a worktree on: `origin/<base>` when `base` names a local
   * branch that is strictly behind its `origin/` counterpart (host.md 6),
   * else `base` itself. Reads local refs only; it never fetches. Any git
   * failure (no such branch, no `origin`) leaves `base` unchanged.
   * @param {Ctx} ctx @param {string} repo @param {string} base
   * @returns {Promise<string>}
   */
  async function freshBase(ctx, repo, base) {
    try {
      const counts = await ctx.exec([
        GIT,
        "-C",
        repo,
        "rev-list",
        "--left-right",
        "--count",
        `refs/heads/${base}...refs/remotes/origin/${base}`,
      ]);
      if (counts.exit !== 0) return base;
      const [ahead, behind] = counts.stdout.trim().split(/\s+/).map(Number);
      return ahead === 0 && behind > 0 ? `origin/${base}` : base;
    } catch {
      return base;
    }
  }

  /**
   * Creates a worktree with Orca for a `new_worktree` placement and returns
   * the folder Orca chose, refusing a branch that exists (host.md 6). Orca
   * owns where its worktrees go, so `root` is advisory (SCR-076).
   * @param {Ctx} ctx @param {any} placement @param {string} name
   * @returns {Promise<{path: string, base?: string} | Failure>}
   */
  async function newWorktree(ctx, placement, name) {
    const { repo, branch } = placement;

    /** @type {ExecResult} */
    let found;
    try {
      found = await ctx.exec([
        GIT,
        "-C",
        repo,
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/heads/${branch}`,
      ]);
    } catch (err) {
      return failure("unavailable", `could not run ${GIT}: ${errorText(err)}`);
    }
    // rev-parse --verify --quiet exits 0 for a branch, 1 for none.
    if (found.exit === 0)
      return invalid(`branch ${branch} already exists`, "/placement/branch");
    if (found.exit !== 1)
      return failure(
        "unavailable",
        `${GIT} rev-parse exited ${found.exit}: ${firstLine(found.stderr)}`,
      );
    let base = placement.base;
    /** @type {string | undefined} */
    let substituted;
    if (isText(base)) {
      const fresh = await freshBase(ctx, repo, base);
      if (fresh !== base) {
        ctx.log?.info("new_worktree: base is behind its upstream; using it", {
          base,
          using: fresh,
        });
        substituted = fresh;
        base = fresh;
      }
    }
    const made = await orca(ctx, [
      "worktree",
      "create",
      "--name",
      name,
      "--repo",
      `path:${repo}`,
      ...(isText(base) ? ["--base-branch", base] : []),
      "--branch",
      branch,
      "--no-parent",
      "--setup",
      "skip",
      "--json",
    ]);
    if (!("result" in made)) return made;
    const created = made.result?.worktree?.path;
    if (!isText(created) || !paths.isAbsolute(created))
      return failure(
        "unavailable",
        `${bin} worktree create named no worktree path`,
      );
    return substituted
      ? { path: created, base: substituted }
      : { path: created };
  }

  /**
   * Every `worker-list --json --full` row, page by page.
   * @param {Ctx} ctx @param {string[]} [scope] arguments before `--json`
   * @returns {Promise<{rows: Record<string, any>[]} | Failure>}
   */
  async function workerRows(ctx, scope = []) {
    /** @type {Record<string, any>[]} */
    const rows = [];
    /** @type {string | null} */
    let cursor = null;
    do {
      const page = await orca(ctx, [
        "orchestration",
        "worker-list",
        ...scope,
        "--json",
        "--full",
        ...(cursor ? ["--cursor", cursor] : []),
      ]);
      if (!("result" in page)) return failure(page.code, page.reason);
      const workers = Array.isArray(page.result?.workers)
        ? page.result.workers
        : [];
      rows.push(...workers.filter(isObject));
      const next = page.result?.page?.nextCursor;
      cursor = isText(next) && next !== cursor ? next : null;
    } while (cursor);
    return { rows };
  }

  /**
   * The chats and terminals that are not Orca workers, under the refs
   * `whoami` gives them. An Orca that cannot list them gives none.
   * @param {Ctx} ctx
   * @returns {Promise<{ref: SessionRef, liveness: Liveness}[]>}
   */
  async function agentRows(ctx) {
    /** @param {string[]} args @param {string} key */
    const rows = async (args, key) => {
      const page = await orca(ctx, [...args, "--json"]);
      const found = "result" in page ? page.result?.[key] : null;
      return Array.isArray(found) ? found.filter(isObject) : [];
    };
    const chats = (await rows(["agent", "list"], "agents")).filter(
      (a) => a.kind === "chat" && isText(a.orcaSessionId),
    );
    const terminals = (await rows(["terminal", "list"], "terminals")).filter(
      (t) => isText(t.handle),
    );
    return [
      ...chats.map((a) => ({
        ref: userRef("chat", a.orcaSessionId),
        liveness: /** @type {Liveness} */ (
          a.state === "working" ? "running" : "idle"
        ),
      })),
      ...terminals.map((t) => ({
        ref: userRef("terminal", t.handle),
        liveness: /** @type {Liveness} */ (
          t.verdict === "exited" ? "exited" : "running"
        ),
      })),
    ];
  }

  /**
   * Moves the Orca run of the previous role holder to the session whose
   * handle is `handle` (host.md 4, 6). Returns the run on success; on
   * failure logs a warning and returns null, since the mailbox still works.
   * @param {Ctx | undefined} ctx @param {SessionRef} takeoverOf @param {unknown} handle
   * @returns {Promise<string | null>}
   */
  async function moveRun(ctx, takeoverOf, handle) {
    const run = takeoverOf.data?.run;
    if (!ctx || !isText(run)) return null;
    const moved = isText(handle)
      ? await orca(ctx, [
          "orchestration",
          "run-use",
          "--id",
          run,
          "--from",
          handle,
          "--json",
        ])
      : failure("invalid", "the new session has no Orca handle");
    if ("result" in moved) return run;
    ctx.log?.warn(
      "takeover: Orca run routing was not moved; the mailbox still works",
      { takeover_of: takeoverOf.id, run, error: moved.reason },
    );
    return null;
  }

  /**
   * The current dispatch of a ref (host.md 6): `worker-show` on the ref's id,
   * repeated on `handedOnTo` until it is absent.
   * @param {Ctx} ctx @param {string} id
   * @returns {Promise<{id: string, shown: Record<string, any>} | Failure>}
   */
  async function currentDispatch(ctx, id) {
    for (let hops = 0; ; hops++) {
      const shown = await orca(ctx, [
        "orchestration",
        "worker-show",
        "--dispatch",
        id,
        "--json",
      ]);
      if (!("result" in shown)) return notFoundOr(shown);
      const next = shown.result?.handedOnTo;
      if (!isText(next)) return { id, shown: shown.result ?? {} };
      if (hops >= MAX_HAND_ONS)
        return failure(
          "unavailable",
          `Orca worker ${id} was handed on more than ${MAX_HAND_ONS} times`,
        );
      id = next;
    }
  }

  /**
   * The Orca session id of a worker that runs as a chat, read from
   * `worker-show --full` (host.md 6). Null when Orca does not give it; `send`
   * then wakes the worker through its dispatch.
   * @param {Ctx} ctx @param {string} id
   * @returns {Promise<string | null>}
   */
  async function chatOfDispatch(ctx, id) {
    const shown = await orca(ctx, [
      "orchestration",
      "worker-show",
      "--dispatch",
      id,
      "--json",
      "--full",
    ]);
    const chat =
      "result" in shown
        ? chatOf(shown.result?.dispatch?.processIncarnation)
        : null;
    if (!chat)
      ctx.log?.warn(
        `Orca gave no chat id for worker ${id}; wakes go to its dispatch`,
        "result" in shown ? {} : { error: shown.reason },
      );
    return chat;
  }

  /**
   * Sends a chat a message with `agent send`, which opens no follow-up
   * dispatch and does not re-arm Orca's idle-turn escalation (host.md 6).
   * A failure has `fallback` when a worker's dispatch may still take the
   * text: `agent show` failed, or Orca refused the chat as a terminal agent.
   * @param {Ctx} ctx @param {string} chat @param {string} text
   * @returns {Promise<{ok: true} | (Failure & {fallback?: true})>}
   */
  async function sendToChat(ctx, chat, text) {
    const id = `orca_session_id:${chat}`;
    const shown = await orca(ctx, ["agent", "show", "--id", id, "--json"]);
    if (!("result" in shown)) return { ...notFoundOr(shown), fallback: true };
    const places = shown.result?.places;
    if (Array.isArray(places) && places.length === 0)
      return failure("not_found", `Orca chat ${id} is closed`);
    const sent = await orca(ctx, [
      "agent",
      "send",
      "--id",
      id,
      "--text",
      text,
      "--json",
    ]);
    if ("result" in sent) return { ok: true };
    const failed = failure(sent.code, sent.reason);
    return sent.orca === TERMINAL_AGENT
      ? { ...failed, fallback: true }
      : failed;
  }

  /**
   * Ends a worker that has not settled (host.md 6): with `children: keep`
   * and a live child, abandons it (Orca leaves its processes running) and
   * returns `refused` if Orca refuses; otherwise stops and releases it.
   * @param {Ctx} ctx @param {SessionRef} ref @param {"keep" | "stop"} children
   * @returns {Promise<{ok: true, abandoned?: true} | Failure>}
   */
  async function endActive(ctx, ref, children) {
    const dispatch = ["--dispatch", ref.id, "--json"];
    const run = ref.data?.run;
    const task = ref.data?.task;
    if (children === "keep" && isText(run) && isText(task)) {
      const listed = await workerRows(ctx, ["--run", run]);
      if (!("rows" in listed)) return listed;
      const live = listed.rows.some(
        (r) =>
          r.projection?.parent?.taskId === task &&
          r.projection?.liveness?.verdict === "live",
      );
      if (live) {
        const abandoned = await orca(ctx, [
          "orchestration",
          "worker-abandon",
          ...dispatch,
        ]);
        if ("result" in abandoned) return { ok: true, abandoned: true };
        if (abandoned.orca === "dispatch_not_found")
          return notFoundOr(abandoned);
        if (!abandoned.orca) return abandoned;
        return failure(
          "refused",
          `worker ${ref.id} has live child workers and Orca refused to abandon it: ${abandoned.reason}`,
        );
      }
    }
    for (const step of ["worker-stop", "worker-release"]) {
      const done = await orca(ctx, ["orchestration", step, ...dispatch]);
      if (!("result" in done)) return notFoundOr(done);
    }
    return { ok: true };
  }

  return {
    describe: {
      id: "host-orca",
      name: "Orca",
      interface: "host",
      protocol: 1,
      version: "0.1.0",
      capabilities: {
        spawn: "cli",
        wake: "live",
        completion_push: true,
        focus: "workspace",
        start_options: START_OPTIONS,
        runtime_launch: "agent",
        runtimes: [...RUNTIMES],
      },
      timeouts: { spawn: 120000 },
      max_concurrency: 4,
    },

    /** @param {any} params */
    async init(params) {
      const config = isObject(params?.config) ? params.config : {};
      bin = isText(config.orca_bin) ? config.orca_bin : DEFAULT_BIN;
      agents = isStringMap(config.agents)
        ? { ...DEFAULT_AGENTS, ...config.agents }
        : { ...DEFAULT_AGENTS };
      return { ok: true };
    },

    /**
     * Starts an Orca worker from the coordinator `parent` (host.md 6): a new
     * worktree first when asked, then the folder files, then `worker-start`
     * with the prompt as the spec on stdin.
     * @param {any} params @param {Ctx} ctx
     * @returns {Promise<any>}
     */
    async spawn(params, ctx) {
      const bad = checkSpawn(params);
      if (bad) return bad;
      const { placement, runtime, parent } = params;
      // Orca's worker-start needs a coordinator. A session the user starts has
      // none, so it opens as an agent of its own.
      const alone = !parent && params.role !== "orchestrator";
      if (parent && !isText(parent.data?.handle))
        return invalid(
          "parent must carry its Orca handle in data.handle",
          "/parent/data/handle",
        );
      const agent = runtime.agent ?? agents[runtime.name];
      if (!isText(agent))
        return invalid(
          `no Orca agent for runtime ${runtime.name}`,
          "/runtime/agent",
        );
      /** @type {FolderFile[]} */
      const files = params.folder_files ?? [];
      const seg = folderFileSegments(files, paths);
      if (!("segments" in seg)) return seg;

      /** @type {string} */
      let folder;
      let leftBehind = "";
      /** @type {string | undefined} */
      let baseUsed;
      if (placement.kind === "new_worktree") {
        const badPlace = checkNewWorktree(placement, paths);
        if (badPlace) return badPlace;
        const made = await newWorktree(ctx, placement, params.name);
        if (!("path" in made)) return made;
        folder = made.path;
        baseUsed = made.base;
        leftBehind = ` (worktree ${folder} and branch ${placement.branch} were left in place)`;
      } else if (placement.kind === "folder" || placement.kind === "worktree") {
        if (!isText(placement.path) || !paths.isAbsolute(placement.path))
          return invalid("placement.path must be absolute", "/placement/path");
        folder = placement.path;
      } else {
        return invalid("unknown placement kind", "/placement/kind");
      }

      if (files.length > 0) {
        /** @type {Failure | null} */
        let wrote;
        try {
          wrote = await writeFolderFiles(folder, files, seg.segments);
        } catch (err) {
          wrote = failure(
            "unavailable",
            `could not write folder files in ${folder}: ${errorText(err)}`,
          );
        }
        if (wrote)
          return {
            ...wrote,
            reason: `${wrote.reason}${leftBehind}`.slice(0, MAX_REASON),
          };
        if (placement.kind !== "folder")
          await exclude(ctx, folder, seg.segments);
      }

      // Orca starts workers only in folders it knows. The orchestrator's
      // folder is one Plexus made, so make Orca know it (idempotent).
      if (params.role === "orchestrator" && placement.kind === "folder") {
        const added = await addFolder(ctx, folder);
        if (!("result" in added)) return failure(added.code, added.reason);
      }

      if (alone) return launch(ctx, params, agent, folder, leftBehind);

      // Orca needs a sender for `worker-start`, and the plugin runs without the
      // ORCA_ variables that name one. The orchestrator has no coordinator, and
      // Orca refuses a chat named as the sender (one the user opened, then made
      // the orchestrator), so open a terminal in the folder to start from.
      /** @type {string | undefined} */
      let coordinator;
      if (!parent || parent.data.handle.startsWith(CHAT_PREFIX)) {
        const made = await startIn(ctx, folder, placement.kind, () =>
          orca(ctx, [
            "terminal",
            "create",
            "--worktree",
            `path:${folder}`,
            "--title",
            "Plexus coordinator",
            "--json",
          ]),
        );
        if (!("result" in made))
          return failure(made.code, `${made.reason}${leftBehind}`);
        coordinator = made.result?.terminal?.handle;
        if (!isText(coordinator))
          return failure(
            "unavailable",
            `${bin} terminal create gave no terminal handle${leftBehind}`,
          );
      }
      const from = coordinator ?? parent.data.handle;

      const started = await startIn(ctx, folder, placement.kind, () =>
        orca(
          ctx,
          [
            "orchestration",
            "worker-start",
            "--spec-file",
            "-",
            "--worktree",
            `path:${folder}`,
            "--agent",
            agent,
            "--model",
            runtime.model,
            "--task-title",
            isText(params.title) ? params.title : params.name,
            "--display-name",
            params.name,
            ...(params.keep_open ? ["--keep-open"] : []),
            ...(isText(from) ? ["--from", from] : []),
            "--json",
          ],
          { stdin: params.prompt, env: sessionEnv(params.env, env, os) },
        ),
      );
      if (!("result" in started)) {
        if (coordinator) await closeTerminal(ctx, coordinator);
        return failure(started.code, `${started.reason}${leftBehind}`);
      }
      const r = started.result ?? {};
      if (!isText(r.dispatchId)) {
        if (coordinator) await closeTerminal(ctx, coordinator);
        return failure(
          "unavailable",
          `${bin} worker-start gave no dispatch id${leftBehind}`,
        );
      }
      /** @type {Record<string, string>} */
      const data = {};
      if (isText(r.runId)) data.run = r.runId;
      if (isText(r.taskId)) data.task = r.taskId;
      if (!parent) data.root = "1";
      data.from = from;
      if (coordinator) data.coordinator = coordinator;
      if (isText(r.terminal)) data.handle = r.terminal;
      if (baseUsed) data.base = baseUsed;
      if (r.mode === "structured") {
        const chat = await chatOfDispatch(ctx, r.dispatchId);
        if (chat) data.chat = chat;
      }
      /** @type {SessionRef} */
      const ref = { host: HOST, id: r.dispatchId, name: params.name };
      if (placement.kind === "new_worktree")
        ref.worktree = workspacePath(r.workspace) ?? folder;
      ref.data = data;
      if (params.takeover_of) {
        const run = await moveRun(ctx, params.takeover_of, data.handle);
        if (run) data.run = run;
      }
      return { ok: true, ref };
    },

    /**
     * Wakes a session with one status message (host.md 2.2, 6). A chat is
     * sent the text as a chat message: Orca refuses mail that names a chat
     * as its sender. Otherwise an Orca worker is checked first: `send` to an
     * exited dispatch would reopen it. A terminal the user opened is
     * addressed by its Orca handle, and named as the sender too, so Orca
     * does not guess a pane (SCR-065).
     * @param {any} params @param {Ctx} ctx
     * @returns {Promise<any>}
     */
    async send(params, ctx) {
      if (!isObject(params)) return invalid("params must be an object");
      if (!isRef(params.ref))
        return invalid("ref must be a session ref", "/ref");
      if (typeof params.text !== "string")
        return invalid("text must be a string", "/text");
      /** @type {SessionRef} */
      const ref = params.ref;
      const data = ref.data ?? {};
      /** @type {string} */
      let to;
      let from = data.from;
      if (isUserSession(ref)) {
        if (!isText(data.handle))
          return invalid("ref.data.handle must be an Orca handle", "/ref/data");
        if (data.kind === "chat") {
          const { fallback: _, ...sent } = /** @type {any} */ (
            await sendToChat(
              ctx,
              data.handle.replace(CHAT_PREFIX, ""),
              params.text,
            )
          );
          return sent;
        }
        to = data.handle;
        from = data.handle;
      } else {
        if (isText(data.chat)) {
          const woke = await sendToChat(ctx, data.chat, params.text);
          if (!("fallback" in woke)) return woke;
        }
        const current = await currentDispatch(ctx, ref.id);
        if (!("shown" in current)) return current;
        if (current.shown.liveness === "exited")
          return failure("not_found", `Orca worker ${ref.id} has exited`);
        to = `dispatch:${current.id}`;
      }
      const sent = await orca(ctx, [
        "orchestration",
        "send",
        "--to",
        to,
        "--type",
        "status",
        "--subject",
        SUBJECT,
        "--body",
        params.text,
        ...(isText(data.run) ? ["--run", data.run] : []),
        ...(isText(from) ? ["--from", from] : []),
        "--json",
      ]);
      if (!("result" in sent)) return notFoundOr(sent);
      return { ok: true };
    },

    /**
     * Opens the session in Orca, as near as Orca lets a command get: a
     * terminal's own tab; else the worktree; else Orca's window. Orca has no
     * command that selects a chat's tab, nor one that opens a folder
     * workspace, so those come with a hint. Each step that fails gives way
     * to the next; it fails only when Orca shows nothing at all.
     * @param {any} params @param {Ctx} ctx
     * @returns {Promise<any>}
     */
    async focus(params, ctx) {
      if (!isObject(params)) return invalid("params must be an object");
      if (!isRef(params.ref))
        return invalid("ref must be a session ref", "/ref");
      /** @type {SessionRef} */
      const ref = params.ref;
      const window = () => orca(ctx, ["window", "focus", "main", "--json"]);
      const handle = ref.data?.handle;
      if (isText(handle) && handle.startsWith(TERMINAL_HANDLE)) {
        const shown = await orca(ctx, [
          "terminal",
          "switch",
          "--terminal",
          handle,
          "--json",
        ]);
        // `navigated: false`: no Orca window confirmed the switch.
        if ("result" in shown && shown.result?.focus?.navigated !== false) {
          await window();
          return { ok: true, focused: "session", ...raise };
        }
      }
      const where = ref.worktree;
      const opened = isText(where)
        ? await orca(ctx, [
            "worktree",
            "activate",
            "--worktree",
            `path:${where}`,
            "--json",
          ])
        : null;
      const front = await window();
      if (!("result" in front)) return failure("unavailable", front.reason);
      const tab = `the tab "${ref.name}"`.slice(0, 160);
      if (opened && "result" in opened)
        return {
          ok: true,
          focused: "workspace",
          hint: `Open ${tab}.`,
          ...raise,
        };
      return {
        ok: true,
        focused: "host",
        hint: isText(where)
          ? `Open the workspace ${paths.basename(where)}, then ${tab}.`
          : `Open ${tab}.`,
        ...raise,
      };
    },

    /**
     * Ends an Orca worker this plugin started (host.md 2.3, 6), then removes
     * its worktree with Orca when asked. A session the user opened, or a
     * worker no spawn of this plugin returned, is refused with no command.
     * @param {any} params @param {Ctx} ctx
     * @returns {Promise<any>}
     */
    async release(params, ctx) {
      if (!isObject(params)) return invalid("params must be an object");
      if (!isRef(params.ref))
        return invalid("ref must be a session ref", "/ref");
      if (!["keep", "stop"].includes(params.children))
        return invalid("children must be keep or stop", "/children");
      if (!["keep", "remove"].includes(params.worktree))
        return invalid("worktree must be keep or remove", "/worktree");
      /** @type {SessionRef} */
      const ref = params.ref;
      if (ref.data?.launched === "1") {
        // Orca closes a terminal, but has no command that closes a chat.
        if (ref.data.kind !== "terminal")
          return failure(
            "unsupported",
            `Orca cannot close a chat from here; close the tab "${ref.name}"`,
          );
        const closed = await orca(ctx, [
          "terminal",
          "close",
          "--terminal",
          ref.id,
          "--tab",
          "--json",
        ]);
        if (!("result" in closed))
          return failure(
            closed.orca === "terminal_handle_stale" ? "not_found" : closed.code,
            closed.reason,
          );
        return params.worktree === "remove" && isText(ref.worktree)
          ? removeWorktree(ctx, ref)
          : { ok: true };
      }
      if (isUserSession(ref))
        return failure(
          "refused",
          `session ${ref.id} was opened in Orca by the user; close it in Orca`,
        );
      const current = await currentDispatch(ctx, ref.id);
      if (!("shown" in current)) return current;
      const w = current.shown;
      const head = { ...ref, id: current.id };
      const released =
        w.liveness === "exited" && w.terminalState === "released";
      if (!released) {
        if (!isSpawned(ref))
          return failure(
            "refused",
            `Orca worker ${ref.id} was not started by Plexus; close it in Orca`,
          );
        if (SETTLED.includes(w.state)) {
          const done = await orca(ctx, [
            "orchestration",
            "worker-release",
            "--dispatch",
            head.id,
            "--json",
          ]);
          if (!("result" in done)) return notFoundOr(done);
        } else {
          const ended = await endActive(ctx, head, params.children);
          if (!ended.ok) return ended;
          // Abandoned with live children: its worktree is still in use.
          if ("abandoned" in ended) return { ok: true };
        }
      }
      // Before the worktree goes: its shell may be in there, and Windows does
      // not remove a folder in use.
      if (isSpawned(ref) && isText(ref.data?.coordinator))
        await closeTerminal(ctx, ref.data.coordinator);
      if (
        params.worktree === "remove" &&
        isSpawned(ref) &&
        isText(ref.worktree)
      ) {
        const removed = await removeWorktree(ctx, ref);
        if (!removed.ok) return removed;
      }
      return { ok: true };
    },

    /**
     * Every worker Orca lists, page by page (host.md 6).
     * @param {any} _params @param {Ctx} ctx
     * @returns {Promise<any>}
     */
    async list(_params, ctx) {
      const listed = await workerRows(ctx);
      if (!("rows" in listed)) return listed;
      const agents = await agentRows(ctx);
      const openChats = new Set(
        agents.filter((a) => a.ref.data?.kind === "chat").map((a) => a.ref.id),
      );
      /** @type {{ref: SessionRef, liveness: Liveness}[]} */
      const sessions = [];
      const seen = new Set();
      for (const row of listed.rows) {
        if (isSuperseded(row)) continue;
        const ref = rowRef(row);
        if (ref && !seen.has(ref.id)) {
          seen.add(ref.id);
          sessions.push({ ref, liveness: rowLiveness(row, openChats) });
        }
      }
      for (const s of agents) {
        if (seen.has(s.ref.id)) continue;
        seen.add(s.ref.id);
        sessions.push(s);
      }
      return { ok: true, sessions };
    },

    /**
     * The spawned worker whose terminal handle is the caller's, else the
     * caller's Orca chat session, else its terminal (host.md 6). With
     * `takeover_of`, the previous holder's Orca run moves to the caller.
     * @param {any} params @param {Ctx} [ctx]
     * @returns {Promise<any>}
     */
    async whoami(params, ctx) {
      if (!isObject(params)) return invalid("params must be an object");
      if (!isStringMap(params.env))
        return invalid("env must map names to strings", "/env");
      if (params.pids !== undefined && !Array.isArray(params.pids))
        return invalid("pids must be a list of integers", "/pids");
      const chat = params.env.ORCA_AGENT_SESSION_ID;
      const terminal = params.env.ORCA_TERMINAL_HANDLE;
      /** @type {SessionRef | null} */
      let ref = null;
      if (isText(terminal) && ctx) {
        const listed = await workerRows(ctx);
        const match =
          "rows" in listed
            ? listed.rows.find(
                (r) => !isSuperseded(r) && r.agentTerminalHandle === terminal,
              )
            : undefined;
        if (match) ref = rowRef(match);
      }
      if (!ref && isText(chat)) ref = userRef("chat", chat);
      else if (!ref && isText(terminal)) ref = userRef("terminal", terminal);
      if (!ref)
        return failure("not_found", "the caller is not in an Orca session");
      if (isRef(params.takeover_of) && ref.data) {
        const run = await moveRun(ctx, params.takeover_of, ref.data.handle);
        if (run) ref.data.run = run;
      }
      return { ok: true, ref };
    },
  };
}

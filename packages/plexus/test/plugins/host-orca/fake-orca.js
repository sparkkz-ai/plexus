// A fake `orca` for the HO-2 smoke script tests. It keeps its state under
// $HOME (USERPROFILE on Windows), in fake-orca/: state.json (the workers it
// knows, one of them another user's), calls.jsonl (every argv, with the
// ORCA_ variables it saw), received.jsonl (every `send`), specs.jsonl (every
// worker spec) and mode.json: {"rejectStart": true}, {"ignoreSend": true},
// {"failStop": n}, {"rmFail": n}, {"exitedMs": n}, {"hangFirstList": true},
// {"followUp": true} (every dispatch counts as settled: a send makes a new
// dispatch on the same terminal, as real Orca does for a worker that reported
// done, and the original is handed on: `handedOnTo`, `ownerDispatchId`). A
// dispatch whose state is succeeded or failed forks the same way; an unsettled
// one takes the message in place. `worker-release` on a superseded dispatch
// answers `ownership_transferred` and does nothing. {"chat": true} runs new
// workers as chats, as real Orca does with the Chat setting: `worker-start`
// answers `mode: structured`, `worker-show --full` and `worker-list` carry the
// chat's incarnation, and `agent show` and `agent send` take its Orca session
// id (`agent send` records to received.jsonl and opens no dispatch).
// {"terminalAgent": true} with it makes `agent send` refuse the chat as a
// terminal agent, sending nothing.
// Worktrees are real git worktrees, made with the git on PATH. Like Orca, it
// refuses `--from` when an ORCA_ variable is set, and it knows no force.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const OWN = path.join(os.homedir(), "fake-orca");
const STATE = path.join(OWN, "state.json");
const PAGE = 2;
const FOREIGN = "ctx_foreign000001";

/** @param {string} file @param {any} fallback */
function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

/** @param {string} name @param {unknown} value */
function append(name, value) {
  fs.mkdirSync(OWN, { recursive: true });
  fs.appendFileSync(path.join(OWN, name), `${JSON.stringify(value)}\n`);
}

const mode = readJson(path.join(OWN, "mode.json"), {});

function load() {
  return readJson(STATE, {
    n: 0,
    counters: {},
    worktrees: {},
    workers: {
      [FOREIGN]: {
        dispatchId: FOREIGN,
        runId: "run_foreign",
        taskId: "task_foreign",
        terminal: "structworker_foreign",
        workspace: "941e7e62::/u/secret-work",
        name: "secret work",
        startedAt: 0,
        state: "ready",
        released: false,
        exited: false,
      },
    },
  });
}

/** @param {any} state */
function save(state) {
  fs.mkdirSync(OWN, { recursive: true });
  fs.writeFileSync(STATE, JSON.stringify(state));
}

/** @param {any} result */
function ok(result) {
  process.stdout.write(`${JSON.stringify({ ok: true, result })}\n`);
  process.exit(0);
}

/** @param {string} code @param {string} message */
function fail(code, message) {
  process.stdout.write(
    `${JSON.stringify({ ok: false, error: { code, message } })}\n`,
  );
  process.exit(1);
}

const argv = process.argv.slice(2);
append("calls.jsonl", {
  argv,
  orcaEnv: Object.keys(process.env).filter((k) =>
    k.toUpperCase().startsWith("ORCA_"),
  ),
});

/** @param {string} flag */
const get = (flag) => {
  const i = argv.indexOf(flag);
  return i < 0 ? undefined : argv[i + 1];
};

if (argv.includes("--force") || argv.includes("--delete-branch"))
  fail("unknown_option", "this fake orca has no force and no delete-branch");
if (
  argv.includes("--from") &&
  Object.keys(process.env).some((k) => k.toUpperCase().startsWith("ORCA_"))
)
  fail("consumer_fenced", "ORCA_ variables name another session");

/** @param {any} state @param {string} name a counter that fails while it has uses left */
function failing(state, name) {
  const left = state.counters[name] ?? mode[name] ?? 0;
  state.counters[name] = Math.max(0, left - 1);
  return left > 0;
}

/**
 * A start or a wake begins a turn, which ends once a `worker-list` has shown
 * it. A turn of a fixed time could end before a slow computer listed it.
 * @param {any} w
 */
const activity = (w) => (w.inTurn ? "working" : "idle");

/** @param {any} w */
const live = (w) =>
  !w.exited &&
  !(mode.exitedMs && w.startedAt && Date.now() < w.startedAt + mode.exitedMs);

/** @param {any} w */
const terminalState = (w) =>
  w.released ? "released" : w.exited ? "retained" : "active";

/** @param {any} w */
function row(w) {
  return {
    dispatchId: w.dispatchId,
    runId: w.runId,
    taskId: w.taskId,
    agentTerminalHandle: w.terminal,
    state: w.state,
    terminalState: terminalState(w),
    resource: {
      originDispatchId: w.origin ?? w.dispatchId,
      ownerDispatchId: w.handedOnTo ?? w.dispatchId,
      ...(w.chat ? { endpointIncarnation: `structured:${w.chat}` } : {}),
    },
    projection: {
      dispatchId: w.dispatchId,
      liveness: { verdict: live(w) ? "live" : "exited" },
      stage: { activity: activity(w) === "working" ? "working" : "done" },
      parent: { taskId: "task_parent" },
    },
  };
}

/** @param {any} state @param {string | undefined} id */
function worker(state, id) {
  const w = id ? state.workers[id] : undefined;
  if (!w) fail("dispatch_not_found", `no dispatch ${id}`);
  return w;
}

/** The newest dispatch of a chat, or undefined. @param {any} state @param {string | undefined} id */
function chatWorker(state, id) {
  const chat = (id ?? "").replace(/^orca_session_id:/, "");
  return Object.values(state.workers).find(
    (/** @type {any} */ w) => w.chat === chat && !w.handedOnTo,
  );
}

const state = load();
const [a, b] = argv;

if (a === "worktree" && b === "create") {
  const repo = (get("--repo") ?? "").replace(/^path:/, "");
  const dir = path.join(OWN, "workspaces", get("--name") ?? "x");
  const base = get("--base-branch");
  try {
    execFileSync(
      "git",
      [
        "-C",
        repo,
        "worktree",
        "add",
        "-b",
        get("--branch") ?? "x",
        dir,
        ...(base ? [base] : []),
      ],
      { stdio: "ignore" },
    );
  } catch (err) {
    fail("worktree_failed", String(/** @type {Error} */ (err).message));
  }
  state.worktrees[fs.realpathSync.native(dir)] = repo;
  save(state);
  ok({ worktree: { path: fs.realpathSync.native(dir) } });
} else if (a === "worktree" && b === "rm") {
  const given = (get("--worktree") ?? "").replace(/^path:/, "");
  let dir = given;
  try {
    // Git reports forward slashes and Windows may give a short name.
    dir = fs.realpathSync.native(given);
  } catch {
    // already gone: keep the path as given
  }
  const repo = state.worktrees[dir];
  if (!repo) fail("worktree_not_found", `no worktree ${dir} made here`);
  const busy = failing(state, "rmFail");
  save(state);
  if (busy) fail("worktree_busy", "a process still holds the folder");
  try {
    execFileSync("git", ["-C", repo, "worktree", "remove", dir], {
      stdio: "ignore",
    });
  } catch {
    fail("worktree_dirty", "git refused to remove the worktree");
  }
  ok({ removed: true });
} else if (a === "orchestration" && b === "worker-start") {
  if (!get("--from")) fail("no_coordinator", "worker-start needs --from");
  if (get("--from")?.startsWith("orca_session_id:"))
    fail("session_caller_chat_not_declarable", "a chat is not named by --from");
  if (mode.rejectStart) fail("start_refused", "Orca would not start the agent");
  let spec = "";
  try {
    spec = fs.readFileSync(0, "utf8");
  } catch {
    // no stdin
  }
  append("specs.jsonl", { spec, from: get("--from"), model: get("--model") });
  state.n += 1;
  const id = `ctx_smoke${String(state.n).padStart(6, "0")}`;
  const folder = (get("--worktree") ?? "").replace(/^path:/, "");
  state.workers[id] = {
    dispatchId: id,
    runId: "run_smoke",
    taskId: `task_smoke${state.n}`,
    terminal: `structworker_smoke${state.n}`,
    workspace: `941e7e62::${folder}`,
    name: get("--display-name"),
    startedAt: Date.now(),
    inTurn: true,
    state: "ready",
    released: false,
    exited: false,
    ...(mode.chat ? { chat: `chat-smoke${state.n}` } : {}),
  };
  save(state);
  const w = state.workers[id];
  ok({
    dispatchId: id,
    taskId: w.taskId,
    runId: w.runId,
    state: "ready",
    ...(mode.chat ? { mode: "structured" } : {}),
    terminal: w.terminal,
    workspace: w.workspace,
  });
} else if (a === "orchestration" && b === "worker-show") {
  const w = worker(state, get("--dispatch"));
  ok({
    dispatchId: w.dispatchId,
    state: w.state,
    liveness: live(w) ? "live" : "exited",
    activity: activity(w),
    terminalState: terminalState(w),
    handedOnTo: w.handedOnTo ?? null,
    ...(argv.includes("--full") && w.chat
      ? { dispatch: { processIncarnation: `structured:${w.chat}` } }
      : {}),
  });
} else if (a === "agent" && b === "show") {
  const w = chatWorker(state, get("--id"));
  ok({
    places:
      w && live(w) && !w.released ? [{ kind: "chat", state: "done" }] : [],
  });
} else if (a === "agent" && b === "send") {
  const w = chatWorker(state, get("--id"));
  if (!w) fail("agent_not_found", `no chat ${get("--id")}`);
  if (mode.terminalAgent)
    fail("agent_terminal_unsupported", "message it with orchestration send");
  append("received.jsonl", { to: get("--id"), body: get("--text") });
  w.inTurn = true;
  save(state);
  ok({
    status: "accepted",
    receipt: {
      kind: "chat",
      requestId: `req_${w.chat}`,
      delivery: "admitted_submitted",
    },
  });
} else if (a === "orchestration" && b === "worker-list") {
  if (mode.hangFirstList && !state.counters.hung) {
    state.counters.hung = 1;
    save(state);
    setTimeout(() => {}, 60000);
  } else {
    const run = get("--run");
    const found = Object.values(state.workers).filter(
      (w) => !run || w.runId === run,
    );
    const from = Number(get("--cursor") ?? 0);
    const next = from + PAGE;
    const shown = found.slice(from, next);
    const workers = shown.map(row);
    for (const w of shown) if (live(w)) w.inTurn = false;
    save(state);
    ok({
      workers,
      page: { nextCursor: next < found.length ? String(next) : null },
    });
  }
} else if (a === "orchestration" && b === "send") {
  const to = get("--to") ?? "";
  const w = worker(state, to.replace(/^dispatch:/, ""));
  append("received.jsonl", {
    to,
    body: get("--body"),
    from: get("--from"),
    run: get("--run"),
  });
  const settled = mode.followUp || ["succeeded", "failed"].includes(w.state);
  if (settled && !mode.ignoreSend) {
    state.n += 1;
    const id = `ctx_smoke${String(state.n).padStart(6, "0")}`;
    state.workers[id] = {
      ...w,
      origin: w.origin ?? w.dispatchId,
      handedOnTo: undefined,
      dispatchId: id,
      taskId: `task_smoke${state.n}`,
      startedAt: 0,
      inTurn: true,
    };
    w.terminal = null;
    w.handedOnTo = id;
    append("followups.jsonl", { id, of: w.dispatchId });
  } else if (!mode.ignoreSend) w.inTurn = true;
  save(state);
  ok({ delivery: settled ? "follow_up" : "queued" });
} else if (a === "orchestration" && b === "worker-stop") {
  const w = worker(state, get("--dispatch"));
  const refuse = failing(state, "failStop");
  if (!refuse) {
    w.exited = true;
    w.state = "stopped";
  }
  save(state);
  if (refuse) fail("stop_failed", "Orca could not close the terminal");
  ok({ dispatchId: w.dispatchId, state: "stopped" });
} else if (a === "orchestration" && b === "worker-release") {
  const w = worker(state, get("--dispatch"));
  if (w.handedOnTo)
    ok({
      dispatchId: w.dispatchId,
      state: "retained",
      reason: "ownership_transferred",
      processAction: "none",
    });
  for (const other of Object.values(state.workers))
    if ((other.origin ?? other.dispatchId) === (w.origin ?? w.dispatchId)) {
      other.exited = true;
      other.released = true;
    }
  save(state);
  ok({ dispatchId: w.dispatchId, state: "released" });
} else {
  fail("unknown_command", argv.join(" "));
}

// HO-1b: host-orca send, release with the children rules, and takeover
// (plugin/host.md 2.2, 2.3, 4, 6; spike SP-2 4.5 to 4.7), with
// an injected exec and environment.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createPlugin } from "../../../plugins/host-orca/src/plugin.js";

const HANDLE = "structworker_4e2c9a17-6b0d-4c1e-9f3a-2b7c8d9e0f11";
const WORKER = Object.freeze({
  host: "orca",
  id: "ctx_9f13",
  name: "node22-3",
  data: {
    run: "run_77",
    task: "task_3c1a",
    from: HANDLE,
    handle: "structworker_b81d",
  },
});
const CHAT = Object.freeze({
  host: "orca",
  id: "4e2c",
  name: "4e2c",
  data: { kind: "chat", handle: "orca_session_id:4e2c" },
});
const TEXT = "Plexus: 2 new messages. Run `plexus mail read`.";

/**
 * A ctx whose exec answers each call with the first unused answer whose
 * `match` (a joined argv prefix) the call starts with, and records calls.
 * @param {{match: string, exit?: number, stdout?: any, stderr?: string}[]} answers
 */
function fakeCtx(answers) {
  /** @type {{argv: string[], options: any}[]} */
  const calls = [];
  /** @type {string[]} */
  const warnings = [];
  const left = [...answers];
  return {
    calls,
    warnings,
    log: {
      info() {},
      warn(/** @type {string} */ m) {
        warnings.push(m);
      },
      error() {},
    },
    /** @param {string[]} argv @param {any} [options] */
    async exec(argv, options) {
      calls.push({ argv, options });
      const line = argv.join(" ");
      const i = left.findIndex((a) => line.startsWith(a.match));
      if (i < 0) throw new Error(`unexpected command ${line}`);
      const [a] = left.splice(i, 1);
      return {
        exit: a.exit ?? 0,
        stdout:
          typeof a.stdout === "string"
            ? a.stdout
            : JSON.stringify(a.stdout ?? {}),
        stderr: a.stderr ?? "",
      };
    },
  };
}

/** @param {any} [over] */
async function plugin(over = {}) {
  const p = createPlugin({ env: {}, ...over });
  await p.init({ config: {} });
  return p;
}

/** @param {any} result */
const ok = (result) => ({ ok: true, result });
/** @param {string} code */
const orcaError = (code) => ({
  exit: 1,
  stdout: { ok: false, error: { code, message: `${code} from Orca` } },
});

/** @param {string} id @param {any} [over] */
const show = (id, over = {}) => ({
  match: `orca orchestration worker-show --dispatch ${id} --json`,
  stdout: ok({
    dispatchId: id,
    state: "ready",
    liveness: "live",
    activity: "idle",
    terminalState: "active",
    ...over,
  }),
});

/**
 * One `worker-list --full` row.
 * @param {string} id @param {string | null} parent @param {"live" | "exited"} verdict
 */
const row = (id, parent, verdict) => ({
  dispatchId: id,
  taskId: `task_${id}`,
  runId: "run_77",
  projection: {
    dispatchId: id,
    parent: parent ? { taskId: parent } : null,
    stage: { activity: verdict === "live" ? "working" : "unknown" },
    liveness: { verdict },
  },
});

/** @param {{argv: string[]}[]} calls */
const lines = (calls) => calls.map((c) => c.argv.join(" "));

/** @param {{argv: string[]}[]} calls */
const stopped = (calls) =>
  calls.some((c) => c.argv.some((a) => a === "stop" || a.endsWith("-stop")));

/** @param {any} [over] */
function spawnParams(over = {}) {
  return {
    session: "01KCC00000000000000000000S5",
    role: "job_orchestrator",
    name: "node21",
    prompt: "Run `plexus role job_orchestrator`.",
    placement: { kind: "folder", path: "/w/app-node21" },
    runtime: { name: "claude-code", agent: "claude", model: "sonnet" },
    env: { PLEXUS_TOKEN: "pxa_token_5" },
    keep_open: false,
    parent: WORKER,
    takeover_of: {
      host: "orca",
      id: "ctx_0a1b",
      name: "node21",
      data: { run: "run_41", task: "task_0a1b", from: HANDLE },
    },
    ...over,
  };
}

const RECEIPT = ok({
  dispatchId: "ctx_c4d5",
  taskId: "task_c4d5",
  runId: "run_77",
  terminal: "structworker_d3e4",
});

test("plan:HO-1b-1 send checks the worker first, then sends the text as a status message", async () => {
  const p = await plugin({ env: { PATH: "/bin", ORCA_TERMINAL_HANDLE: "t" } });
  const ctx = fakeCtx([
    show("ctx_9f13"),
    {
      match: "orca orchestration send",
      stdout: ok({ messageId: "msg_35ed" }),
    },
  ]);
  assert.deepEqual(await p.send({ ref: WORKER, text: TEXT }, ctx), {
    ok: true,
  });
  assert.deepEqual(
    ctx.calls.map((c) => c.argv),
    [
      [
        "orca",
        "orchestration",
        "worker-show",
        "--dispatch",
        "ctx_9f13",
        "--json",
      ],
      [
        "orca",
        "orchestration",
        "send",
        "--to",
        "dispatch:ctx_9f13",
        "--type",
        "status",
        "--subject",
        "Plexus",
        "--body",
        TEXT,
        "--run",
        "run_77",
        "--from",
        HANDLE,
        "--json",
      ],
    ],
  );
  for (const c of ctx.calls) {
    assert.ok("ORCA_TERMINAL_HANDLE" in c.options.env);
    assert.equal(c.options.env.ORCA_TERMINAL_HANDLE, undefined);
  }
});

test("plan:HO-1b-2 send to an exited worker is not_found and sends nothing", async () => {
  const p = await plugin();
  const ctx = fakeCtx([
    show("ctx_9f13", {
      state: "succeeded",
      liveness: "exited",
      terminalState: "released",
    }),
  ]);
  const r = await p.send({ ref: WORKER, text: TEXT }, ctx);
  assert.equal(r.code, "not_found");
  assert.equal(ctx.calls.length, 1);
});

test("plan:HO-1b-3 Orca's dispatch_not_found is not_found; other Orca errors are unavailable", async () => {
  const p = await plugin();
  const unknown = fakeCtx([
    {
      match: "orca orchestration worker-show",
      ...orcaError("dispatch_not_found"),
    },
  ]);
  assert.equal(
    (await p.send({ ref: WORKER, text: TEXT }, unknown)).code,
    "not_found",
  );
  const gone = fakeCtx([
    show("ctx_9f13"),
    { match: "orca orchestration send", ...orcaError("dispatch_not_found") },
  ]);
  assert.equal(
    (await p.send({ ref: WORKER, text: TEXT }, gone)).code,
    "not_found",
  );
  const down = fakeCtx([
    { match: "orca", exit: 1, stderr: "Orca is not running" },
  ]);
  assert.equal(
    (await p.send({ ref: WORKER, text: TEXT }, down)).code,
    "unavailable",
  );
});

test("plan:HO-1b-4 send to a session the user opened goes to its chat or terminal with no worker-show", async () => {
  const p = await plugin();
  const ctx = fakeCtx([
    { match: "orca agent show", stdout: ok({ kind: "chat", places: [{}] }) },
    { match: "orca agent send", stdout: ok({ status: "accepted" }) },
    { match: "orca orchestration send", stdout: ok({ messageId: "m2" }) },
  ]);
  assert.equal((await p.send({ ref: CHAT, text: TEXT }, ctx)).ok, true);
  const terminal = {
    host: "orca",
    id: "term_f7fe",
    name: "term_f7fe",
    data: { kind: "terminal", handle: "term_f7fe", run: "run_41" },
  };
  assert.equal((await p.send({ ref: terminal, text: TEXT }, ctx)).ok, true);
  assert.deepEqual(lines(ctx.calls), [
    "orca agent show --id orca_session_id:4e2c --json",
    `orca agent send --id orca_session_id:4e2c --text ${TEXT} --json`,
    `orca orchestration send --to term_f7fe --type status --subject Plexus --body ${TEXT} --run run_41 --from term_f7fe --json`,
  ]);
});

test("plan:HO-1b-5 release of a settled worker releases it without a stop", async () => {
  const p = await plugin();
  const ctx = fakeCtx([
    show("ctx_9f13", { state: "succeeded", terminalState: "reclaimable" }),
    {
      match: "orca orchestration worker-release --dispatch ctx_9f13 --json",
      stdout: ok({ state: "released" }),
    },
  ]);
  assert.deepEqual(
    await p.release({ ref: WORKER, children: "keep", worktree: "keep" }, ctx),
    { ok: true },
  );
  assert.equal(ctx.calls.length, 2);
  assert.equal(stopped(ctx.calls), false);
});

test("plan:UI3-2 release of an orchestrator also closes the coordinator terminal the plugin opened for it", async () => {
  const p = await plugin();
  const ref = {
    ...WORKER,
    data: { ...WORKER.data, root: "1", coordinator: "term_c00rd" },
  };
  const ctx = fakeCtx([
    show("ctx_9f13", { state: "succeeded", terminalState: "reclaimable" }),
    {
      match: "orca orchestration worker-release --dispatch ctx_9f13 --json",
      stdout: ok({ state: "released" }),
    },
    {
      match: "orca terminal close --terminal term_c00rd --json",
      stdout: ok({}),
    },
  ]);
  assert.deepEqual(
    await p.release({ ref, children: "keep", worktree: "keep" }, ctx),
    { ok: true },
  );
  assert.ok(ctx.calls.at(-1)?.argv.includes("term_c00rd"));
});

test("plan:HO-1b-6 release with children: keep and no live child stops then releases", async () => {
  const p = await plugin();
  const ctx = fakeCtx([
    show("ctx_9f13", { activity: "working" }),
    {
      match: "orca orchestration worker-list --run run_77 --json --full",
      stdout: ok({
        workers: [
          row("ctx_9f13", null, "live"),
          row("ctx_old", "task_3c1a", "exited"),
          row("ctx_other", "task_other", "live"),
        ],
        page: { nextCursor: null },
      }),
    },
    {
      match: "orca orchestration worker-stop --dispatch ctx_9f13 --json",
      stdout: ok({ state: "stopped" }),
    },
    {
      match: "orca orchestration worker-release --dispatch ctx_9f13 --json",
      stdout: ok({ state: "released" }),
    },
  ]);
  assert.deepEqual(
    await p.release({ ref: WORKER, children: "keep", worktree: "keep" }, ctx),
    { ok: true },
  );
  assert.equal(ctx.calls.length, 4);
});

test("plan:HO-1b-7 release with children: keep and a live child abandons instead of stopping", async () => {
  const p = await plugin();
  const list = {
    match: "orca orchestration worker-list --run run_77 --json --full",
    stdout: ok({
      workers: [row("ctx_child", "task_3c1a", "live")],
      page: { nextCursor: null },
    }),
  };
  const kept = fakeCtx([
    show("ctx_9f13"),
    list,
    {
      match: "orca orchestration worker-abandon --dispatch ctx_9f13 --json",
      stdout: ok({ state: "abandoned" }),
    },
  ]);
  assert.deepEqual(
    await p.release({ ref: WORKER, children: "keep", worktree: "keep" }, kept),
    { ok: true },
  );
  assert.equal(stopped(kept.calls), false);

  const refused = fakeCtx([
    show("ctx_9f13"),
    list,
    {
      match: "orca orchestration worker-abandon",
      ...orcaError("dispatch_inactive"),
    },
  ]);
  const r = await p.release(
    { ref: WORKER, children: "keep", worktree: "remove" },
    refused,
  );
  assert.equal(r.code, "refused");
  assert.equal(refused.calls.length, 3);
  assert.equal(stopped(refused.calls), false);
});

test("plan:HO-1b-8 release with children: stop stops and releases without listing children", async () => {
  const p = await plugin();
  const ctx = fakeCtx([
    show("ctx_9f13"),
    {
      match: "orca orchestration worker-stop --dispatch ctx_9f13",
      stdout: ok({ state: "stopped" }),
    },
    {
      match: "orca orchestration worker-release --dispatch ctx_9f13",
      stdout: ok({ state: "already_released" }),
    },
  ]);
  assert.deepEqual(
    await p.release({ ref: WORKER, children: "stop", worktree: "keep" }, ctx),
    { ok: true },
  );
  assert.equal(
    ctx.calls.some((c) => c.argv.includes("worker-list")),
    false,
  );
});

test("plan:HO-1b-9 release of a released worker is ok; worktree: remove uses Orca without --force or --delete-branch", async () => {
  const p = await plugin();
  const released = fakeCtx([
    show("ctx_9f13", { liveness: "exited", terminalState: "released" }),
  ]);
  assert.deepEqual(
    await p.release(
      { ref: WORKER, children: "keep", worktree: "keep" },
      released,
    ),
    { ok: true },
  );
  assert.equal(released.calls.length, 1);

  const ref = { ...WORKER, worktree: "/w/orca-workspaces/app/node22-4" };
  const removed = fakeCtx([
    show("ctx_9f13", { liveness: "exited", terminalState: "released" }),
    {
      match: "orca worktree rm",
      stdout: ok({ removed: true }),
    },
  ]);
  assert.deepEqual(
    await p.release({ ref, children: "keep", worktree: "remove" }, removed),
    { ok: true },
  );
  assert.deepEqual(removed.calls[1].argv, [
    "orca",
    "worktree",
    "rm",
    "--worktree",
    "path:/w/orca-workspaces/app/node22-4",
    "--json",
  ]);

  const failed = fakeCtx([
    show("ctx_9f13", { liveness: "exited", terminalState: "released" }),
    { match: "orca worktree rm", ...orcaError("worktree_dirty") },
  ]);
  const r = await p.release(
    { ref, children: "keep", worktree: "remove" },
    failed,
  );
  assert.equal(r.code, "unavailable");
  assert.match(r.reason, /node22-4/);
});

test("plan:HO-1b-10 release never stops a session Plexus did not start", async () => {
  const p = await plugin();
  const user = fakeCtx([]);
  const r = await p.release(
    { ref: CHAT, children: "keep", worktree: "keep" },
    user,
  );
  assert.equal(r.code, "refused");
  assert.equal(user.calls.length, 0);

  // A worker Orca lists but no spawn of this plugin returned (no data.from).
  const other = fakeCtx([show("ctx_7a21")]);
  const listed = { host: "orca", id: "ctx_7a21", name: "ctx_7a21", data: {} };
  const r2 = await p.release(
    { ref: listed, children: "stop", worktree: "remove" },
    other,
  );
  assert.equal(r2.code, "refused");
  assert.equal(other.calls.length, 1);
});

test("plan:HO-1b-11 release of an unknown worker is not_found", async () => {
  const p = await plugin();
  const ctx = fakeCtx([
    {
      match: "orca orchestration worker-show",
      ...orcaError("dispatch_not_found"),
    },
  ]);
  const r = await p.release(
    { ref: WORKER, children: "keep", worktree: "keep" },
    ctx,
  );
  assert.equal(r.code, "not_found");
});

test("plan:HO-1b-12 bad send and release params are invalid and run nothing", async () => {
  const p = await plugin();
  const ctx = fakeCtx([]);
  assert.equal((await p.send({ ref: WORKER }, ctx)).code, "invalid");
  assert.equal((await p.send({ text: TEXT }, ctx)).code, "invalid");
  assert.equal(
    (await p.release({ ref: WORKER, children: "all", worktree: "keep" }, ctx))
      .code,
    "invalid",
  );
  assert.equal(
    (await p.release({ ref: WORKER, children: "keep", worktree: "x" }, ctx))
      .code,
    "invalid",
  );
  assert.equal(ctx.calls.length, 0);
});

test("iter:TAKE-2 release closes the coordinator terminal before it removes the worktree the terminal is in", async () => {
  const p = await plugin();
  const ctx = fakeCtx([
    {
      match: "orca orchestration worker-show",
      stdout: ok({ liveness: "exited", terminalState: "released" }),
    },
    { match: "orca terminal close --terminal term_c00rd", stdout: ok({}) },
    { match: "orca worktree", stdout: ok({}) },
    { match: "orca worktree", stdout: ok({}) },
  ]);
  const ref = {
    ...WORKER,
    worktree: "/w/orca/app/node22-3",
    data: { ...WORKER.data, from: "term_c00rd", coordinator: "term_c00rd" },
  };
  await p.release({ ref, children: "keep", worktree: "remove" }, ctx);
  const lines = ctx.calls.map((c) => c.argv.join(" "));
  const at = (/** @type {string} */ x) => lines.findIndex((l) => l.includes(x));
  assert.ok(at("terminal close") > 0, lines.join("\n"));
  assert.ok(at("worktree rm") > at("terminal close"), lines.join("\n"));
});

test("plan:HO-1b-13 a takeover spawn moves the old session's run to the new session", async () => {
  const p = await plugin();
  const ctx = fakeCtx([
    { match: "orca orchestration worker-start", stdout: RECEIPT },
    {
      match: "orca orchestration run-use",
      stdout: ok({ runId: "run_41" }),
    },
  ]);
  const r = await p.spawn(spawnParams(), ctx);
  assert.equal(r.ok, true);
  assert.deepEqual(ctx.calls[1].argv, [
    "orca",
    "orchestration",
    "run-use",
    "--id",
    "run_41",
    "--from",
    "structworker_d3e4",
    "--json",
  ]);
  assert.equal(r.ref.data.run, "run_41");
  assert.deepEqual(ctx.warnings, []);
});

test("plan:HO-1b-14 a takeover Orca refuses still returns the ref, with a warning", async () => {
  const p = await plugin();
  const ctx = fakeCtx([
    { match: "orca orchestration worker-start", stdout: RECEIPT },
    {
      match: "orca orchestration run-use",
      ...orcaError("worker_cannot_coordinate_own_run"),
    },
  ]);
  const r = await p.spawn(spawnParams(), ctx);
  assert.equal(r.ok, true);
  assert.equal(r.ref.id, "ctx_c4d5");
  assert.equal(r.ref.data.run, "run_77");
  assert.equal(ctx.warnings.length, 1);
});

test("plan:HO-1b-15 whoami with takeover_of moves the run to the caller's handle", async () => {
  const p = await plugin();
  const ctx = fakeCtx([
    {
      match:
        "orca orchestration run-use --id run_41 --from orca_session_id:4e2c --json",
      stdout: ok({ runId: "run_41" }),
    },
  ]);
  const r = await p.whoami(
    {
      env: { ORCA_AGENT_SESSION_ID: "4e2c" },
      takeover_of: spawnParams().takeover_of,
    },
    ctx,
  );
  assert.deepEqual(r, {
    ok: true,
    ref: {
      host: "orca",
      id: "4e2c",
      name: "4e2c",
      data: { kind: "chat", handle: "orca_session_id:4e2c", run: "run_41" },
    },
  });
  assert.equal(ctx.calls.length, 1);
});

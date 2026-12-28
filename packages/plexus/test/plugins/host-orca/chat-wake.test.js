// CW-1: host-orca wakes a worker that runs as an Orca chat with `agent send`,
// which opens no follow-up dispatch and does not re-arm Orca's idle-turn
// escalation, and falls back to the dispatch for a terminal agent
// (plugin/host.md 6), with an injected exec.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createPlugin } from "../../../plugins/host-orca/src/plugin.js";

const HANDLE = "structworker_4e2c9a17-6b0d-4c1e-9f3a-2b7c8d9e0f11";
const CHAT_ID = "8f07d116-a825-4f16-aac2-8c8b5753342b";
const SESSION = `orca_session_id:${CHAT_ID}`;
const TEXT = "Plexus: 2 new messages. Run `plexus mail read`.";
const WORKER = Object.freeze({
  host: "orca",
  id: "ctx_9f13",
  name: "node22-3",
  data: {
    run: "run_77",
    task: "task_3c1a",
    from: HANDLE,
    handle: "structworker_b81d",
    chat: CHAT_ID,
  },
});
const PARENT = Object.freeze({
  host: "orca",
  id: "4e2c",
  name: "4e2c",
  data: { handle: HANDLE },
});

/**
 * A ctx whose exec answers each call with the first unused answer whose
 * `match` (a joined argv prefix) the call starts with, and records calls.
 * @param {{match: string, exit?: number, stdout?: any}[]} answers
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
        stdout: JSON.stringify(a.stdout ?? { ok: true, result: {} }),
        stderr: "",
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

/** @param {any[]} places */
const agentShow = (places) => ({
  match: `orca agent show --id ${SESSION} --json`,
  stdout: ok({ orcaSessionId: CHAT_ID, kind: "chat", places }),
});
const PLACE = { kind: "chat", state: "done", agent: "claude" };
const ACCEPTED = {
  match: `orca agent send --id ${SESSION}`,
  stdout: ok({
    status: "accepted",
    receipt: {
      kind: "chat",
      requestId: "req_1",
      delivery: "admitted_submitted",
    },
  }),
};
const SHOW = {
  match: "orca orchestration worker-show --dispatch ctx_9f13 --json",
  stdout: ok({
    dispatchId: "ctx_9f13",
    state: "ready",
    liveness: "live",
    terminalState: "active",
  }),
};
const DISPATCH_SEND = {
  match: "orca orchestration send --to dispatch:ctx_9f13",
  stdout: ok({ messageId: "msg_1" }),
};

/** @param {{argv: string[]}[]} calls */
const lines = (calls) => calls.map((c) => c.argv.join(" "));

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
    keep_open: true,
    parent: PARENT,
    ...over,
  };
}

/** @param {any} [over] */
const startAnswer = (over = {}) => ({
  match: "orca orchestration worker-start",
  stdout: ok({
    dispatchId: "ctx_c4d5",
    taskId: "task_c4d5",
    runId: "run_77",
    state: "ready",
    terminal: "structworker_d3e4",
    ...over,
  }),
});

test("plan:CW-1-1 send to a worker with data.chat checks the chat, then sends the text with agent send and no dispatch mail", async () => {
  const p = await plugin({ env: { PATH: "/bin", ORCA_TERMINAL_HANDLE: "t" } });
  const ctx = fakeCtx([agentShow([PLACE]), ACCEPTED]);
  assert.deepEqual(await p.send({ ref: WORKER, text: TEXT }, ctx), {
    ok: true,
  });
  assert.deepEqual(
    ctx.calls.map((c) => c.argv),
    [
      ["orca", "agent", "show", "--id", SESSION, "--json"],
      ["orca", "agent", "send", "--id", SESSION, "--text", TEXT, "--json"],
    ],
  );
  for (const c of ctx.calls) {
    assert.ok("ORCA_TERMINAL_HANDLE" in c.options.env);
    assert.equal(c.options.env.ORCA_TERMINAL_HANDLE, undefined);
  }
});

test("plan:CW-1-2 a chat with no places is not_found and nothing is sent", async () => {
  const p = await plugin();
  const ctx = fakeCtx([agentShow([])]);
  const r = await p.send({ ref: WORKER, text: TEXT }, ctx);
  assert.equal(r.ok, false);
  assert.equal(r.code, "not_found");
  assert.deepEqual(lines(ctx.calls), [
    `orca agent show --id ${SESSION} --json`,
  ]);
});

test("plan:CW-1-3 a terminal agent refused by agent send is woken through its dispatch", async () => {
  const p = await plugin();
  const ctx = fakeCtx([
    agentShow([PLACE]),
    { match: "orca agent send", ...orcaError("agent_terminal_unsupported") },
    SHOW,
    DISPATCH_SEND,
  ]);
  assert.deepEqual(await p.send({ ref: WORKER, text: TEXT }, ctx), {
    ok: true,
  });
  const l = lines(ctx.calls);
  assert.equal(l.length, 4);
  assert.ok(l[3].startsWith("orca orchestration send --to dispatch:ctx_9f13"));
  assert.ok(l[3].includes(`--from ${HANDLE}`));
});

test("plan:CW-1-4 an agent show that fails falls back to the dispatch path", async () => {
  const p = await plugin();
  const ctx = fakeCtx([
    { match: "orca agent show", ...orcaError("unknown_command") },
    SHOW,
    DISPATCH_SEND,
  ]);
  assert.deepEqual(await p.send({ ref: WORKER, text: TEXT }, ctx), {
    ok: true,
  });
  assert.ok(
    !lines(ctx.calls).some((l) => l.startsWith("orca agent send")),
    "agent send is not tried",
  );
});

test("plan:CW-1-5 another agent send failure is returned and nothing else is sent", async () => {
  const p = await plugin();
  const ctx = fakeCtx([
    agentShow([PLACE]),
    { match: "orca agent send", ...orcaError("chat_busy_closed") },
  ]);
  const r = await p.send({ ref: WORKER, text: TEXT }, ctx);
  assert.equal(r.ok, false);
  assert.equal(r.code, "unavailable");
  assert.match(r.reason, /chat_busy_closed/);
  assert.equal(ctx.calls.length, 2);
});

test("plan:CW-1-6 a worker with no data.chat is woken through its dispatch as before", async () => {
  const p = await plugin();
  const { chat: _chat, ...data } = WORKER.data;
  const ctx = fakeCtx([SHOW, DISPATCH_SEND]);
  assert.deepEqual(
    await p.send({ ref: { ...WORKER, data }, text: TEXT }, ctx),
    { ok: true },
  );
  assert.ok(!lines(ctx.calls).some((l) => l.startsWith("orca agent")));
});

test("plan:CW-1-7 a structured spawn reads the chat id from worker-show --full into ref.data.chat", async () => {
  const p = await plugin();
  const ctx = fakeCtx([
    startAnswer({ mode: "structured" }),
    {
      match: "orca orchestration worker-show --dispatch ctx_c4d5 --json --full",
      stdout: ok({
        dispatch: { processIncarnation: `structured:${CHAT_ID}` },
      }),
    },
  ]);
  const r = await p.spawn(spawnParams(), ctx);
  assert.equal(r.ok, true);
  assert.equal(r.ref.data.chat, CHAT_ID);
  assert.equal(r.ref.id, "ctx_c4d5");
});

test("plan:CW-1-8 a spawn whose chat id cannot be read still succeeds, without data.chat and with a warning", async () => {
  const p = await plugin();
  for (const answer of [
    orcaError("dispatch_not_found"),
    { stdout: ok({ dispatch: { processIncarnation: "terminal:term_1" } }) },
    { stdout: ok({}) },
  ]) {
    const ctx = fakeCtx([
      startAnswer({ mode: "structured" }),
      { match: "orca orchestration worker-show", ...answer },
    ]);
    const r = await p.spawn(spawnParams(), ctx);
    assert.equal(r.ok, true);
    assert.equal(r.ref.data.chat, undefined);
    assert.equal(ctx.warnings.length, 1);
  }
});

test("plan:CW-1-9 a spawn not in structured mode does not look for a chat id", async () => {
  const p = await plugin();
  const ctx = fakeCtx([startAnswer({ mode: "terminal" })]);
  const r = await p.spawn(spawnParams(), ctx);
  assert.equal(r.ok, true);
  assert.equal(r.ref.data.chat, undefined);
  assert.equal(ctx.calls.length, 1);
});

test("plan:CW-1-10 list and whoami fill data.chat from resource.endpointIncarnation", async () => {
  const p = await plugin();
  const rowOf = (/** @type {string} */ id, /** @type {any} */ resource) => ({
    dispatchId: id,
    taskId: `task_${id}`,
    runId: "run_77",
    agentTerminalHandle: `structworker_${id}`,
    resource: { originDispatchId: id, ownerDispatchId: id, ...resource },
    projection: {
      dispatchId: id,
      stage: { activity: "done" },
      liveness: { verdict: "live" },
    },
  });
  const workers = [
    rowOf("ctx_a", { endpointIncarnation: `structured:${CHAT_ID}` }),
    rowOf("ctx_b", { endpointIncarnation: "terminal:term_1" }),
    rowOf("ctx_c", {}),
  ];
  const listAnswer = {
    match: "orca orchestration worker-list --json --full",
    stdout: ok({ workers, page: { nextCursor: null } }),
  };
  const listed = await p.list({}, fakeCtx([listAnswer]));
  assert.deepEqual(
    listed.sessions.map((/** @type {any} */ s) => s.ref.data.chat),
    [CHAT_ID, undefined, undefined],
  );
  const who = await p.whoami(
    { env: { ORCA_TERMINAL_HANDLE: "structworker_ctx_a" } },
    fakeCtx([listAnswer]),
  );
  assert.equal(who.ref.id, "ctx_a");
  assert.equal(who.ref.data.chat, CHAT_ID);
});

test("plan:CW-1-11 a chat that is no worker is sent a chat message by its own handle, whatever data.chat says", async () => {
  const p = await plugin();
  const own = "orca_session_id:4e2c";
  const ctx = fakeCtx([
    { match: `orca agent show --id ${own}`, stdout: ok({}) },
    { match: `orca agent send --id ${own}`, stdout: ok({}) },
  ]);
  assert.deepEqual(
    await p.send(
      {
        ref: { ...PARENT, data: { kind: "chat", handle: own, chat: CHAT_ID } },
        text: TEXT,
      },
      ctx,
    ),
    { ok: true },
  );
  assert.equal(ctx.calls.length, 2);
});

test("iter:IDLE-CHAT-3 a worker whose idle chat Orca stopped is idle while the chat is open; one that failed, was released or whose chat is closed has exited", async () => {
  const p = await plugin();
  const rowOf = (/** @type {string} */ id, /** @type {any} */ over = {}) => ({
    dispatchId: id,
    workerState: "ready",
    terminalState: "retained",
    resource: {
      originDispatchId: id,
      ownerDispatchId: id,
      endpointIncarnation: `structured:chat-${id}`,
    },
    projection: {
      dispatchId: id,
      stage: { activity: "unknown" },
      liveness: { verdict: "exited" },
    },
    ...over,
  });
  const workers = [
    rowOf("ctx_asleep"),
    rowOf("ctx_failed", { workerState: "failed" }),
    rowOf("ctx_released", { terminalState: "released" }),
    rowOf("ctx_closed"),
  ];
  const open = ["asleep", "failed", "released"].map((n) => ({
    kind: "chat",
    orcaSessionId: `chat-ctx_${n}`,
    state: "done",
  }));
  const { sessions } = await p.list(
    {},
    fakeCtx([
      {
        match: "orca orchestration worker-list --json --full",
        stdout: ok({ workers, page: { nextCursor: null } }),
      },
      { match: "orca agent list", stdout: ok({ agents: open }) },
      { match: "orca terminal list", stdout: ok({ terminals: [] }) },
    ]),
  );
  assert.deepEqual(
    sessions.slice(0, 4).map((/** @type {any} */ s) => [s.ref.id, s.liveness]),
    [
      ["ctx_asleep", "idle"],
      ["ctx_failed", "exited"],
      ["ctx_released", "exited"],
      ["ctx_closed", "exited"],
    ],
  );
});

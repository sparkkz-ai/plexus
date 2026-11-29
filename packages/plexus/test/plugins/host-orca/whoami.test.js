// FU-23: host-orca whoami finds a spawned worker by its terminal handle
// (plugin/host.md 2.5, 6; SCR-061), with an injected exec.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createPlugin } from "../../../plugins/host-orca/src/plugin.js";

const LIST = "orca orchestration worker-list --json --full";

/**
 * A ctx whose exec answers each call with the first unused answer whose
 * `match` (a joined argv prefix) the call starts with, and records calls.
 * @param {{match: string, exit?: number, stdout?: any, stderr?: string}[]} answers
 */
function fakeCtx(answers) {
  /** @type {string[]} */
  const calls = [];
  const left = [...answers];
  return {
    calls,
    log: { info() {}, warn() {}, error() {} },
    /** @param {string[]} argv */
    async exec(argv) {
      const line = argv.join(" ");
      calls.push(line);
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

async function plugin() {
  const p = createPlugin({ env: {} });
  await p.init({ config: {} });
  return p;
}

/** @param {string} id */
const row = (id) => ({
  dispatchId: `ctx_${id}`,
  taskId: `task_${id}`,
  runId: "run_77",
  agentTerminalHandle: `structworker_${id}`,
  projection: { dispatchId: `ctx_${id}`, stage: { activity: "working" } },
});

/** @param {any[]} workers @param {string | null} nextCursor */
const page = (workers, nextCursor) => ({
  ok: true,
  result: { workers, page: { nextCursor } },
});

test("plan:FU-23-1 whoami returns the dispatch id of the worker whose terminal handle matches, following pages", async () => {
  const p = await plugin();
  const ctx = fakeCtx([
    { match: `${LIST} --cursor c2`, stdout: page([row("b")], null) },
    { match: LIST, stdout: page([row("a")], "c2") },
  ]);
  const r = await p.whoami(
    {
      env: {
        ORCA_AGENT_SESSION_ID: "4e2c",
        ORCA_TERMINAL_HANDLE: "structworker_b",
      },
    },
    ctx,
  );
  assert.deepEqual(r, {
    ok: true,
    ref: {
      host: "orca",
      id: "ctx_b",
      name: "ctx_b",
      data: { run: "run_77", task: "task_b", handle: "structworker_b" },
    },
  });
  assert.deepEqual(ctx.calls, [LIST, `${LIST} --cursor c2`]);
});

test("plan:FU-23-2 whoami falls back to the chat session, then the terminal, when no worker matches", async () => {
  const p = await plugin();
  const ctx = fakeCtx([
    { match: LIST, stdout: page([row("a")], null) },
    { match: LIST, stdout: page([row("a")], null) },
  ]);
  assert.deepEqual(
    await p.whoami(
      { env: { ORCA_AGENT_SESSION_ID: "4e2c", ORCA_TERMINAL_HANDLE: "t-1" } },
      ctx,
    ),
    {
      ok: true,
      ref: {
        host: "orca",
        id: "4e2c",
        name: "4e2c",
        data: { kind: "chat", handle: "orca_session_id:4e2c" },
      },
    },
  );
  assert.deepEqual(
    await p.whoami({ env: { ORCA_TERMINAL_HANDLE: "t-1" } }, ctx),
    {
      ok: true,
      ref: {
        host: "orca",
        id: "t-1",
        name: "t-1",
        data: { kind: "terminal", handle: "t-1" },
      },
    },
  );
  assert.equal(ctx.calls.length, 2);
});

test("plan:FU-23-3 whoami falls back to the terminal when worker-list fails", async () => {
  const p = await plugin();
  const ctx = fakeCtx([
    { match: LIST, exit: 1, stderr: "Orca is not running" },
  ]);
  const r = await p.whoami({ env: { ORCA_TERMINAL_HANDLE: "t-1" } }, ctx);
  assert.deepEqual(r.ref, {
    host: "orca",
    id: "t-1",
    name: "t-1",
    data: { kind: "terminal", handle: "t-1" },
  });
  assert.deepEqual(ctx.calls, [LIST]);
});

test("plan:FU-23-4 whoami without a terminal handle makes no Orca call", async () => {
  const p = await plugin();
  const ctx = fakeCtx([]);
  const r = await p.whoami({ env: { ORCA_AGENT_SESSION_ID: "4e2c" } }, ctx);
  assert.equal(r.ref.id, "4e2c");
  assert.equal(ctx.calls.length, 0);
});

// host-orca focus (plugin/host.md 2.6, 6): opens the session's worktree or
// folder, then focuses the main window; never selects a chat, so the answer
// is `workspace`. With an injected exec.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createPlugin } from "../../../plugins/host-orca/src/plugin.js";

const ACTIVATE = "orca worktree activate --worktree path:/w/px --json";
const WINDOW = "orca window focus main --json";

/** @param {{match: string, exit?: number, stdout?: any}[]} answers */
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
      const i = left.findIndex((a) => line === a.match);
      if (i < 0) throw new Error(`unexpected command ${line}`);
      const [a] = left.splice(i, 1);
      return {
        exit: a.exit ?? 0,
        stdout: JSON.stringify(a.stdout ?? {}),
        stderr: "",
      };
    },
  };
}

const ok = (result = {}) => ({ ok: true, result });
const bad = (code = "selector_not_found") => ({
  ok: false,
  error: { code, message: code },
});

async function plugin() {
  const p = createPlugin({ env: {} });
  await p.init({ config: {} });
  return p;
}

const REF = {
  host: "orca",
  id: "ctx_1",
  name: "ctx_1",
  worktree: "/w/px",
  data: { chat: "c-1" },
};

test("plan:GS-1 focus declares the capability", async () => {
  const p = await plugin();
  assert.equal(p.describe.capabilities.focus, true);
});

test("plan:GS-2 focus activates the worktree, focuses the main window and reports workspace, also for a session with a chat", async () => {
  const p = await plugin();
  const ctx = fakeCtx([
    { match: ACTIVATE, stdout: ok({ activated: true }) },
    { match: WINDOW, stdout: ok({ focused: true }) },
  ]);
  assert.deepEqual(await p.focus({ ref: REF }, ctx), {
    ok: true,
    focused: "workspace",
  });
  assert.deepEqual(ctx.calls, [ACTIVATE, WINDOW]);
});

test("plan:GS-3 focus of a session in a shared folder activates the folder the same way", async () => {
  const p = await plugin();
  const ctx = fakeCtx([
    {
      match: "orca worktree activate --worktree path:/w/shared --json",
      stdout: ok(),
    },
    { match: WINDOW, stdout: ok() },
  ]);
  const ref = {
    host: "orca",
    id: "ctx_2",
    name: "ctx_2",
    worktree: "/w/shared",
  };
  assert.equal((await p.focus({ ref }, ctx)).focused, "workspace");
});

test("plan:GS-4 focus without a worktree is not_found and runs nothing", async () => {
  const p = await plugin();
  const ctx = fakeCtx([]);
  const r = await p.focus({ ref: { host: "orca", id: "x", name: "x" } }, ctx);
  assert.equal(r.code, "not_found");
  assert.deepEqual(ctx.calls, []);
});

test("plan:GS-5 an unknown workspace is not_found; other Orca failures are unavailable, and the window is not focused after a failed activate", async () => {
  const p = await plugin();
  const missing = fakeCtx([{ match: ACTIVATE, stdout: bad() }]);
  assert.equal((await p.focus({ ref: REF }, missing)).code, "not_found");
  const down = fakeCtx([
    { match: ACTIVATE, stdout: bad("runtime_unavailable") },
  ]);
  assert.equal((await p.focus({ ref: REF }, down)).code, "unavailable");
  assert.deepEqual(down.calls, [ACTIVATE]);
  const noWindow = fakeCtx([
    { match: ACTIVATE, stdout: ok() },
    { match: WINDOW, stdout: bad("window_not_found") },
  ]);
  assert.equal((await p.focus({ ref: REF }, noWindow)).code, "unavailable");
});

test("plan:GS-6 focus rejects params that are not a session ref", async () => {
  const p = await plugin();
  assert.equal((await p.focus({}, fakeCtx([]))).code, "invalid");
  assert.equal((await p.focus(null, fakeCtx([]))).code, "invalid");
});

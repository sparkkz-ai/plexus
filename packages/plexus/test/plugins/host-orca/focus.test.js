// host-orca focus: a terminal session's own tab; else its worktree; else the
// window. Orca has no command that selects a chat's tab. With an injected
// exec.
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

/** @param {NodeJS.Platform} [platform] */
async function plugin(platform = "linux") {
  const p = createPlugin({ env: {}, platform });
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
  assert.equal(p.describe.capabilities.focus, "workspace");
  assert.equal(p.describe.name, "Orca");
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
    hint: 'Open the tab "ctx_1".',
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

test("plan:GS-4 without a worktree, or with one Orca cannot open, focus brings Orca's window forward and says where to go", async () => {
  const p = await plugin();
  const none = fakeCtx([{ match: WINDOW, stdout: ok() }]);
  assert.deepEqual(
    await p.focus({ ref: { host: "orca", id: "x", name: "x" } }, none),
    { ok: true, focused: "host", hint: 'Open the tab "x".' },
  );
  const missing = fakeCtx([
    { match: ACTIVATE, stdout: bad() },
    { match: WINDOW, stdout: ok() },
  ]);
  assert.deepEqual(await p.focus({ ref: REF }, missing), {
    ok: true,
    focused: "host",
    hint: 'Open the workspace px, then the tab "ctx_1".',
  });
});

test("plan:GS-5 focus fails as unavailable when Orca shows no window", async () => {
  const p = await plugin();
  const down = fakeCtx([
    { match: ACTIVATE, stdout: bad("runtime_unavailable") },
    { match: WINDOW, stdout: bad("runtime_unavailable") },
  ]);
  assert.equal((await p.focus({ ref: REF }, down)).code, "unavailable");
});

const SWITCH = "orca terminal switch --terminal term_1 --json";
const IN_TERMINAL = { ...REF, data: { handle: "term_1" } };

test("iter:HOST-OPEN-2 a session in a terminal opens its own tab; when no window confirms it, the worktree opens instead", async () => {
  const p = await plugin();
  const shown = fakeCtx([
    { match: SWITCH, stdout: ok({ focus: { navigated: true } }) },
    { match: WINDOW, stdout: ok() },
  ]);
  assert.deepEqual(await p.focus({ ref: IN_TERMINAL }, shown), {
    ok: true,
    focused: "session",
  });
  const unseen = fakeCtx([
    { match: SWITCH, stdout: ok({ focus: { navigated: false } }) },
    { match: ACTIVATE, stdout: ok() },
    { match: WINDOW, stdout: ok() },
  ]);
  assert.equal(
    (await p.focus({ ref: IN_TERMINAL }, unseen)).focused,
    "workspace",
  );
  // A chat worker's handle is not a terminal: Orca refuses to switch to it.
  const chat = { ...REF, data: { handle: "structworker_1", chat: "c-1" } };
  const calls = fakeCtx([
    { match: ACTIVATE, stdout: ok() },
    { match: WINDOW, stdout: ok() },
  ]);
  assert.equal((await p.focus({ ref: chat }, calls)).focused, "workspace");
});

test("iter:ORCA-FRONT-1 on Windows every answer has the link that raises Orca, which `window focus` cannot do there", async () => {
  const p = await plugin("win32");
  const link = "orca://";
  const session = fakeCtx([
    { match: SWITCH, stdout: ok({ focus: { navigated: true } }) },
    { match: WINDOW, stdout: ok() },
  ]);
  assert.deepEqual(await p.focus({ ref: IN_TERMINAL }, session), {
    ok: true,
    focused: "session",
    link,
  });
  const workspace = fakeCtx([
    { match: ACTIVATE, stdout: ok() },
    { match: WINDOW, stdout: ok() },
  ]);
  assert.equal((await p.focus({ ref: REF }, workspace)).link, link);
  const host = fakeCtx([{ match: WINDOW, stdout: ok() }]);
  const bare = { host: "orca", id: "x", name: "x" };
  assert.equal((await p.focus({ ref: bare }, host)).link, link);
});

test("plan:GS-6 focus rejects params that are not a session ref", async () => {
  const p = await plugin();
  assert.equal((await p.focus({}, fakeCtx([]))).code, "invalid");
  assert.equal((await p.focus(null, fakeCtx([]))).code, "invalid");
});

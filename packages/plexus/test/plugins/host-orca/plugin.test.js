// HO-1a: host-orca spawn, the list mapping and whoami (plugin/host.md 2.1,
// 2.4, 2.5, 6), with an injected exec and environment.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { createPlugin } from "../../../plugins/host-orca/src/plugin.js";
import { createTempFolders } from "../../helpers/index.js";

const PROMPT = "Run `plexus role worker`, then do the brief.";
const HANDLE = "structworker_4e2c9a17-6b0d-4c1e-9f3a-2b7c8d9e0f11";
const PARENT = Object.freeze({
  host: "orca",
  id: "ctx_51a0c3d4e5f6",
  name: "node22",
  data: { run: "run_77", task: "task_51a0c3d4e5f6", handle: HANDLE },
});
const SETTINGS = ".claude/settings.local.json";
const RECEIPT = {
  ok: true,
  result: {
    dispatchId: "ctx_9f13a2b4c5d6",
    taskId: "task_3c1a7e8f9a0b",
    runId: "run_77",
    state: "ready",
    terminal: "structworker_b81d0c2e",
    workspace: "941e7e62::/w/app-node22",
  },
};

/** @param {any} [over] */
function spawnParams(over = {}) {
  return {
    session: "01KCC00000000000000000000S1",
    role: "worker",
    name: "node22-3",
    prompt: PROMPT,
    placement: { kind: "folder", path: "/w/app-node22" },
    runtime: { name: "claude-code", agent: "claude", model: "sonnet" },
    env: { PLEXUS_TOKEN: "pxa_token_1" },
    keep_open: false,
    parent: PARENT,
    ...over,
  };
}

/** @param {string} dir */
const startArgv = (dir, extra = /** @type {string[]} */ ([])) => [
  "orca",
  "orchestration",
  "worker-start",
  "--spec-file",
  "-",
  "--worktree",
  `path:${dir}`,
  "--agent",
  "claude",
  "--model",
  "sonnet",
  "--task-title",
  "node22-3",
  "--display-name",
  "node22-3",
  ...extra,
  "--from",
  HANDLE,
  "--json",
];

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
  await p.init({ config: over.config ?? {} });
  return p;
}

/** @param {string} text */
const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");

test("plan:HO-1a-3 spawn in a folder starts the worker from its coordinator with the prompt on stdin", async () => {
  const p = await plugin({
    env: {
      PATH: "/bin",
      ORCA_TERMINAL_HANDLE: "term_server",
      ORCA_AGENT_SESSION_ID: "abc",
      CLAUDECODE: "1",
      PLEXUS_PLUGIN_DIR: "/cache/host-orca",
    },
  });
  const ctx = fakeCtx([
    { match: "orca orchestration worker-start", stdout: RECEIPT },
  ]);
  const r = await p.spawn(spawnParams(), ctx);
  assert.deepEqual(r, {
    ok: true,
    ref: {
      host: "orca",
      id: "ctx_9f13a2b4c5d6",
      name: "node22-3",
      data: {
        run: "run_77",
        task: "task_3c1a7e8f9a0b",
        from: HANDLE,
        handle: "structworker_b81d0c2e",
      },
    },
  });
  assert.equal(ctx.calls.length, 1);
  const { argv, options } = ctx.calls[0];
  assert.deepEqual(argv, startArgv("/w/app-node22"));
  assert.equal(options.stdin, PROMPT);
  assert.equal(options.env.PLEXUS_TOKEN, "pxa_token_1");
  for (const k of [
    "ORCA_TERMINAL_HANDLE",
    "ORCA_AGENT_SESSION_ID",
    "CLAUDECODE",
    "PLEXUS_PLUGIN_DIR",
  ]) {
    assert.ok(k in options.env && options.env[k] === undefined, `${k} unset`);
  }
});

test("plan:HO-1a-4 spawn uses the title, --keep-open and the config's agent", async () => {
  const p = await plugin({ config: { orca_bin: "/opt/orca" } });
  const ctx = fakeCtx([
    { match: "/opt/orca orchestration worker-start", stdout: RECEIPT },
  ]);
  const r = await p.spawn(
    spawnParams({
      title: "Upgrade to Node 22",
      keep_open: true,
      runtime: { name: "claude-code", model: "sonnet" },
    }),
    ctx,
  );
  assert.equal(r.ok, true);
  const argv = ctx.calls[0].argv;
  assert.equal(argv[0], "/opt/orca");
  assert.equal(argv[argv.indexOf("--agent") + 1], "claude");
  assert.equal(argv[argv.indexOf("--task-title") + 1], "Upgrade to Node 22");
  assert.ok(argv.includes("--keep-open"));
});

const { parent: _none, ...ALONE } = spawnParams();
const LAUNCH =
  "orca agent launch --agent claude --worktree path:/w/app-node22 --model sonnet --prompt";
const launched = (/** @type {any} */ outcome) => ({
  ok: true,
  result: { outcome, worktreeId: "w::/w/app-node22" },
});
const CHAT = {
  kind: "structured",
  handle: "orca_session_id:chat-1",
  sessionId: "chat-1",
  paneKey: "structured-agent-session-chat-1:leaf",
};

test("plan:HO-1a-5 spawn without a coordinator launches an agent of its own, brought forward for the user, under the ref whoami gives", async () => {
  const p = await plugin({ platform: "linux" });
  const ctx = fakeCtx([
    { match: LAUNCH, stdout: launched(CHAT) },
    { match: "orca chat rename", stdout: { ok: true } },
    { match: "orca window focus main", stdout: { ok: true } },
  ]);
  const r = await p.spawn({ ...ALONE, foreground: true }, ctx);
  assert.deepEqual(r, {
    ok: true,
    ref: {
      host: "orca",
      id: "chat-1",
      name: "node22-3",
      data: {
        launched: "1",
        kind: "chat",
        handle: "orca_session_id:chat-1",
      },
    },
  });
  const { argv } = ctx.calls[0];
  assert.equal(argv[argv.indexOf("--prompt") + 1], PROMPT);
  assert.ok(argv.includes("--focus"));
  assert.ok(!argv.includes("--surface"));
  const who = await p.whoami(
    { env: { ORCA_AGENT_SESSION_ID: "chat-1" } },
    fakeCtx([]),
  );
  assert.equal(who.ref.id, r.ref.id);
});

test("iter:HOST-OPTIONS-1 the start options choose chat or terminal, a window of its own, and whether it comes forward", async () => {
  const p = await plugin();
  const terminal = {
    kind: "terminal",
    handle: "term_9",
    paneKey: "tab-9:leaf",
  };
  const ctx = fakeCtx([
    { match: LAUNCH, stdout: launched(terminal) },
    { match: "orca terminal rename --terminal term_9", stdout: { ok: true } },
    {
      match: "orca tab move --tab tab-9 --new-window --focus --json",
      stdout: { ok: true },
    },
  ]);
  const r = await p.spawn(
    {
      ...ALONE,
      foreground: true,
      options: { surface: "terminal", window: "own", front: "started" },
    },
    ctx,
  );
  assert.equal(r.ref.id, "term_9");
  assert.equal(r.ref.data.kind, "terminal");
  const { argv } = ctx.calls[0];
  assert.equal(argv[argv.indexOf("--surface") + 1], "terminal");
  assert.ok(!argv.includes("--focus"));

  // Not brought forward, and an Orca that refuses the rename changes nothing.
  const quiet = fakeCtx([
    { match: LAUNCH, stdout: launched(CHAT) },
    { match: "orca chat rename", exit: 1, stdout: { ok: false } },
  ]);
  const q = await p.spawn(
    { ...ALONE, foreground: true, options: { front: "never" } },
    quiet,
  );
  assert.equal(q.ok, true);
  assert.ok(!quiet.calls[0].argv.includes("--focus"));
});

test("iter:ORCA-FRONT-2 on Windows a session started for the user comes with the link that raises Orca, unless it should stay behind", async () => {
  const p = await plugin({ platform: "win32" });
  const start = async (/** @type {any} */ options) => {
    const ctx = fakeCtx([
      { match: LAUNCH, stdout: launched(CHAT) },
      { match: "orca chat rename", stdout: { ok: true } },
      { match: "orca window focus main", stdout: { ok: true } },
    ]);
    const r = await p.spawn({ ...ALONE, foreground: true, options }, ctx);
    assert.equal(r.ok, true);
    return r.link;
  };
  assert.equal(await start({}), "orca://");
  assert.equal(await start({ front: "never" }), undefined);
});

test("iter:HOST-OPTIONS-2 release closes a launched terminal; a launched chat is unsupported, so the user closes its tab", async () => {
  const p = await plugin();
  const release = (/** @type {any} */ data, /** @type {any} */ ctx) =>
    p.release(
      {
        ref: { host: "orca", id: "term_9", name: "ask", data },
        children: "keep",
        worktree: "keep",
      },
      ctx,
    );
  const ctx = fakeCtx([
    {
      match: "orca terminal close --terminal term_9 --tab",
      stdout: { ok: true },
    },
  ]);
  const terminal = { launched: "1", kind: "terminal", handle: "term_9" };
  assert.deepEqual(await release(terminal, ctx), { ok: true });
  // Orca without an answer is not a closed terminal.
  const down = fakeCtx([{ match: "orca terminal close", exit: 1, stdout: "" }]);
  assert.equal((await release(terminal, down)).code, "unavailable");
  const gone = fakeCtx([
    {
      match: "orca terminal close",
      exit: 1,
      stdout: { ok: false, error: { code: "terminal_handle_stale" } },
    },
  ]);
  assert.equal((await release(terminal, gone)).code, "not_found");
  const chat = { launched: "1", kind: "chat", handle: "orca_session_id:c" };
  assert.equal((await release(chat, fakeCtx([]))).code, "unsupported");
});

test("iter:HOST-OPTIONS-3 list includes the chats and terminals that are not Orca workers, so Plexus does not lose them", async () => {
  const p = await plugin();
  const ctx = fakeCtx([
    {
      match: "orca orchestration worker-list",
      stdout: { ok: true, result: { workers: [], page: {} } },
    },
    {
      match: "orca agent list",
      stdout: {
        ok: true,
        result: {
          agents: [
            { kind: "chat", orcaSessionId: "chat-1", state: "working" },
            { kind: "chat", orcaSessionId: "chat-2", state: "done" },
            { kind: "terminal", orcaSessionId: null, state: "waiting" },
          ],
        },
      },
    },
    {
      match: "orca terminal list",
      stdout: {
        ok: true,
        result: {
          terminals: [
            { handle: "term_1", verdict: "exited" },
            { handle: "term_2", verdict: "live" },
          ],
        },
      },
    },
  ]);
  const { sessions } = await p.list({}, ctx);
  assert.deepEqual(
    sessions.map((/** @type {any} */ s) => [s.ref.id, s.liveness]),
    [
      ["chat-1", "running"],
      ["chat-2", "idle"],
      ["term_1", "exited"],
      ["term_2", "running"],
    ],
  );
});

test("plan:UI3-1 an orchestrator spawn has no coordinator, so the plugin opens one in its folder and starts from it (the ref is marked root)", async () => {
  const p = await plugin();
  const ctx = fakeCtx([
    { match: "orca repo add", stdout: { ok: true, result: { repo: {} } } },
    {
      match: "orca terminal create",
      stdout: { ok: true, result: { terminal: { handle: "term_c00rd" } } },
    },
    { match: "orca orchestration worker-start", stdout: RECEIPT },
  ]);
  const { parent: _omit, ...params } = spawnParams({ role: "orchestrator" });
  const r = await p.spawn(params, ctx);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.ref.data, {
    run: "run_77",
    task: "task_3c1a7e8f9a0b",
    root: "1",
    from: "term_c00rd",
    coordinator: "term_c00rd",
    handle: "structworker_b81d0c2e",
  });
  assert.deepEqual(ctx.calls[0].argv, [
    "orca",
    "repo",
    "add",
    "--path",
    "/w/app-node22",
    "--kind",
    "folder",
    "--json",
  ]);
  assert.deepEqual(ctx.calls[1].argv, [
    "orca",
    "terminal",
    "create",
    "--worktree",
    "path:/w/app-node22",
    "--title",
    "Plexus coordinator",
    "--json",
  ]);
  const start = ctx.calls[2].argv;
  assert.equal(start[start.indexOf("--from") + 1], "term_c00rd");
});

test("plan:UI3-1b a refused worker-start closes the coordinator terminal the plugin opened", async () => {
  const p = await plugin();
  const ctx = fakeCtx([
    { match: "orca repo add", stdout: { ok: true, result: { repo: {} } } },
    {
      match: "orca terminal create",
      stdout: { ok: true, result: { terminal: { handle: "term_c00rd" } } },
    },
    {
      match: "orca orchestration worker-start",
      exit: 1,
      stdout: { ok: false, error: { code: "x", message: "no" } },
    },
    {
      match: "orca terminal close --terminal term_c00rd",
      stdout: { ok: true },
    },
  ]);
  const { parent: _omit, ...params } = spawnParams({ role: "orchestrator" });
  const r = await p.spawn(params, ctx);
  assert.equal(r.ok, false);
  assert.ok(ctx.calls.some((c) => c.argv.includes("close")));
});

test("iter:TAKE-1 a worker of a chat the user opened starts from a terminal the plugin opens, since Orca refuses a chat as the sender", async () => {
  const p = await plugin();
  const terminal = {
    match: "orca terminal create",
    stdout: { ok: true, result: { terminal: { handle: "term_c00rd" } } },
  };
  const parent = {
    host: "orca",
    id: "chat-9",
    name: "chat-9",
    data: { kind: "chat", handle: "orca_session_id:chat-9" },
  };
  const ctx = fakeCtx([
    terminal,
    { match: "orca orchestration worker-start", stdout: RECEIPT },
  ]);
  const r = await p.spawn(spawnParams({ parent }), ctx);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.ref.data.from, "term_c00rd");
  assert.equal(r.ref.data.coordinator, "term_c00rd");
  assert.equal(r.ref.data.root, undefined);
  const argvs = ctx.calls.map((c) => c.argv);
  const start = argvs.find((a) => a.includes("worker-start")) ?? [];
  assert.equal(start[start.indexOf("--from") + 1], "term_c00rd");
  assert.ok(!argvs.flat().includes(parent.data.handle));

  // A refused start leaves no terminal behind.
  const refused = fakeCtx([
    terminal,
    {
      match: "orca orchestration worker-start",
      exit: 1,
      stdout: { ok: false, error: { code: "x", message: "no" } },
    },
    { match: "orca terminal close", stdout: { ok: true } },
  ]);
  assert.equal((await p.spawn(spawnParams({ parent }), refused)).ok, false);
  assert.ok(
    refused.calls.some((c) =>
      c.argv.join(" ").includes("close --terminal term_c00rd"),
    ),
  );
});

test("plan:HO-1a-6 an Orca error or an unreadable receipt is unavailable", async () => {
  const p = await plugin();
  const refusal = {
    ok: false,
    error: {
      code: "invalid_argument",
      message: "Agent copilot does not support launch-time model selection.",
    },
  };
  let r = await p.spawn(
    spawnParams(),
    fakeCtx([{ match: "orca", exit: 1, stdout: refusal }]),
  );
  assert.equal(r.code, "unavailable");
  assert.match(r.reason, /invalid_argument/);
  r = await p.spawn(
    spawnParams(),
    fakeCtx([{ match: "orca", stdout: "not json" }]),
  );
  assert.equal(r.code, "unavailable");
});

test("plan:HO-1a-7 folder files go into a worktree before the start and are excluded from git", async (t) => {
  const { rootDir } = await createTempFolders(t);
  const wt = path.join(rootDir, "wt");
  const exclude = path.join(rootDir, "repo-git", "info", "exclude");
  await fs.mkdir(path.dirname(exclude), { recursive: true });
  await fs.writeFile(
    exclude,
    "# git ls-files --others --exclude-from=.git/info/exclude\n",
  );
  await fs.mkdir(wt);
  const content = '{"permissions":{"allow":[],"deny":[],"ask":[]}}\n';
  const p = await plugin({ platform: process.platform });
  const ctx = fakeCtx([
    { match: "git -C", stdout: `${exclude}\n` },
    { match: "orca orchestration worker-start", stdout: RECEIPT },
  ]);
  const r = await p.spawn(
    spawnParams({
      placement: { kind: "worktree", path: wt },
      folder_files: [{ path: SETTINGS, content, replace_if: [] }],
    }),
    ctx,
  );
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(
    await fs.readFile(path.join(wt, ...SETTINGS.split("/")), "utf8"),
    content,
  );
  assert.deepEqual(ctx.calls[0].argv, [
    "git",
    "-C",
    wt,
    "rev-parse",
    "--git-path",
    "info/exclude",
  ]);
  assert.deepEqual(ctx.calls[1].argv, startArgv(wt));
  const lines = (await fs.readFile(exclude, "utf8")).split("\n");
  assert.ok(lines.includes(`/${SETTINGS}`), lines.join("|"));

  // A second spawn whose replace_if holds the file's hash replaces it and
  // does not add the exclude line again.
  const next =
    '{"permissions":{"allow":["Bash(plexus:*)"],"deny":[],"ask":[]}}\n';
  const again = fakeCtx([
    { match: "git -C", stdout: ".git-common/info/exclude\n" },
    { match: "orca orchestration worker-start", stdout: RECEIPT },
  ]);
  const relExclude = path.join(wt, ".git-common", "info", "exclude");
  await fs.mkdir(path.dirname(relExclude), { recursive: true });
  await fs.writeFile(relExclude, `/${SETTINGS}\n`);
  const r2 = await p.spawn(
    spawnParams({
      placement: { kind: "worktree", path: wt },
      folder_files: [
        { path: SETTINGS, content: next, replace_if: [sha(content)] },
      ],
    }),
    again,
  );
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.equal(
    await fs.readFile(path.join(wt, ...SETTINGS.split("/")), "utf8"),
    next,
  );
  assert.equal(await fs.readFile(relExclude, "utf8"), `/${SETTINGS}\n`);
});

test("plan:HO-1a-8 a folder file whose hash is not in replace_if is a conflict and nothing starts", async (t) => {
  const { rootDir } = await createTempFolders(t);
  const target = path.join(rootDir, ...SETTINGS.split("/"));
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, "user's own\n");
  const p = await plugin({ platform: process.platform });
  const ctx = fakeCtx([]);
  const r = await p.spawn(
    spawnParams({
      placement: { kind: "folder", path: rootDir },
      folder_files: [
        { path: "a.txt", content: "a" },
        { path: SETTINGS, content: "{}", replace_if: [sha("other")] },
      ],
    }),
    ctx,
  );
  assert.equal(r.code, "conflict");
  assert.match(r.reason, /settings\.local\.json/);
  assert.equal(ctx.calls.length, 0);
  assert.equal(await fs.readFile(target, "utf8"), "user's own\n");
  await assert.rejects(fs.stat(path.join(rootDir, "a.txt")));
});

test("plan:HO-1a-9 a folder file path outside the folder is invalid", async (t) => {
  const { rootDir } = await createTempFolders(t);
  const p = await plugin({ platform: process.platform });
  for (const bad of [
    "../escape.txt",
    "a/../../escape.txt",
    path.join(rootDir, "abs.txt"),
  ]) {
    const ctx = fakeCtx([]);
    const r = await p.spawn(
      spawnParams({
        placement: { kind: "folder", path: rootDir },
        folder_files: [{ path: bad, content: "x" }],
      }),
      ctx,
    );
    assert.equal(r.code, "invalid", bad);
    assert.equal(ctx.calls.length, 0);
  }
});

const NEW_WT = Object.freeze({
  kind: "new_worktree",
  repo: "/w/app",
  branch: "plexus/node22-4",
  base: "main",
  root: "/w/orca/app",
});

test("plan:HO-1a-10 spawn in a new worktree creates it with Orca and starts there", async () => {
  const p = await plugin({ platform: "linux" });
  const ctx = fakeCtx([
    { match: "git -C /w/app rev-parse --verify", exit: 1 },
    { match: "git -C /w/app rev-list", exit: 128 },
    {
      match: "orca worktree create",
      stdout: {
        ok: true,
        result: {
          worktree: {
            path: "/w/orca/app/node22-4",
            branch: "refs/heads/plexus/node22-4",
          },
        },
      },
    },
    {
      match: "orca orchestration worker-start",
      stdout: {
        ok: true,
        result: {
          ...RECEIPT.result,
          workspace: "941e7e62::/w/orca/app/node22-4",
        },
      },
    },
  ]);
  const r = await p.spawn(
    spawnParams({ name: "node22-4", placement: NEW_WT }),
    ctx,
  );
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.ref.worktree, "/w/orca/app/node22-4");
  assert.equal(r.ref.name, "node22-4");
  assert.deepEqual(ctx.calls[0].argv, [
    "git",
    "-C",
    "/w/app",
    "rev-parse",
    "--verify",
    "--quiet",
    "refs/heads/plexus/node22-4",
  ]);
  assert.deepEqual(ctx.calls[1].argv, [
    "git",
    "-C",
    "/w/app",
    "rev-list",
    "--left-right",
    "--count",
    "refs/heads/main...refs/remotes/origin/main",
  ]);
  assert.deepEqual(ctx.calls[2].argv, [
    "orca",
    "worktree",
    "create",
    "--name",
    "node22-4",
    "--repo",
    "path:/w/app",
    "--base-branch",
    "main",
    "--branch",
    "plexus/node22-4",
    "--no-parent",
    "--setup",
    "skip",
    "--json",
  ]);
  assert.equal(ctx.calls[3].argv[6], "path:/w/orca/app/node22-4");
  assert.equal(r.ref.data.base, undefined);
});

/**
 * Spawns NEW_WT with `rev-list` answering `counts`; returns the result and
 * the `--base-branch` Orca was given.
 * @param {{exit?: number, stdout?: string}} counts
 * @param {any} [placement]
 */
async function spawnWithCounts(counts, placement = NEW_WT) {
  const p = await plugin({ platform: "linux" });
  const ctx = fakeCtx([
    { match: "git -C /w/app rev-parse --verify", exit: 1 },
    { match: "git -C /w/app rev-list", ...counts },
    {
      match: "orca worktree create",
      stdout: {
        ok: true,
        result: { worktree: { path: "/w/orca/app/node22-4" } },
      },
    },
    {
      match: "orca orchestration worker-start",
      stdout: {
        ok: true,
        result: {
          ...RECEIPT.result,
          workspace: "941e7e62::/w/orca/app/node22-4",
        },
      },
    },
  ]);
  const r = await p.spawn(spawnParams({ name: "node22-4", placement }), ctx);
  const create = ctx.calls.find((c) => c.argv[1] === "worktree");
  const at = create ? create.argv.indexOf("--base-branch") : -1;
  return { r, ctx, base: at < 0 ? undefined : create?.argv[at + 1] };
}

test("plan:HO-1a-14 a base behind its origin counterpart is replaced by origin/<base> and named in ref.data.base", async () => {
  const { r, ctx, base } = await spawnWithCounts({ stdout: "0\t7\n" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(base, "origin/main");
  assert.equal(r.ref.data.base, "origin/main");
  assert.equal(
    ctx.calls.some((c) => c.argv.includes("fetch")),
    false,
  );
});

test("plan:HO-1a-15 a base that is current, ahead, diverged or has no origin counterpart is used as given", async () => {
  for (const counts of [
    { stdout: "0\t0\n" },
    { stdout: "3\t0\n" },
    { stdout: "2\t5\n" },
    { exit: 128, stdout: "" },
  ]) {
    const { r, base } = await spawnWithCounts(counts);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(base, "main", JSON.stringify(counts));
    assert.equal(r.ref.data.base, undefined);
  }
  const { r, base } = await spawnWithCounts(
    {},
    { ...NEW_WT, base: "origin/main" },
  );
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(base, "origin/main");
  assert.equal(r.ref.data.base, undefined);
});

test("plan:HO-1a-11 a new worktree on an existing branch is invalid and nothing is created", async () => {
  const p = await plugin({ platform: "linux" });
  const ctx = fakeCtx([{ match: "git", stdout: "4b825dc6\n" }]);
  const r = await p.spawn(spawnParams({ placement: NEW_WT }), ctx);
  assert.equal(r.code, "invalid");
  assert.equal(r.field, "/placement/branch");
  assert.equal(ctx.calls.length, 1);
});

test("plan:FU-10-1 a worktree Orca made outside root is accepted and returned as ref.worktree", async () => {
  const p = await plugin({ platform: "linux" });
  const made = "/home/u/orca/workspaces/app/node22-4";
  const ctx = fakeCtx([
    { match: "git", exit: 1 },
    {
      match: "orca worktree create",
      stdout: { ok: true, result: { worktree: { path: made } } },
    },
    {
      match: "orca orchestration worker-start",
      stdout: {
        ok: true,
        result: { ...RECEIPT.result, workspace: `941e7e62::${made}` },
      },
    },
  ]);
  const r = await p.spawn(spawnParams({ placement: NEW_WT }), ctx);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.ref.worktree, made);
  assert.equal(ctx.calls[3].argv[6], `path:${made}`);
  assert.equal(
    ctx.calls.some((c) => c.argv.includes("rm")),
    false,
  );
});

test("plan:HO-1a-13 a failed start after the worktree was made names the worktree and branch", async () => {
  const p = await plugin({ platform: "linux" });
  const ctx = fakeCtx([
    { match: "git", exit: 1 },
    {
      match: "orca worktree create",
      stdout: {
        ok: true,
        result: { worktree: { path: "/w/orca/app/node22-4" } },
      },
    },
    {
      match: "orca orchestration worker-start",
      exit: 1,
      stdout: { ok: false, error: { code: "boom", message: "no" } },
    },
  ]);
  const r = await p.spawn(spawnParams({ placement: NEW_WT }), ctx);
  assert.equal(r.code, "unavailable");
  assert.match(r.reason, /\/w\/orca\/app\/node22-4/);
  assert.match(r.reason, /plexus\/node22-4/);
});

/** @param {string} id @param {string} verdict @param {string} activity */
const row = (id, verdict, activity) => ({
  dispatchId: id,
  taskId: `task_${id}`,
  runId: "run_77",
  agentTerminalHandle: `structworker_${id}`,
  projection: {
    dispatchId: id,
    workspace: { id: `r::/w/${id}` },
    stage: { activity },
    liveness: { verdict },
  },
});

test("plan:HO-1a-14 list follows every page and maps Orca's liveness", async () => {
  const p = await plugin({
    env: { ORCA_TERMINAL_HANDLE: "term_server", PATH: "/bin" },
  });
  const ctx = fakeCtx([
    {
      match: "orca orchestration worker-list --json --full --cursor c2",
      stdout: {
        ok: true,
        result: {
          workers: [row("c", "exited", "unknown")],
          page: { nextCursor: null },
        },
      },
    },
    {
      match: "orca orchestration worker-list --json --full",
      stdout: {
        ok: true,
        result: {
          workers: [row("a", "live", "working"), row("b", "live", "done")],
          page: { nextCursor: "c2" },
        },
      },
    },
  ]);
  const r = await p.list({}, ctx);
  assert.deepEqual(
    r.sessions.map((/** @type {any} */ s) => [s.ref.id, s.liveness]),
    [
      ["a", "running"],
      ["b", "idle"],
      ["c", "exited"],
    ],
  );
  assert.deepEqual(r.sessions[0].ref, {
    host: "orca",
    id: "a",
    name: "a",
    data: { run: "run_77", task: "task_a", handle: "structworker_a" },
  });
  const pages = ctx.calls.filter((/** @type {any} */ c) =>
    c.argv.includes("worker-list"),
  );
  assert.equal(pages.length, 2);
  for (const c of ctx.calls) {
    assert.ok("ORCA_TERMINAL_HANDLE" in c.options.env);
    assert.equal(c.options.env.ORCA_TERMINAL_HANDLE, undefined);
  }
});

test("plan:HO-1a-15 list fails as unavailable when Orca does", async () => {
  const p = await plugin();
  const r = await p.list(
    {},
    fakeCtx([{ match: "orca", exit: 1, stderr: "Orca is not running" }]),
  );
  assert.equal(r.code, "unavailable");
});

test("plan:HO-1a-16 whoami takes the chat session first, then the terminal", async () => {
  const p = await plugin();
  // FU-23: a terminal handle is first looked up in worker-list; none match.
  const empty = {
    ok: true,
    result: { workers: [], page: { nextCursor: null } },
  };
  const ctx = fakeCtx([
    { match: "orca orchestration worker-list", stdout: empty },
    { match: "orca orchestration worker-list", stdout: empty },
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
  const none = await p.whoami({ env: {}, pids: [1] }, ctx);
  assert.equal(none.code, "not_found");
  assert.equal(ctx.calls.length, 2);
});

test("plan:WT-1-2a folder files for a placement folder that does not exist are refused and nothing is created", async (t) => {
  const { rootDir } = await createTempFolders(t);
  const missing = path.join(rootDir, "other-data", "jobs", "j", "runs", "1");
  const p = await plugin({ platform: process.platform });
  const ctx = fakeCtx([]);
  const r = await p.spawn(
    spawnParams({
      placement: { kind: "folder", path: missing },
      folder_files: [{ path: SETTINGS, content: "{}" }],
    }),
    ctx,
  );
  assert.equal(r.code, "invalid");
  assert.match(r.reason, /does not exist/);
  assert.equal(ctx.calls.length, 0);
  await assert.rejects(fs.stat(path.join(rootDir, "other-data")));
});

test("plan:WT-1-2b a plain folder Orca does not know is added as a folder and the start is tried once more", async (t) => {
  const { rootDir } = await createTempFolders(t);
  const p = await plugin({ platform: process.platform });
  const unknown = {
    ok: false,
    error: { code: "selector_not_found", message: "No workspace matches" },
  };
  const ctx = fakeCtx([
    { match: "orca orchestration worker-start", exit: 1, stdout: unknown },
    {
      match: `orca repo add --path ${rootDir} --kind folder`,
      stdout: { ok: true, result: {} },
    },
    { match: "orca orchestration worker-start", stdout: RECEIPT },
  ]);
  const r = await p.spawn(
    spawnParams({ placement: { kind: "folder", path: rootDir } }),
    ctx,
  );
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(
    ctx.calls.map((c) => c.argv.slice(1, 3).join(" ")),
    ["orchestration worker-start", "repo add", "orchestration worker-start"],
  );
  assert.equal(ctx.calls[2].options.stdin, PROMPT);
});

test("plan:WT-1-2c a git checkout Orca does not know is not added", async (t) => {
  const { rootDir } = await createTempFolders(t);
  await fs.mkdir(path.join(rootDir, ".git"));
  const p = await plugin({ platform: process.platform });
  const ctx = fakeCtx([
    {
      match: "orca orchestration worker-start",
      exit: 1,
      stdout: {
        ok: false,
        error: { code: "selector_not_found", message: "No workspace" },
      },
    },
  ]);
  const r = await p.spawn(
    spawnParams({ placement: { kind: "folder", path: rootDir } }),
    ctx,
  );
  assert.equal(r.ok, false);
  assert.match(r.reason, /selector_not_found/);
  assert.equal(ctx.calls.length, 1);
});

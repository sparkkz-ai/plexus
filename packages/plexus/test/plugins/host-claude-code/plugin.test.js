// HC-1a: host-claude-code spawn, list and whoami by pid (plugin/host.md 7,
// SCR-017), with an injected exec, environment and home folder.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import {
  agentLiveness,
  createPlugin,
  mergeSessions,
  parseBackgrounded,
} from "../../../plugins/host-claude-code/src/plugin.js";
import { createTempFolders } from "../../helpers/index.js";

const PROMPT = "Run `plexus role worker`, then do the brief.";
const ARGV = Object.freeze([
  "claude",
  "--bg",
  "--name",
  "node22-3",
  "--model",
  "sonnet",
  "--settings",
  "/d/.plexus/permissions/runtime-claude-code/worker/settings.json",
  "--",
  PROMPT,
]);
const BACKGROUNDED =
  "backgrounded · 5092f015 · node22-3\n  claude agents             list sessions\n";

/** @param {any} [over] */
function spawnParams(over = {}) {
  return {
    session: "01KCC00000000000000000000S1",
    role: "worker",
    name: "node22-3",
    prompt: PROMPT,
    placement: { kind: "folder", path: "/w/app-node22" },
    runtime: {
      name: "claude-code",
      agent: "claude",
      model: "sonnet",
      argv: [...ARGV],
      env: { DISABLE_AUTOUPDATER: "1" },
    },
    env: { PLEXUS_TOKEN: "pxa_token_1" },
    keep_open: false,
    ...over,
  };
}

/**
 * A ctx whose exec answers from `answers` (by argv[1]) and records calls.
 * @param {Record<string, {exit?: number, stdout?: string, stderr?: string} | Error>} answers
 */
function fakeCtx(answers) {
  /** @type {{argv: string[], options: any}[]} */
  const calls = [];
  return {
    calls,
    /** @param {string[]} argv @param {any} [options] */
    async exec(argv, options) {
      calls.push({ argv, options });
      const a = answers[argv[1]];
      if (a instanceof Error) throw a;
      if (!a) throw new Error(`unexpected command ${argv.join(" ")}`);
      return {
        exit: a.exit ?? 0,
        stdout: a.stdout ?? "",
        stderr: a.stderr ?? "",
      };
    },
  };
}

/** @param {any} [over] */
async function plugin(over = {}) {
  const p = createPlugin({
    env: {},
    homedir: "/nonexistent-home",
    packageDir: "/pkg",
    ...over,
  });
  await p.init({ config: over.config ?? {} });
  return p;
}

/** @param {string} dir @param {Record<string, any>} records */
async function writeRecords(dir, records) {
  await fs.mkdir(dir, { recursive: true });
  for (const [file, rec] of Object.entries(records)) {
    await fs.writeFile(
      path.join(dir, file),
      typeof rec === "string" ? rec : JSON.stringify(rec),
    );
  }
}

test("plan:HC-1a-1 spawn runs runtime.argv unchanged in the placement folder and returns the printed id", async () => {
  const p = await plugin();
  const ctx = fakeCtx({ "--bg": { stdout: BACKGROUNDED } });
  const r = await p.spawn(spawnParams(), ctx);
  assert.deepEqual(r, {
    ok: true,
    ref: { host: "claude-code", id: "5092f015", name: "node22-3" },
  });
  assert.equal(ctx.calls.length, 1);
  assert.deepEqual(ctx.calls[0].argv, ARGV);
  assert.equal(ctx.calls[0].options.cwd, "/w/app-node22");
  assert.equal(ctx.calls[0].options.stdin, undefined);
  assert.deepEqual(ctx.calls[0].options.env, {
    DISABLE_AUTOUPDATER: "1",
    PLEXUS_TOKEN: "pxa_token_1",
  });
});

test("plan:HC-1a-2 spawn gives the session env exactly and no session-identity variable it did not receive (H2)", async () => {
  const own = {
    PATH: "/usr/bin",
    CLAUDECODE: "1",
    CLAUDE_CONFIG_DIR: "/c",
    ORCA_AGENT_SESSION_ID: "x",
    TMUX: "/tmp/tmux",
    TERM_SESSION_ID: "t",
    VSCODE_PID: "9",
  };
  const p = await plugin({ env: own, platform: "linux" });
  const ctx = fakeCtx({ "--bg": { stdout: BACKGROUNDED } });
  const params = spawnParams({
    env: { PLEXUS_TOKEN: "pxa_token_1", CLAUDE_CODE_SIMPLE: "1" },
  });
  params.runtime.env = {
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_ENTRYPOINT: "plexus",
    PLEXUS_TOKEN: "from-runtime",
  };
  assert.equal((await p.spawn(params, ctx)).ok, true);
  const env = ctx.calls[0].options.env;
  assert.equal(env.PLEXUS_TOKEN, "pxa_token_1");
  assert.equal(env.CLAUDE_CODE_SIMPLE, "1");
  assert.equal(env.DISABLE_AUTOUPDATER, "1");
  assert.equal(env.CLAUDE_CODE_ENTRYPOINT, undefined);
  for (const k of [
    "CLAUDECODE",
    "CLAUDE_CONFIG_DIR",
    "ORCA_AGENT_SESSION_ID",
    "TMUX",
    "TERM_SESSION_ID",
    "VSCODE_PID",
  ]) {
    assert.ok(Object.hasOwn(env, k), `${k} is unset explicitly`);
    assert.equal(env[k], undefined, k);
  }
  assert.equal(Object.hasOwn(env, "PATH"), false);
});

test("plan:HC-1a-3 on Windows identity names match without regard to case", async () => {
  const p = await plugin({
    env: { Claude_Session: "s", tmux_pane: "%1", Path: "C:\\Windows" },
    platform: "win32",
  });
  const ctx = fakeCtx({ "--bg": { stdout: BACKGROUNDED } });
  const params = spawnParams({
    placement: { kind: "worktree", path: "C:\\w\\app-node22" },
    env: { PLEXUS_TOKEN: "pxa_token_1", CLAUDE_SESSION: "given" },
  });
  params.runtime.env = { claude_code_x: "1" };
  assert.equal((await p.spawn(params, ctx)).ok, true);
  const env = ctx.calls[0].options.env;
  assert.equal(ctx.calls[0].options.cwd, "C:\\w\\app-node22");
  assert.equal(env.CLAUDE_SESSION, "given");
  assert.equal(Object.hasOwn(env, "Claude_Session"), false);
  assert.ok(Object.hasOwn(env, "tmux_pane"));
  assert.equal(env.tmux_pane, undefined);
  assert.equal(Object.hasOwn(env, "claude_code_x"), false);
});

test("plan:HC-1a-4 a prompt left out of argv goes on stdin verbatim", async () => {
  const p = await plugin();
  const ctx = fakeCtx({ "--bg": { stdout: BACKGROUNDED } });
  const long = `- ${"x".repeat(8500)}\nend`;
  const params = spawnParams({ prompt: long });
  params.runtime.argv = ARGV.slice(0, -2);
  assert.equal((await p.spawn(params, ctx)).ok, true);
  assert.equal(ctx.calls[0].options.stdin, long);
});

test("plan:HC-1a-5 spawn failures", async () => {
  const p = await plugin();
  const failing = fakeCtx({
    "--bg": {
      exit: 1,
      stderr: "Workspace not trusted. Run `claude` in /w once\nmore",
    },
  });
  const r1 = await p.spawn(spawnParams(), failing);
  assert.equal(r1.ok, false);
  assert.equal(r1.code, "unavailable");
  assert.match(String(r1.reason), /exited 1: Workspace not trusted/);

  const silent = fakeCtx({ "--bg": { stdout: "something else\n" } });
  assert.equal((await p.spawn(spawnParams(), silent)).code, "unavailable");

  const missing = fakeCtx({ "--bg": new Error("spawn claude ENOENT") });
  assert.equal((await p.spawn(spawnParams(), missing)).code, "unavailable");

  const none = fakeCtx({});
  const cases = [
    [
      spawnParams({
        placement: {
          kind: "new_worktree",
          repo: "/r",
          branch: "b",
          root: "relative/w",
        },
      }),
      "invalid",
    ],
    [
      spawnParams({
        folder_files: [{ path: ".claude/settings.local.json", content: "{}" }],
      }),
      "invalid",
    ],
    [
      spawnParams({ placement: { kind: "folder", path: "relative/dir" } }),
      "invalid",
    ],
    [
      spawnParams({ runtime: { name: "other", model: "m", argv: ["x"] } }),
      "invalid",
    ],
    [spawnParams({ runtime: { name: "claude-code", model: "m" } }), "invalid"],
    [spawnParams({ env: { PLEXUS_TOKEN: 1 } }), "invalid"],
    [spawnParams({ name: "" }), "invalid"],
  ];
  for (const [params, code] of cases) {
    const r = await p.spawn(params, none);
    assert.equal(r.code, code, JSON.stringify(params));
  }
  assert.equal(none.calls.length, 0, "a refused spawn runs nothing");
});

test("plan:HC-1a-6 parseBackgrounded reads the id and name of the first matching line", () => {
  assert.deepEqual(parseBackgrounded(BACKGROUNDED), {
    id: "5092f015",
    name: "node22-3",
  });
  assert.deepEqual(
    parseBackgrounded("\r\nbackgrounded · 77d7221b · job one\r\n"),
    { id: "77d7221b", name: "job one" },
  );
  assert.equal(parseBackgrounded("backgrounded 5092f015 node22-3"), null);
  assert.equal(parseBackgrounded(""), null);
});

test("plan:HC-1a-7 agents entries map busy to running, idle and blocked to idle, stopped or no pid to exited", () => {
  assert.equal(
    agentLiveness({ pid: 1, status: "busy", state: "working" }),
    "running",
  );
  assert.equal(
    agentLiveness({ pid: 1, status: "idle", state: "working" }),
    "idle",
  );
  assert.equal(
    agentLiveness({ pid: 1, status: "idle", state: "blocked" }),
    "idle",
  );
  for (const state of ["stopped", "done", "failed"])
    assert.equal(agentLiveness({ id: "a", state }), "exited", state);
  assert.equal(agentLiveness({ id: "a" }), "exited");
  assert.equal(agentLiveness({ id: "a", pid: 3 }), "running");
});

test("plan:HC-1b-18 done and failed describe the last turn: a live entry maps by status; only stopped or no pid is exited (HC-2 live run)", () => {
  for (const state of ["done", "failed"]) {
    assert.equal(
      agentLiveness({ pid: 54124, status: "idle", state }),
      "idle",
      state,
    );
    assert.equal(
      agentLiveness({ pid: 54124, status: "busy", state }),
      "running",
      state,
    );
    assert.equal(agentLiveness({ status: "idle", state }), "exited", state);
  }
  assert.equal(
    agentLiveness({ pid: 54124, status: "idle", state: "stopped" }),
    "exited",
  );
  assert.equal(
    agentLiveness({ pid: 31203, status: "idle", state: "blocked" }),
    "idle",
  );
  assert.equal(
    agentLiveness({ kind: "interactive", status: "idle", pid: 3467 }),
    "idle",
  );
  assert.equal(
    agentLiveness({ kind: "interactive", status: "busy", pid: 3467 }),
    "running",
  );
});

test("plan:HC-1a-8 list merges agents and records; a record whose process is gone is exited", async (t) => {
  const { rootDir } = await createTempFolders(t);
  const home = path.join(rootDir, "home");
  const dir = path.join(home, ".claude", "sessions");
  await writeRecords(dir, {
    "41001.json": {
      pid: 41001,
      sessionId: "5092f015-u",
      jobId: "5092f015",
      name: "node22-3",
    },
    "41002.json": { pid: 41002, sessionId: "b1be932e-u", name: "plexus" },
    "41003.json": {
      pid: 41003,
      sessionId: "c0ffee12-u",
      jobId: "c0ffee12",
      name: "node20-2",
    },
    "41005.json": { pid: 41005, sessionId: "deadbeef-u" },
    "41006.json": "not json",
    "41001.abc.key": { peerToken: "t" },
    "notes.json": { sessionId: "x" },
  });
  const agents = [
    {
      pid: 41001,
      id: "5092f015",
      kind: "background",
      sessionId: "5092f015-u",
      name: "node22-3",
      status: "busy",
      state: "working",
    },
    {
      pid: 41004,
      id: "30754a55",
      kind: "background",
      sessionId: "30754a55-u",
      name: "review-7f3a",
      status: "idle",
      state: "blocked",
    },
    {
      pid: 41002,
      kind: "interactive",
      sessionId: "b1be932e-u",
      name: "plexus",
      status: "idle",
    },
    {
      id: "77d7221b",
      kind: "background",
      sessionId: "77d7221b-u",
      name: "node21-1",
      state: "done",
    },
  ];
  const p = await plugin({ homedir: home });
  const ctx = fakeCtx({ agents: { stdout: JSON.stringify(agents) } });
  const r = await p.list({}, ctx);
  assert.deepEqual(ctx.calls[0].argv, ["claude", "agents", "--all", "--json"]);
  assert.deepEqual(r, {
    ok: true,
    sessions: [
      {
        ref: { host: "claude-code", id: "5092f015", name: "node22-3" },
        liveness: "running",
      },
      {
        ref: { host: "claude-code", id: "30754a55", name: "review-7f3a" },
        liveness: "idle",
      },
      {
        ref: { host: "claude-code", id: "b1be932e-u", name: "plexus" },
        liveness: "idle",
      },
      {
        ref: { host: "claude-code", id: "77d7221b", name: "node21-1" },
        liveness: "exited",
      },
      {
        ref: { host: "claude-code", id: "c0ffee12", name: "node20-2" },
        liveness: "exited",
      },
      {
        ref: { host: "claude-code", id: "deadbeef-u", name: "deadbeef-u" },
        liveness: "exited",
      },
    ],
  });
});

test("plan:HC-1a-9 list fails with unavailable when claude agents fails, and copes with no sessions folder", async () => {
  const p = await plugin({
    config: {
      claude_bin: "/opt/claude",
    },
  });
  for (const answer of [
    { exit: 1, stderr: "boom" },
    { stdout: "not json" },
    { stdout: "{}" },
    new Error("spawn ENOENT"),
  ]) {
    const r = await p.list({}, fakeCtx({ agents: answer }));
    assert.equal(r.ok, false);
    assert.equal(r.code, "unavailable");
  }
  const ctx = fakeCtx({ agents: { stdout: "[]\n" } });
  assert.deepEqual(await p.list({}, ctx), { ok: true, sessions: [] });
  assert.equal(ctx.calls[0].argv[0], "/opt/claude");
  assert.deepEqual(mergeSessions([{ status: "busy" }], []), []);
});

test("plan:HC-1a-10 whoami returns the first pid with a session record, its jobId else its sessionId as the ref id", async (t) => {
  const { rootDir } = await createTempFolders(t);
  const home = path.join(rootDir, "home");
  const dir = path.join(home, ".claude", "sessions");
  await writeRecords(dir, {
    "41002.json": { pid: 41002, sessionId: "b1be932e-u", name: "plexus" },
    "41001.json": {
      pid: 41001,
      sessionId: "5092f015-u",
      jobId: "5092f015",
      name: "node22-3",
    },
    "41008.json": { pid: 41008, sessionId: "unnamed-u" },
  });
  const p = await plugin({ homedir: home });
  assert.deepEqual(await p.whoami({ env: {}, pids: [52000, 41002, 41001] }), {
    ok: true,
    ref: { host: "claude-code", id: "b1be932e-u", name: "plexus" },
    pid: 41002,
  });
  assert.deepEqual(await p.whoami({ env: {}, pids: [41001] }), {
    ok: true,
    ref: { host: "claude-code", id: "5092f015", name: "node22-3" },
    pid: 41001,
  });
  assert.deepEqual((await p.whoami({ env: {}, pids: [41008] })).ref, {
    host: "claude-code",
    id: "unnamed-u",
    name: "unnamed-u",
  });
  for (const params of [
    { env: {}, pids: [] },
    { env: {} },
    { env: {}, pids: [0, -1, 52000] },
  ])
    assert.equal((await p.whoami(params)).code, "not_found");
  assert.equal((await p.whoami({ env: {}, pids: ["41002"] })).code, "invalid");
  assert.equal((await p.whoami({ env: [] })).code, "invalid");
});

test("plan:FU-2-1 the plugin always reads ~/.claude/sessions: no sessions_dir setting, and CLAUDE_CONFIG_DIR is ignored (SCR-036)", async (t) => {
  const schema = JSON.parse(
    await fs.readFile(
      new URL(
        "../../../plugins/host-claude-code/config.schema.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(Object.keys(schema.properties), ["claude_bin"]);

  const { rootDir } = await createTempFolders(t);
  const home = path.join(rootDir, "home");
  const cfg = path.join(rootDir, "cfg");
  await writeRecords(path.join(home, ".claude", "sessions"), {
    "41002.json": { pid: 41002, sessionId: "home-u", name: "home" },
  });
  await writeRecords(path.join(cfg, "sessions"), {
    "41001.json": { pid: 41001, sessionId: "cfg-u", name: "cfg" },
  });
  const p = await plugin({
    homedir: home,
    env: { CLAUDE_CONFIG_DIR: cfg },
    config: { sessions_dir: path.join(cfg, "sessions") },
  });
  assert.deepEqual(await p.whoami({ env: {}, pids: [41001, 41002] }), {
    ok: true,
    ref: { host: "claude-code", id: "home-u", name: "home" },
    pid: 41002,
  });
  const ctx = fakeCtx({ agents: { stdout: "[]" } });
  const r = await p.list({}, ctx);
  assert.deepEqual(r.sessions, [
    {
      ref: { host: "claude-code", id: "home-u", name: "home" },
      liveness: "exited",
    },
  ]);
});

test("plan:FU-2-2 claude agents and claude stop run with no CLAUDE_CONFIG_DIR (SCR-036)", async (t) => {
  const { rootDir } = await createTempFolders(t);
  const home = path.join(rootDir, "home");
  await writeRecords(path.join(home, ".claude", "sessions"), {
    "41001.json": { pid: 41001, sessionId: "u1", jobId: "5092f015" },
  });
  const p = await plugin({
    homedir: home,
    config: { sessions_dir: path.join(rootDir, "other", "sessions") },
  });
  const agents = [
    { pid: 41001, id: "5092f015", kind: "background", status: "busy" },
  ];
  const ctx = fakeCtx({
    agents: { stdout: JSON.stringify(agents) },
    stop: { stdout: "stopped\n" },
  });
  await p.list({}, ctx);
  const ref = { host: "claude-code", id: "5092f015", name: "n" };
  assert.deepEqual(
    await p.release({ ref, children: "keep", worktree: "keep" }, ctx),
    { ok: true },
  );
  assert.deepEqual(
    ctx.calls.map((c) => c.argv),
    [
      ["claude", "agents", "--all", "--json"],
      ["claude", "agents", "--all", "--json"],
      ["claude", "stop", "5092f015"],
    ],
  );
  for (const c of ctx.calls) assert.equal(c.options?.env, undefined);
});

test("plan:FU-2-3 whoami gives the record's jobId when it has one, else its sessionId, and its name, else the sessionId (SCR-038)", async (t) => {
  const { rootDir } = await createTempFolders(t);
  const home = path.join(rootDir, "home");
  await writeRecords(path.join(home, ".claude", "sessions"), {
    "41001.json": {
      pid: 41001,
      sessionId: "5092f015-u",
      jobId: "5092f015",
      name: "node22-3",
    },
    "41003.json": { pid: 41003, sessionId: "c0ffee12-u", jobId: "c0ffee12" },
    "41007.json": { pid: 41007, jobId: "77d7221b" },
    "41008.json": { pid: 41008, name: "no ids" },
  });
  const p = await plugin({ homedir: home });
  /** @param {number[]} pids */
  const who = async (pids) => (await p.whoami({ env: {}, pids })).ref;
  assert.deepEqual(await who([41001]), {
    host: "claude-code",
    id: "5092f015",
    name: "node22-3",
  });
  assert.deepEqual(await who([41003]), {
    host: "claude-code",
    id: "c0ffee12",
    name: "c0ffee12-u",
  });
  assert.deepEqual(await who([41008, 41007]), {
    host: "claude-code",
    id: "77d7221b",
    name: "77d7221b",
  });
});

test("plan:FU-2-4 spawn writes runtime.stdin, when given, to the process's stdin (SCR-038)", async () => {
  const p = await plugin();
  const ctx = fakeCtx({ "--bg": { stdout: BACKGROUNDED } });
  const short = spawnParams();
  short.runtime.stdin = "from the runtime\n";
  assert.equal((await p.spawn(short, ctx)).ok, true);
  assert.equal(ctx.calls[0].options.stdin, "from the runtime\n");

  const long = `- ${"x".repeat(8500)}\nend`;
  const left = spawnParams({ prompt: long });
  left.runtime.argv = ARGV.slice(0, -2);
  left.runtime.stdin = `${long}\n`;
  assert.equal((await p.spawn(left, ctx)).ok, true);
  assert.equal(ctx.calls[1].options.stdin, `${long}\n`);

  const bad = spawnParams();
  bad.runtime.stdin = 7;
  assert.deepEqual(await p.spawn(bad, ctx), {
    ok: false,
    code: "invalid",
    reason: "runtime.stdin must be a string",
    field: "/runtime/stdin",
  });
  assert.equal(ctx.calls.length, 2);
});

test("plan:FU-35-1 a working entry with no pid is a session that is starting: running", () => {
  assert.equal(agentLiveness({ id: "a", state: "working" }), "running");
});

test("plan:FU-35-2 a stopped entry is exited, with or without a pid", () => {
  assert.equal(agentLiveness({ id: "a", state: "stopped" }), "exited");
  assert.equal(
    agentLiveness({ id: "a", state: "stopped", pid: 7, status: "idle" }),
    "exited",
  );
});

test("plan:FU-35-3 a working entry with a pid keeps mapping by status", () => {
  assert.equal(
    agentLiveness({ pid: 19052, state: "working", status: "idle" }),
    "idle",
  );
  assert.equal(
    agentLiveness({ pid: 19052, state: "working", status: "busy" }),
    "running",
  );
});

test("plan:FU-35-4 a done entry with no pid stays exited", () => {
  assert.equal(
    agentLiveness({ id: "a", state: "done", status: "idle" }),
    "exited",
  );
});

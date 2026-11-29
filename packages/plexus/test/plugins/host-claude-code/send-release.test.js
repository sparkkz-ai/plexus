// HC-1b: host-claude-code send through the session socket, release without
// `claude rm`, worktree add and remove without `--force`, and takeover
// (plugin/host.md 2.2, 2.3, 4, 7; spikes/SP-3/FINDINGS.md). The socket
// writer, exec, environment and home folder are injected.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import {
  createPlugin,
  peerKeyFileName,
  sendFrames,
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
  "--",
  PROMPT,
]);
const BACKGROUNDED =
  "backgrounded · 5092f015 · node22-3\n  claude agents             list sessions\n";
const MAC_SOCKET = "/tmp/cc-socks/41001.sock";
const WIN_PIPE = "\\\\.\\pipe\\LOCAL\\cc-msg-09014bd0c0285db8ad026e1d3ec5d471";

const AGENTS = [
  {
    pid: 41001,
    id: "5092f015",
    kind: "background",
    sessionId: "5092f015-5951-448b-9944-85031f5cb38a",
    name: "node22-3",
    status: "busy",
    state: "working",
  },
  {
    pid: 41002,
    kind: "interactive",
    sessionId: "b1be932e-cc04-4612-b4cd-b0a9bbf5d4c2",
    name: "plexus",
    status: "idle",
  },
  {
    id: "77d7221b",
    kind: "background",
    sessionId: "77d7221b-0c1d-4e2f-8a9b-0123456789ab",
    name: "node21-1",
    state: "stopped",
  },
];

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
    },
    env: { PLEXUS_TOKEN: "pxa_token_1" },
    keep_open: false,
    ...over,
  };
}

/**
 * A ctx whose exec answers each call with the first answer whose `match`
 * prefix equals the start of argv, and records calls.
 * @param {[string[], {exit?: number, stdout?: string, stderr?: string} | Error][]} answers
 */
function fakeCtx(answers) {
  /** @type {{argv: string[], options: any}[]} */
  const calls = [];
  return {
    calls,
    /** @param {string[]} argv @param {any} [options] */
    async exec(argv, options) {
      calls.push({ argv, options });
      const hit = answers.find(([prefix]) =>
        prefix.every((v, i) => argv[i] === v),
      );
      if (!hit) throw new Error(`unexpected command ${argv.join(" ")}`);
      const a = hit[1];
      if (a instanceof Error) throw a;
      return {
        exit: a.exit ?? 0,
        stdout: a.stdout ?? "",
        stderr: a.stderr ?? "",
      };
    },
  };
}

/** @type {[string[], {stdout: string}]} */
const agentsAnswer = [
  ["claude", "agents", "--all", "--json"],
  { stdout: `${JSON.stringify(AGENTS)}\n` },
];

/** A socket writer that records what it is given. */
function fakeSocket(/** @type {Error | null} */ fail = null) {
  /** @type {{socketPath: string, payload: string}[]} */
  const writes = [];
  return {
    writes,
    /** @param {string} socketPath @param {string} payload */
    async writeSocket(socketPath, payload) {
      writes.push({ socketPath, payload });
      if (fail) throw fail;
    },
  };
}

/** @param {string} code */
function sysError(code) {
  return Object.assign(new Error(`connect ${code}`), { code });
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

/** @param {string} dir @param {Record<string, any>} files */
async function writeFiles(dir, files) {
  await fs.mkdir(dir, { recursive: true });
  for (const [file, content] of Object.entries(files)) {
    await fs.writeFile(
      path.join(dir, file),
      typeof content === "string" ? content : JSON.stringify(content),
    );
  }
}

/** A sessions folder with a background and an interactive record. */
async function sessionsFolder(/** @type {any} */ t) {
  const { rootDir } = await createTempFolders(t);
  const dir = path.join(rootDir, "sessions");
  await writeFiles(dir, {
    "41001.json": {
      pid: 41001,
      sessionId: "5092f015-5951-448b-9944-85031f5cb38a",
      jobId: "5092f015",
      name: "node22-3",
      messagingSocketPath: MAC_SOCKET,
    },
    [peerKeyFileName(41001, MAC_SOCKET, "darwin")]: {
      peerToken: "3c9a891a17ff8d8ee303696ce1e41c5f",
    },
    "41002.json": {
      pid: 41002,
      sessionId: "b1be932e-cc04-4612-b4cd-b0a9bbf5d4c2",
      name: "plexus",
      messagingSocketPath: "/tmp/cc-socks/41002.sock",
    },
    "41002.0123abcd.key": { peerToken: "f00dfeedf00dfeedf00dfeedf00dfeed" },
    "41003.json": {
      pid: 41003,
      sessionId: "c0ffee12-u",
      jobId: "c0ffee12",
      name: "node20-2",
    },
    "41004.json": {
      pid: 41004,
      sessionId: "30754a55-u",
      jobId: "30754a55",
      messagingSocketPath: "/tmp/cc-socks/41004.sock",
    },
    "41005.json": {
      pid: 41005,
      sessionId: "aaaa0000-u",
      jobId: "aaaa0000",
      messagingSocketPath: "/tmp/cc-socks/41005.sock",
    },
    [peerKeyFileName(41005, "/tmp/cc-socks/41005.sock", "darwin")]: {
      procStartFt: "1",
    },
  });
  return dir;
}

const SEND_REF = { host: "claude-code", id: "5092f015", name: "node22-3" };

test("plan:HC-1b-1 the peer key file name is the pid and the SHA-256 of the canonical socket path (SP-3 vectors)", () => {
  assert.equal(
    peerKeyFileName(49209, "/tmp/cc-socks/49209.sock", "darwin"),
    "49209.696642f736a13eef07607f0fa15a9179d1f796e949d9aa4b90f10d967bc1cd19.key",
  );
  assert.equal(
    peerKeyFileName(24628, WIN_PIPE, "win32"),
    "24628.12c8172890fd62aeb85b8a357ab660997a7e51deb8542a8f249fbf52962f963e.key",
  );
});

test("plan:HC-1b-2 sendFrames is the auth line then the user line, each newline-terminated", () => {
  const text = 'Mail from "node22": rebase done – see #12 \\ ok';
  const payload = sendFrames("tok", text);
  assert.ok(payload.endsWith("\n"));
  const lines = payload.split("\n");
  assert.equal(lines.length, 3);
  assert.equal(lines[2], "");
  assert.deepEqual(JSON.parse(lines[0]), { type: "auth", token: "tok" });
  assert.deepEqual(JSON.parse(lines[1]), {
    type: "user",
    message: { role: "user", content: text },
  });
});

test("plan:HC-1b-3 send finds the record by jobId or sessionId and writes the frames to its socket with its key", async (t) => {
  const dir = await sessionsFolder(t);
  const sock = fakeSocket();
  const p = await plugin({
    config: { sessions_dir: dir },
    // The running platform: the sessions folder is a real temp folder. The
    // key names of these POSIX socket paths are the same on every platform.
    platform: process.platform,
    writeSocket: sock.writeSocket,
  });
  const ctx = fakeCtx([]);
  const text = "Plexus: 1 new message in your mailbox";
  assert.deepEqual(await p.send({ ref: SEND_REF, text }, ctx), { ok: true });
  assert.deepEqual(sock.writes, [
    {
      socketPath: MAC_SOCKET,
      payload: sendFrames("3c9a891a17ff8d8ee303696ce1e41c5f", text),
    },
  ]);
  // The interactive session has no jobId: matched by sessionId; its only
  // key file is used.
  const ref = {
    host: "claude-code",
    id: "b1be932e-cc04-4612-b4cd-b0a9bbf5d4c2",
    name: "plexus",
  };
  assert.deepEqual(await p.send({ ref, text }, ctx), { ok: true });
  assert.deepEqual(sock.writes[1], {
    socketPath: "/tmp/cc-socks/41002.sock",
    payload: sendFrames("f00dfeedf00dfeedf00dfeedf00dfeed", text),
  });
  assert.equal(ctx.calls.length, 0, "send runs no command");
});

test("plan:HC-1b-4 send returns not_found for an unknown ref, a record with no socket or no key, and an absent socket", async (t) => {
  const dir = await sessionsFolder(t);
  /** @param {Error | null} fail */
  const make = async (fail) => {
    const sock = fakeSocket(fail);
    const p = await plugin({
      config: { sessions_dir: dir },
      // The running platform: the sessions folder is a real temp folder.
      platform: process.platform,
      writeSocket: sock.writeSocket,
    });
    return { p, sock };
  };
  const { p, sock } = await make(null);
  const text = "wake";
  for (const id of ["plexus-kit-unknown", "c0ffee12", "30754a55"]) {
    const r = await p.send(
      { ref: { host: "claude-code", id, name: id }, text },
      fakeCtx([]),
    );
    assert.equal(r.ok, false, id);
    assert.equal(r.code, "not_found", id);
  }
  assert.equal(sock.writes.length, 0, "nothing is written without a socket");
  for (const code of ["ENOENT", "ECONNREFUSED"]) {
    const m = await make(sysError(code));
    const r = await m.p.send({ ref: SEND_REF, text }, fakeCtx([]));
    assert.equal(r.code, "not_found", code);
  }
  const broken = await make(sysError("EPIPE"));
  assert.equal(
    (await broken.p.send({ ref: SEND_REF, text }, fakeCtx([]))).code,
    "unavailable",
  );
  // A key file without a peerToken is a format mismatch.
  const r = await p.send(
    { ref: { host: "claude-code", id: "aaaa0000", name: "x" }, text },
    fakeCtx([]),
  );
  assert.equal(r.code, "unavailable");
  // A key file that is present but not JSON is a format mismatch too.
  const sock41006 = "/tmp/cc-socks/41006.sock";
  await writeFiles(dir, {
    "41006.json": {
      pid: 41006,
      sessionId: "bbbb0000-u",
      jobId: "bbbb0000",
      messagingSocketPath: sock41006,
    },
    [peerKeyFileName(41006, sock41006)]: "{not json",
  });
  const malformed = await p.send(
    { ref: { host: "claude-code", id: "bbbb0000", name: "y" }, text },
    fakeCtx([]),
  );
  assert.equal(malformed.code, "unavailable");
  assert.equal(sock.writes.length, 0, "nothing is written without a token");
});

test("plan:HC-1b-5 send checks its params", async (t) => {
  const dir = await sessionsFolder(t);
  const sock = fakeSocket();
  const p = await plugin({
    config: { sessions_dir: dir },
    writeSocket: sock.writeSocket,
  });
  for (const params of [
    null,
    {},
    { ref: SEND_REF },
    { ref: SEND_REF, text: "" },
    { ref: SEND_REF, text: "two\nlines" },
    { ref: SEND_REF, text: "x".repeat(501) },
    { ref: { host: "claude-code", name: "n" }, text: "x" },
    { ref: "5092f015", text: "x" },
  ]) {
    const r = await p.send(params, fakeCtx([]));
    assert.equal(r.code, "invalid", JSON.stringify(params));
  }
  assert.equal(sock.writes.length, 0);
});

test("plan:HC-1b-6 send prefers the key named from the canonical socket path (a Windows pipe path) over another key of the pid", async (t) => {
  const { rootDir } = await createTempFolders(t);
  const dir = path.join(rootDir, "sessions");
  await writeFiles(dir, {
    "24628.json": {
      pid: 24628,
      sessionId: "b1be932e-u",
      jobId: "b1be932e",
      messagingSocketPath: WIN_PIPE,
    },
    "24628.0000.key": { peerToken: "stale" },
    [peerKeyFileName(24628, WIN_PIPE)]: {
      peerToken: "3c9a891a17ff8d8ee303696ce1e41c5f",
    },
  });
  const sock = fakeSocket();
  const p = await plugin({
    config: { sessions_dir: dir },
    // The running platform: a real temp folder has no win32 spelling on POSIX.
    // On Windows the pipe path is canonicalised as Claude Code does.
    platform: process.platform,
    writeSocket: sock.writeSocket,
  });
  const ref = { host: "claude-code", id: "b1be932e", name: "w" };
  assert.deepEqual(await p.send({ ref, text: "hi" }, fakeCtx([])), {
    ok: true,
  });
  assert.deepEqual(sock.writes, [
    {
      socketPath: WIN_PIPE,
      payload: sendFrames("3c9a891a17ff8d8ee303696ce1e41c5f", "hi"),
    },
  ]);
});

test("plan:HC-1b-7 release stops a live background session with claude stop <jobId>, never claude rm", async (t) => {
  const dir = await sessionsFolder(t);
  const p = await plugin({ config: { sessions_dir: dir } });
  const ctx = fakeCtx([
    agentsAnswer,
    [["claude", "stop", "5092f015"], { stdout: "stopped 5092f015\n" }],
  ]);
  for (const children of ["keep", "stop"]) {
    ctx.calls.length = 0;
    const r = await p.release(
      {
        ref: {
          host: "claude-code",
          id: "5092f015-5951-448b-9944-85031f5cb38a",
          name: "node22-3",
        },
        children,
        worktree: "keep",
      },
      ctx,
    );
    assert.deepEqual(r, { ok: true }, children);
    assert.deepEqual(
      ctx.calls.map((c) => c.argv),
      [
        ["claude", "agents", "--all", "--json"],
        ["claude", "stop", "5092f015"],
      ],
    );
  }
});

test("plan:HC-1b-8 release with worktree: remove stops, then runs git worktree remove without --force or a branch deletion (H8)", async (t) => {
  const dir = await sessionsFolder(t);
  const p = await plugin({ config: { sessions_dir: dir } });
  const ctx = fakeCtx([
    agentsAnswer,
    [["claude", "stop", "5092f015"], { stdout: "stopped 5092f015\n" }],
    [["git"], { stdout: "" }],
  ]);
  const ref = {
    host: "claude-code",
    id: "5092f015",
    name: "node22-3",
    worktree: "/w/.worktrees/node22-3",
    data: { repo: "/w/app" },
  };
  assert.deepEqual(
    await p.release({ ref, children: "keep", worktree: "remove" }, ctx),
    { ok: true },
  );
  const argvs = ctx.calls.map((c) => c.argv);
  assert.deepEqual(argvs, [
    ["claude", "agents", "--all", "--json"],
    ["claude", "stop", "5092f015"],
    ["git", "-C", "/w/app", "worktree", "remove", "/w/.worktrees/node22-3"],
  ]);
  for (const argv of argvs) {
    assert.ok(!argv.includes("--force"));
    assert.ok(!argv.includes("rm"));
    assert.ok(!argv.includes("branch"));
  }
});

test("plan:HC-1b-9 release refuses, running no stop, for a live session Claude Code cannot stop (no jobId) (H7, host.md 4)", async (t) => {
  const dir = await sessionsFolder(t);
  const p = await plugin({ config: { sessions_dir: dir } });
  const ctx = fakeCtx([agentsAnswer]);
  const r = await p.release(
    {
      ref: {
        host: "claude-code",
        id: "b1be932e-cc04-4612-b4cd-b0a9bbf5d4c2",
        name: "plexus",
      },
      children: "keep",
      worktree: "remove",
    },
    ctx,
  );
  assert.equal(r.ok, false);
  assert.equal(r.code, "refused");
  assert.match(String(r.reason), /close/i);
  assert.deepEqual(
    ctx.calls.map((c) => c.argv),
    [["claude", "agents", "--all", "--json"]],
  );
});

test("plan:HC-1b-10 release of an exited session is ok without a stop; of an unknown ref, not_found", async (t) => {
  const dir = await sessionsFolder(t);
  const p = await plugin({ config: { sessions_dir: dir } });
  for (const id of ["77d7221b", "c0ffee12", "c0ffee12-u"]) {
    const ctx = fakeCtx([agentsAnswer]);
    const r = await p.release(
      {
        ref: { host: "claude-code", id, name: id },
        children: "keep",
        worktree: "keep",
      },
      ctx,
    );
    assert.deepEqual(r, { ok: true }, id);
    assert.equal(ctx.calls.length, 1, `${id}: only claude agents runs`);
  }
  // An exited session's worktree is still removed when asked.
  const ctx = fakeCtx([agentsAnswer, [["git"], {}]]);
  const removed = await p.release(
    {
      ref: {
        host: "claude-code",
        id: "77d7221b",
        name: "node21-1",
        worktree: "/w/.worktrees/node21-1",
        data: { repo: "/w/app" },
      },
      children: "keep",
      worktree: "remove",
    },
    ctx,
  );
  assert.deepEqual(removed, { ok: true });
  assert.deepEqual(ctx.calls[1].argv, [
    "git",
    "-C",
    "/w/app",
    "worktree",
    "remove",
    "/w/.worktrees/node21-1",
  ]);
  const unknown = fakeCtx([agentsAnswer]);
  const r = await p.release(
    {
      ref: { host: "claude-code", id: "plexus-kit-unknown", name: "x" },
      children: "keep",
      worktree: "keep",
    },
    unknown,
  );
  assert.equal(r.code, "not_found");
  assert.equal(unknown.calls.length, 1);
});

test("plan:HC-1b-11 release failures and params", async (t) => {
  const dir = await sessionsFolder(t);
  const p = await plugin({ config: { sessions_dir: dir } });
  const live = { host: "claude-code", id: "5092f015", name: "node22-3" };
  const keep = { children: "keep", worktree: "keep" };

  const agentsDown = fakeCtx([
    [["claude", "agents"], { exit: 1, stderr: "boom" }],
  ]);
  assert.equal(
    (await p.release({ ref: live, ...keep }, agentsDown)).code,
    "unavailable",
  );

  const stopFails = fakeCtx([
    agentsAnswer,
    [["claude", "stop"], { exit: 1, stderr: "No session matching" }],
    [["git"], {}],
  ]);
  const wt = { ...live, worktree: "/w/wt", data: { repo: "/w/app" } };
  const r1 = await p.release(
    { ref: wt, children: "keep", worktree: "remove" },
    stopFails,
  );
  assert.equal(r1.code, "unavailable");
  assert.equal(
    stopFails.calls.some((c) => c.argv[0] === "git"),
    false,
    "the worktree stays when the session did not stop",
  );

  const removeFails = fakeCtx([
    agentsAnswer,
    [["claude", "stop"], {}],
    [["git"], { exit: 128, stderr: "fatal: contains modified files" }],
  ]);
  const r2 = await p.release(
    { ref: wt, children: "keep", worktree: "remove" },
    removeFails,
  );
  assert.equal(r2.code, "unavailable");
  assert.match(String(r2.reason), /modified files/);

  const none = fakeCtx([]);
  for (const params of [
    null,
    {},
    { ref: live, children: "keep" },
    { ref: live, children: "all", worktree: "keep" },
    { ref: live, children: "keep", worktree: "delete" },
    { ref: { host: "claude-code", name: "x" }, ...keep },
    {
      ref: { ...live, worktree: "/w/wt" },
      children: "keep",
      worktree: "remove",
    },
    {
      ref: { ...live, worktree: "relative/wt", data: { repo: "/w/app" } },
      children: "keep",
      worktree: "remove",
    },
  ]) {
    const r = await p.release(params, none);
    assert.equal(r.code, "invalid", JSON.stringify(params));
  }
  assert.equal(none.calls.length, 0, "a refused release runs nothing");
});

test("plan:HC-1b-12 spawn with new_worktree adds a worktree on a new branch under root and runs there", async () => {
  const p = await plugin({ platform: "linux" });
  const ctx = fakeCtx([
    [["git", "-C", "/w/app", "rev-parse"], { exit: 1 }],
    [["git", "-C", "/w/app", "worktree", "add"], {}],
    [["claude", "--bg"], { stdout: BACKGROUNDED }],
  ]);
  const r = await p.spawn(
    spawnParams({
      placement: {
        kind: "new_worktree",
        repo: "/w/app",
        branch: "plexus/node22-3",
        base: "main",
        root: "/w/.worktrees",
      },
    }),
    ctx,
  );
  assert.deepEqual(r, {
    ok: true,
    ref: {
      host: "claude-code",
      id: "5092f015",
      name: "node22-3",
      worktree: "/w/.worktrees/node22-3",
      data: { repo: "/w/app" },
    },
  });
  assert.deepEqual(
    ctx.calls.map((c) => c.argv),
    [
      [
        "git",
        "-C",
        "/w/app",
        "rev-parse",
        "--verify",
        "--quiet",
        "refs/heads/plexus/node22-3",
      ],
      [
        "git",
        "-C",
        "/w/app",
        "worktree",
        "add",
        "-b",
        "plexus/node22-3",
        "/w/.worktrees/node22-3",
        "main",
      ],
      [...ARGV],
    ],
  );
  assert.equal(ctx.calls[2].options.cwd, "/w/.worktrees/node22-3");

  // No base: the repository HEAD.
  const win = await plugin({ platform: "win32" });
  const wctx = fakeCtx([
    [["git", "-C", "C:\\w\\app", "rev-parse"], { exit: 1 }],
    [["git", "-C", "C:\\w\\app", "worktree", "add"], {}],
    [["claude", "--bg"], { stdout: BACKGROUNDED }],
  ]);
  const wr = await win.spawn(
    spawnParams({
      placement: {
        kind: "new_worktree",
        repo: "C:\\w\\app",
        branch: "node22-3",
        root: "C:\\w\\worktrees",
      },
    }),
    wctx,
  );
  assert.equal(wr.ref.worktree, "C:\\w\\worktrees\\node22-3");
  assert.deepEqual(wctx.calls[1].argv, [
    "git",
    "-C",
    "C:\\w\\app",
    "worktree",
    "add",
    "-b",
    "node22-3",
    "C:\\w\\worktrees\\node22-3",
  ]);
});

test("plan:HC-1b-13 spawn with new_worktree on an existing branch is invalid and runs nothing more (H3)", async () => {
  const p = await plugin();
  const ctx = fakeCtx([
    [["git", "-C", "/w/app", "rev-parse"], { stdout: "4b825dc6\n" }],
  ]);
  const r = await p.spawn(
    spawnParams({
      placement: {
        kind: "new_worktree",
        repo: "/w/app",
        branch: "node22-3",
        root: "/w/.worktrees",
      },
    }),
    ctx,
  );
  assert.equal(r.ok, false);
  assert.equal(r.code, "invalid");
  assert.equal(r.field, "/placement/branch");
  assert.equal(ctx.calls.length, 1);
});

test("plan:HC-1b-14 new_worktree failures", async () => {
  const p = await plugin();
  const nw = {
    kind: "new_worktree",
    repo: "/w/app",
    branch: "node22-3",
    root: "/w/.worktrees",
  };
  const notRepo = fakeCtx([
    [
      ["git", "-C", "/w/app", "rev-parse"],
      { exit: 128, stderr: "fatal: not a git repository" },
    ],
  ]);
  assert.equal(
    (await p.spawn(spawnParams({ placement: nw }), notRepo)).code,
    "unavailable",
  );
  const addFails = fakeCtx([
    [["git", "-C", "/w/app", "rev-parse"], { exit: 1 }],
    [
      ["git", "-C", "/w/app", "worktree", "add"],
      { exit: 128, stderr: "fatal: '/w/.worktrees/node22-3' already exists" },
    ],
    [["claude"], { stdout: BACKGROUNDED }],
  ]);
  const r = await p.spawn(spawnParams({ placement: nw }), addFails);
  assert.equal(r.code, "unavailable");
  assert.match(String(r.reason), /already exists/);
  assert.equal(
    addFails.calls.some((c) => c.argv[0] === "claude"),
    false,
    "claude does not start without its worktree",
  );
  const none = fakeCtx([]);
  for (const [placement, field] of [
    [{ ...nw, repo: "relative" }, "/placement/repo"],
    [{ ...nw, root: "relative" }, "/placement/root"],
    [{ ...nw, branch: "" }, "/placement/branch"],
    [{ ...nw, base: 3 }, "/placement/base"],
    [{ ...nw, base: "--force" }, "/placement/base"],
    [{ ...nw, base: "-b" }, "/placement/base"],
  ]) {
    const res = await p.spawn(spawnParams({ placement }), none);
    assert.equal(res.code, "invalid", JSON.stringify(placement));
    assert.equal(res.field, field);
  }
  for (const name of ["a/b", "a\\b", "..", "."]) {
    const res = await p.spawn(spawnParams({ name, placement: nw }), none);
    assert.equal(res.code, "invalid", name);
  }
  assert.equal(none.calls.length, 0);

  // claude fails after the worktree was added: the reason names the
  // worktree folder and the branch left in place, so they can be found.
  const posix = await plugin({ platform: "linux" });
  for (const answer of [
    { exit: 1, stderr: "error: not logged in" },
    new Error("spawn claude ENOENT"),
  ]) {
    const late = fakeCtx([
      [["git", "-C", "/w/app", "rev-parse"], { exit: 1 }],
      [["git", "-C", "/w/app", "worktree", "add"], {}],
      [["claude"], answer],
    ]);
    const res = await posix.spawn(spawnParams({ placement: nw }), late);
    assert.equal(res.code, "unavailable", String(answer));
    assert.ok(
      String(res.reason).includes("/w/.worktrees/node22-3"),
      String(res.reason),
    );
    assert.ok(String(res.reason).includes("node22-3"), String(res.reason));
    assert.ok(
      String(res.reason).includes("branch node22-3"),
      String(res.reason),
    );
    assert.equal(
      late.calls.some((c) => c.argv.includes("remove")),
      false,
      "the worktree is left in place",
    );
  }
});

test("plan:HC-1b-15 spawn with takeover_of issues only the launch: there is no host-side routing (host.md 4, 7; H11)", async () => {
  const p = await plugin();
  const ctx = fakeCtx([[["claude", "--bg"], { stdout: BACKGROUNDED }]]);
  const takeover_of = {
    host: "claude-code",
    id: "c0ffee12",
    name: "node22-3",
  };
  const r = await p.spawn(spawnParams({ takeover_of }), ctx);
  assert.deepEqual(r, {
    ok: true,
    ref: { host: "claude-code", id: "5092f015", name: "node22-3" },
  });
  assert.deepEqual(
    ctx.calls.map((c) => c.argv),
    [[...ARGV]],
  );
  for (const bad of ["c0ffee12", { host: "claude-code", name: "x" }]) {
    const res = await p.spawn(spawnParams({ takeover_of: bad }), fakeCtx([]));
    assert.equal(res.code, "invalid");
    assert.equal(res.field, "/takeover_of");
  }
});

test("plan:HC-1b-16 spawn unsets the plugin's own PLEXUS_PLUGIN_* and PLEXUS_PROTOCOL in the launched environment (review:HC-1a#1)", async () => {
  const own = {
    PATH: "/usr/bin",
    PLEXUS_PLUGIN_ID: "host-claude-code",
    PLEXUS_PLUGIN_DIR: "/cache/plexus/plugins/host-claude-code",
    PLEXUS_PROTOCOL: "1",
  };
  const p = await plugin({ env: own, platform: "linux" });
  const ctx = fakeCtx([[["claude", "--bg"], { stdout: BACKGROUNDED }]]);
  assert.equal((await p.spawn(spawnParams(), ctx)).ok, true);
  const env = ctx.calls[0].options.env;
  for (const k of [
    "PLEXUS_PLUGIN_ID",
    "PLEXUS_PLUGIN_DIR",
    "PLEXUS_PROTOCOL",
  ]) {
    assert.ok(Object.hasOwn(env, k), `${k} is unset explicitly`);
    assert.equal(env[k], undefined, k);
  }
  assert.equal(env.PLEXUS_TOKEN, "pxa_token_1");
  assert.equal(Object.hasOwn(env, "PATH"), false);

  const win = await plugin({
    env: { Plexus_Plugin_Dir: "C:\\cache", plexus_protocol: "1" },
    platform: "win32",
  });
  const wctx = fakeCtx([[["claude", "--bg"], { stdout: BACKGROUNDED }]]);
  const params = spawnParams({
    placement: { kind: "folder", path: "C:\\w\\app" },
  });
  assert.equal((await win.spawn(params, wctx)).ok, true);
  const wenv = wctx.calls[0].options.env;
  assert.ok(Object.hasOwn(wenv, "Plexus_Plugin_Dir"));
  assert.equal(wenv.Plexus_Plugin_Dir, undefined);
  assert.ok(Object.hasOwn(wenv, "plexus_protocol"));
});

test("plan:HC-1b-17 claude agents and claude stop run against the resolved sessions folder's config folder", async (t) => {
  const dir = await sessionsFolder(t);
  const custom = await plugin({ config: { sessions_dir: dir } });
  const ctx = fakeCtx([
    agentsAnswer,
    [["claude", "stop"], { stdout: "stopped 5092f015\n" }],
  ]);
  await custom.list({}, ctx);
  await custom.release(
    { ref: SEND_REF, children: "keep", worktree: "keep" },
    ctx,
  );
  assert.equal(ctx.calls.length, 3);
  for (const c of ctx.calls)
    assert.deepEqual(c.options?.env, {
      CLAUDE_CONFIG_DIR: path.dirname(dir),
    });

  const { rootDir } = await createTempFolders(t);
  const plain = await plugin({ homedir: rootDir });
  const pctx = fakeCtx([[["claude", "agents"], { stdout: "[]" }]]);
  await plain.list({}, pctx);
  assert.equal(pctx.calls[0].options?.env, undefined);
});

test("plan:HC-1b-19 release runs claude stop for a live background session that finished its turn or waits for the user (HC-2 live run)", async (t) => {
  const dir = await sessionsFolder(t);
  const p = await plugin({ config: { sessions_dir: dir } });
  const agents = [
    {
      pid: 41001,
      id: "5092f015",
      kind: "background",
      sessionId: "5092f015-5951-448b-9944-85031f5cb38a",
      name: "node22-3",
      status: "idle",
      state: "done",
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
      pid: 41005,
      id: "aaaa0000",
      kind: "background",
      sessionId: "aaaa0000-u",
      name: "failed-1",
      status: "idle",
      state: "failed",
    },
  ];
  for (const { id } of agents) {
    const ctx = fakeCtx([
      [
        ["claude", "agents", "--all", "--json"],
        { stdout: `${JSON.stringify(agents)}\n` },
      ],
      [["claude", "stop", id], { stdout: `stopped ${id}\n` }],
    ]);
    const r = await p.release(
      {
        ref: { host: "claude-code", id, name: id },
        children: "keep",
        worktree: "keep",
      },
      ctx,
    );
    assert.deepEqual(r, { ok: true }, id);
    assert.deepEqual(
      ctx.calls.map((c) => c.argv),
      [
        ["claude", "agents", "--all", "--json"],
        ["claude", "stop", id],
      ],
      id,
    );
  }
});

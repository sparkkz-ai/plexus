// HC-2: the host-claude-code live smoke script. Its pure parts, and whole
// runs against a fake `claude` (fake-claude.js); CI never runs real Claude.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  cmdLine,
  fallbackCommands,
  launchParams,
  liveInteractive,
  PROMPT,
  parseArgs,
  redactEntry,
  redactList,
  releaseParams,
  STEPS,
  smokeNames,
  spawnParams,
  WAKE_TEXT,
} from "../../../plugins/host-claude-code/smoke/steps.js";
import {
  commitFile,
  createTempFolders,
  initGitRepo,
  runGit,
} from "../../helpers/index.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SMOKE = path.resolve(
  HERE,
  "../../../plugins/host-claude-code/smoke/smoke.js",
);
const FAKE = path.join(HERE, "fake-claude.js");
const CWD = path.resolve("/work");
const ABS_REPO = path.resolve("/repos/app");

describe("HC-2 smoke script, pure parts", () => {
  test("plan:HC-2-1 parseArgs reads the options and refuses bad ones", () => {
    const full = parseArgs(
      [
        "--repo",
        ABS_REPO,
        "--claude",
        "/opt/claude",
        "--model",
        "haiku",
        "--base",
        "main",
        "--timeout",
        "60",
      ],
      CWD,
    );
    assert.deepEqual(full, {
      ok: true,
      options: {
        repo: ABS_REPO,
        claude: "/opt/claude",
        model: "haiku",
        base: "main",
        timeoutS: 60,
      },
    });
    const short = parseArgs(["--repo=rel/repo"], CWD);
    assert.deepEqual(short, {
      ok: true,
      options: {
        repo: path.resolve(CWD, "rel/repo"),
        claude: "claude",
        model: undefined,
        base: undefined,
        timeoutS: 180,
      },
    });
    assert.deepEqual(parseArgs(["--help"], CWD), { ok: true, help: true });
    assert.deepEqual(parseArgs(["-h"], CWD), { ok: true, help: true });
    for (const bad of [
      [],
      ["--repo"],
      ["--repo", ABS_REPO, "--timeout", "0"],
      ["--repo", ABS_REPO, "--timeout", "ten"],
      ["--repo", ABS_REPO, "--timeout", "3601"],
      ["--repo", ABS_REPO, "--force"],
      ["--repo", ABS_REPO, "extra"],
      ["--repo", ABS_REPO, "--base", "-x"],
    ]) {
      const r = parseArgs(bad, CWD);
      assert.equal(r.ok, false, JSON.stringify(bad));
      assert.equal(typeof r.error, "string");
    }
  });

  test("plan:HC-2-2 the steps spawn, wake, list and release in that order", () => {
    assert.deepEqual(STEPS, [
      "preflight",
      "start",
      "launch",
      "spawn",
      "ready",
      "send",
      "woke",
      "list",
      "release",
      "released",
      "interactive",
    ]);
    const at = (/** @type {string} */ s) => STEPS.indexOf(s);
    assert.ok(at("spawn") < at("send"));
    assert.ok(at("send") < at("list"));
    assert.ok(at("list") < at("release"));
  });

  test("plan:HC-2-3 requests are the core's, with a short prompt and wake-up", () => {
    assert.ok(PROMPT.length <= 200 && !/[\r\n]/.test(PROMPT));
    assert.ok(WAKE_TEXT.length <= 500 && !/[\r\n]/.test(WAKE_TEXT));
    const names = smokeNames("lq3k9x");
    assert.deepEqual(names, {
      session: "smoke-lq3k9x",
      name: "px-smoke-lq3k9x",
      branch: "px-smoke-lq3k9x",
    });
    const root = path.resolve("/tmp/px-smoke-a");
    const cwd = path.join(root, names.name);
    assert.deepEqual(launchParams({ model: "haiku", cwd, name: names.name }), {
      role: "worker",
      prompt: PROMPT,
      model: "haiku",
      cwd,
      name: names.name,
      interactive: true,
    });
    const launch = { argv: ["claude", "--bg", "--", PROMPT], env: {} };
    assert.deepEqual(
      spawnParams({
        names,
        repo: ABS_REPO,
        root,
        base: "main",
        model: "haiku",
        launch,
      }),
      {
        session: "smoke-lq3k9x",
        role: "worker",
        name: "px-smoke-lq3k9x",
        prompt: PROMPT,
        placement: {
          kind: "new_worktree",
          repo: ABS_REPO,
          branch: "px-smoke-lq3k9x",
          base: "main",
          root,
        },
        runtime: {
          name: "claude-code",
          model: "haiku",
          argv: launch.argv,
          env: {},
        },
        env: {},
        keep_open: false,
      },
    );
    const noBase = spawnParams({
      names,
      repo: ABS_REPO,
      root,
      base: undefined,
      model: "haiku",
      launch,
    });
    assert.equal("base" in noBase.placement, false);
    const ref = { host: "claude-code", id: "30754a55", name: "n" };
    assert.deepEqual(releaseParams(ref), {
      ref,
      children: "keep",
      worktree: "remove",
    });
  });

  test("plan:HC-2-4 clean-up commands never force and never use claude rm", () => {
    const wt = path.join(path.resolve("/tmp/px-smoke-a"), "px-smoke-x");
    const cmds = fallbackCommands({
      claude: "claude",
      repo: ABS_REPO,
      id: "30754a55",
      worktree: wt,
      branch: "px-smoke-x",
    });
    assert.deepEqual(cmds, [
      ["claude", "stop", "30754a55"],
      ["git", "-C", ABS_REPO, "worktree", "remove", wt],
      ["git", "-C", ABS_REPO, "branch", "-d", "px-smoke-x"],
    ]);
    const noSession = fallbackCommands({
      claude: "claude",
      repo: ABS_REPO,
      id: null,
      worktree: wt,
      branch: "px-smoke-x",
    });
    assert.deepEqual(noSession, cmds.slice(1));
    for (const argv of cmds) {
      assert.notEqual(argv[1], "rm");
      for (const a of argv) {
        assert.ok(!a.startsWith("--force") && a !== "-f" && a !== "-D", a);
      }
    }
  });

  test("plan:HC-2-5 interactive check and redaction leave other sessions alone", () => {
    const records = [
      { pid: 10, record: { sessionId: "aaaa-1", name: "mine" } },
      { pid: 11, record: { sessionId: "bbbb-1", jobId: "bbbb" } },
      { pid: 12, record: { sessionId: "cccc-1" } },
      { pid: 13, record: { name: "no id" } },
    ];
    const live = liveInteractive(records, (pid) => pid !== 12);
    assert.deepEqual(
      live.map((r) => r.pid),
      [10],
    );
    const sessions = [
      {
        ref: { host: "claude-code", id: "own1", name: "px-smoke-x" },
        liveness: "idle",
      },
      {
        ref: {
          host: "claude-code",
          id: "other",
          name: "secret work",
          worktree: "/u/x",
        },
        liveness: "running",
      },
    ];
    assert.deepEqual(redactList(sessions, "own1"), [
      sessions[0],
      {
        ref: { host: "claude-code", id: "other", name: "<redacted>" },
        liveness: "running",
      },
    ]);
  });

  test("plan:HC-2-10 claude agents entries are printed through an allow-list", () => {
    const entry = {
      pid: 42,
      id: "abc",
      sessionId: "abc-1",
      kind: "interactive",
      status: "idle",
      state: "working",
      startedAt: "2026-01-01T00:00:00Z",
      count: 3,
      busy: false,
      name: "secret work",
      cwd: "/u/secret",
      title: "fix the payroll bug",
      summary: "private",
      git: { branch: "secret" },
      tags: ["a"],
    };
    assert.deepEqual(redactEntry(entry, "px-smoke-x"), {
      pid: 42,
      id: "abc",
      sessionId: "abc-1",
      kind: "interactive",
      status: "idle",
      state: "working",
      startedAt: "2026-01-01T00:00:00Z",
      count: 3,
      busy: false,
      name: "<redacted>",
      cwd: "<redacted>",
      title: "<redacted>",
      summary: "<redacted>",
      git: "<redacted>",
      tags: "<redacted>",
    });
    assert.equal(
      redactEntry({ name: "px-smoke-x", cwd: "/u" }, "px-smoke-x").name,
      "px-smoke-x",
    );
  });
});

/**
 * A fake `claude` on PATH-free absolute path: a shell script on POSIX, a
 * .cmd file on Windows, both running fake-claude.js with this Node.
 * @param {string} dir
 */
function writeFakeBin(dir) {
  if (process.platform === "win32") {
    const file = path.join(dir, "claude.cmd");
    fs.writeFileSync(file, `@"${process.execPath}" "${FAKE}" %*\r\n`);
    return file;
  }
  const file = path.join(dir, "claude");
  fs.writeFileSync(
    file,
    `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`,
    { mode: 0o755 },
  );
  return file;
}

/**
 * A temporary home with a fake `claude` and a git repository.
 * @param {any} t @param {Record<string, boolean>} [mode]
 */
async function setup(t, mode) {
  const { rootDir } = await createTempFolders({ t, prefix: "px-hc2-" });
  const root = fs.realpathSync(rootDir);
  const home = path.join(root, "home");
  const sessions = path.join(home, ".claude", "sessions");
  fs.mkdirSync(sessions, { recursive: true });
  fs.mkdirSync(path.join(home, "fake-claude"), { recursive: true });
  if (mode)
    fs.writeFileSync(
      path.join(home, "fake-claude", "mode.json"),
      JSON.stringify(mode),
    );
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  await initGitRepo(repo);
  await commitFile(repo, "README.md", "smoke\n", "init");
  const bin = writeFakeBin(root);
  // Any fake session still running when the test ends is stopped.
  t.after(() => {
    for (const n of fs.existsSync(sessions) ? fs.readdirSync(sessions) : []) {
      const m = /^([0-9]+)\.json$/.exec(n);
      if (!m || Number(m[1]) === process.pid) continue;
      try {
        process.kill(Number(m[1]));
      } catch {
        // gone
      }
    }
  });
  return { root, home, sessions, repo, bin };
}

/**
 * Runs the smoke script with `home` as the home folder.
 * @param {string[]} args @param {string} home
 * @returns {Promise<{code: number | null, stdout: string, stderr: string}>}
 */
function runSmoke(args, home) {
  /** @type {Record<string, string>} */
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.toUpperCase().startsWith("CLAUDE")) env[k] = v;
  }
  env.HOME = home;
  env.USERPROFILE = home;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SMOKE, ...args], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.stderr.on("data", (d) => {
      stderr += d;
    });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

/** @param {string} home @returns {string[][]} */
function calls(home) {
  const file = path.join(home, "fake-claude", "calls.jsonl");
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

/** @param {string} stdout */
const stepsRun = (stdout) =>
  [...stdout.matchAll(/^\[(\d+)\/(\d+)\] (\w+)$/gm)].map((m) => m[3]);

/** @param {string} repo */
async function leftovers(repo) {
  const wt = await runGit(repo, ["worktree", "list", "--porcelain"]);
  const br = await runGit(repo, ["branch", "--list", "px-smoke-*"]);
  return {
    worktrees: wt.stdout.split("\n").filter((l) => l.startsWith("worktree "))
      .length,
    branches: br.stdout.trim(),
  };
}

describe("HC-2 smoke script against a fake claude", () => {
  test("plan:HC-2-6 a full run passes, prints each step and cleans up", async (t) => {
    const { home, sessions, repo, bin } = await setup(t);
    const userRecord = path.join(sessions, `${process.pid}.json`);
    fs.writeFileSync(
      userRecord,
      JSON.stringify({
        pid: process.pid,
        sessionId: "7c1f0a52-0000-4000-8000-000000000001",
        name: "user-session",
        cwd: repo,
        status: "idle",
      }),
    );
    const r = await runSmoke(
      ["--repo", repo, "--claude", bin, "--timeout", "30"],
      home,
    );
    assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
    assert.deepEqual(stepsRun(r.stdout), STEPS);
    for (const label of ["request:", "result:"])
      assert.ok(r.stdout.includes(label), label);
    assert.match(r.stdout, /^PASS/m);
    assert.doesNotMatch(r.stdout, /user-session/);
    const argvs = calls(home);
    assert.ok(
      argvs.some((a) => a[0] === "stop"),
      "claude stop was not run",
    );
    for (const a of argvs) {
      assert.notEqual(a[0], "rm");
      assert.ok(!a.some((x) => x.startsWith("--force")), a.join(" "));
      assert.ok(!a.includes("7c1f0a52"), "touched the user's session");
    }
    assert.ok(fs.existsSync(userRecord), "the user's session record is gone");
    const received = fs.readFileSync(
      path.join(home, "fake-claude", "received.jsonl"),
      "utf8",
    );
    assert.ok(received.includes(JSON.stringify(WAKE_TEXT).slice(1, -1)));
    // The worktree root sits inside the repository, which Claude Code trusts.
    const wtRoot = path.join(repo, ".px-smoke-worktrees");
    assert.ok(r.stdout.includes(wtRoot), "worktree root not in the repository");
    assert.ok(!fs.existsSync(wtRoot), "worktree root was not removed");
    assert.deepEqual(await leftovers(repo), { worktrees: 1, branches: "" });
  });

  test("plan:HC-2-7 a failed spawn exits non-zero and removes what it made", async (t) => {
    const { home, repo, bin } = await setup(t, { untrusted: true });
    const r = await runSmoke(
      ["--repo", repo, "--claude", bin, "--timeout", "30"],
      home,
    );
    assert.equal(r.code, 1, `${r.stdout}\n${r.stderr}`);
    assert.deepEqual(stepsRun(r.stdout), STEPS.slice(0, 4));
    assert.match(r.stdout, /^FAIL at spawn: .*not trusted/m);
    assert.ok(!fs.existsSync(path.join(repo, ".px-smoke-worktrees")));
    assert.deepEqual(await leftovers(repo), { worktrees: 1, branches: "" });
  });

  test("plan:HC-2-8 a failure after spawn still stops and releases the session", async (t) => {
    const { home, sessions, repo, bin } = await setup(t, {
      ignoreMessages: true,
    });
    const r = await runSmoke(
      ["--repo", repo, "--claude", bin, "--timeout", "3"],
      home,
    );
    assert.equal(r.code, 1, `${r.stdout}\n${r.stderr}`);
    assert.deepEqual(stepsRun(r.stdout), STEPS.slice(0, 7));
    assert.match(r.stdout, /^FAIL at woke: /m);
    assert.ok(calls(home).some((a) => a[0] === "stop"));
    assert.deepEqual(
      fs.readdirSync(sessions).filter((n) => n.endsWith(".json")),
      [],
    );
    assert.deepEqual(await leftovers(repo), { worktrees: 1, branches: "" });
  });

  test("plan:HC-2-9 a claude command that hangs is killed and the run goes on", async (t) => {
    const { home, repo, bin } = await setup(t, { slowLogs: true });
    process.env.PX_SMOKE_EXEC_MS = "1500";
    t.after(() => {
      delete process.env.PX_SMOKE_EXEC_MS;
    });
    const r = await runSmoke(
      ["--repo", repo, "--claude", bin, "--timeout", "30"],
      home,
    );
    assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
    assert.deepEqual(stepsRun(r.stdout), STEPS);
    assert.match(r.stdout, /timed out after 1\.5 s/);
    assert.ok(calls(home).some((a) => a[0] === "stop"));
    assert.deepEqual(await leftovers(repo), { worktrees: 1, branches: "" });
  });
});

test("plan:HC-2-cmdline a .cmd path with a space is quoted for cmd.exe /s", () => {
  assert.equal(
    cmdLine("C:\\Program Files\\nodejs\\claude.cmd", ["--version"]),
    '""C:\\Program Files\\nodejs\\claude.cmd" --version"',
  );
  assert.equal(
    cmdLine("claude.cmd", ["--bg", 'say "hi" now']),
    '"claude.cmd --bg "say ""hi"" now""',
  );
});

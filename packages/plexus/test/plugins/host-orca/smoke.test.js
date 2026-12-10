// HO-2: the host-orca live smoke script. Its pure parts, and whole runs
// against a fake `orca` (fake-orca.js); CI never runs the real Orca.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  fallbackCommands,
  PROMPT,
  parentRef,
  parseArgs,
  redactList,
  releaseParams,
  STEPS,
  smokeNames,
  spawnParams,
  WAKE_TEXT,
} from "../../../plugins/host-orca/smoke/steps.js";
import {
  commitFile,
  createTempFolders,
  initGitRepo,
  runGit,
  skipOn,
} from "../../helpers/index.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SMOKE = path.resolve(HERE, "../../../plugins/host-orca/smoke/smoke.js");
const FAKE = path.join(HERE, "fake-orca.js");
const CWD = path.resolve("/work");
const ABS_REPO = path.resolve("/repos/app");
const HANDLE = "orca_session_id:4e2c9a17-6b0d-4c1e-9f3a-2b7c8d9e0f11";
const FOREIGN = "ctx_foreign000001";

describe("HO-2 smoke script, pure parts", () => {
  test("plan:HO-2-1 parseArgs reads the options and refuses bad ones", () => {
    const full = parseArgs(
      [
        "--repo",
        ABS_REPO,
        "--orca",
        "/opt/orca",
        "--parent-handle",
        HANDLE,
        "--placement",
        "folder",
        "--model",
        "haiku",
        "--base",
        "main",
        "--timeout",
        "60",
      ],
      CWD,
      {},
    );
    assert.deepEqual(full, {
      ok: true,
      options: {
        repo: ABS_REPO,
        orca: "/opt/orca",
        parentHandle: HANDLE,
        placement: "folder",
        model: "haiku",
        base: "main",
        timeoutS: 60,
      },
    });
    const short = parseArgs(["--repo=rel/repo"], CWD, {
      ORCA_TERMINAL_HANDLE: "term_1",
    });
    assert.deepEqual(short, {
      ok: true,
      options: {
        repo: path.resolve(CWD, "rel/repo"),
        orca: "orca",
        parentHandle: "term_1",
        placement: "new_worktree",
        model: undefined,
        base: undefined,
        timeoutS: 180,
      },
    });
    const flagWins = parseArgs(
      ["--repo", ABS_REPO, "--parent-handle", "a"],
      CWD,
      { ORCA_TERMINAL_HANDLE: "b" },
    );
    assert.equal(flagWins.options?.parentHandle, "a");
    assert.deepEqual(parseArgs(["--help"], CWD, {}), { ok: true, help: true });
    assert.deepEqual(parseArgs(["-h"], CWD, {}), { ok: true, help: true });
    const ok = ["--repo", ABS_REPO, "--parent-handle", HANDLE];
    for (const bad of [
      [],
      ["--repo"],
      ["--repo", ABS_REPO],
      [...ok, "--timeout", "0"],
      [...ok, "--timeout", "ten"],
      [...ok, "--timeout", "3601"],
      [...ok, "--placement", "worktree"],
      [...ok, "--force"],
      [...ok, "extra"],
      [...ok, "--base", "-x"],
    ]) {
      const r = parseArgs(bad, CWD, {});
      assert.equal(r.ok, false, JSON.stringify(bad));
      assert.equal(typeof r.error, "string");
    }
  });

  test("plan:HO-2-2 the steps spawn, wake, list, check who it is and release in that order", () => {
    assert.deepEqual(STEPS, [
      "preflight",
      "start",
      "model",
      "spawn",
      "ready",
      "send",
      "woke",
      "list",
      "whoami",
      "release",
      "released",
    ]);
    const at = (/** @type {string} */ s) => STEPS.indexOf(s);
    assert.ok(at("spawn") < at("send"));
    assert.ok(at("send") < at("list"));
    assert.ok(at("whoami") < at("release"));
  });

  test("plan:HO-2-3 requests are the core's, with a short prompt and wake-up", () => {
    assert.ok(PROMPT.length <= 200 && !/[\r\n]/.test(PROMPT));
    assert.ok(WAKE_TEXT.length <= 500 && !/[\r\n]/.test(WAKE_TEXT));
    const names = smokeNames("lq3k9x");
    assert.deepEqual(names, {
      session: "smoke-lq3k9x",
      name: "px-smoke-lq3k9x",
      branch: "px-smoke-lq3k9x",
    });
    const parent = parentRef(HANDLE);
    assert.deepEqual(parent, {
      host: "orca",
      id: HANDLE,
      name: HANDLE,
      data: { handle: HANDLE },
    });
    const root = path.resolve("/tmp/px-smoke-a");
    const common = {
      session: "smoke-lq3k9x",
      role: "worker",
      name: "px-smoke-lq3k9x",
      prompt: PROMPT,
      runtime: { name: "claude-code", model: "haiku" },
      env: {},
      keep_open: true,
      parent,
    };
    assert.deepEqual(
      spawnParams({
        names,
        repo: ABS_REPO,
        root,
        base: "main",
        model: "haiku",
        placement: "new_worktree",
        parent,
      }),
      {
        ...common,
        placement: {
          kind: "new_worktree",
          repo: ABS_REPO,
          branch: "px-smoke-lq3k9x",
          base: "main",
          root,
        },
      },
    );
    const noBase = spawnParams({
      names,
      repo: ABS_REPO,
      root,
      base: undefined,
      model: "haiku",
      placement: "new_worktree",
      parent,
    });
    assert.equal("base" in noBase.placement, false);
    assert.deepEqual(
      spawnParams({
        names,
        repo: ABS_REPO,
        root,
        base: undefined,
        model: "haiku",
        placement: "folder",
        parent,
      }),
      { ...common, placement: { kind: "folder", path: ABS_REPO } },
    );
    const ref = { host: "orca", id: "ctx_1", name: "n" };
    assert.deepEqual(releaseParams(ref), {
      ref,
      children: "keep",
      worktree: "remove",
    });
  });

  test("plan:HO-2-4 clean-up commands never force, never delete a branch with -D", () => {
    const wt = path.resolve("/orca/workspaces/px-smoke-x");
    const cmds = fallbackCommands({
      orca: "orca",
      repo: ABS_REPO,
      id: "ctx_1",
      worktree: wt,
      branch: "px-smoke-x",
    });
    assert.deepEqual(cmds, [
      ["orca", "orchestration", "worker-stop", "--dispatch", "ctx_1", "--json"],
      [
        "orca",
        "orchestration",
        "worker-release",
        "--dispatch",
        "ctx_1",
        "--json",
      ],
      ["orca", "worktree", "rm", "--worktree", `path:${wt}`, "--json"],
      ["git", "-C", ABS_REPO, "branch", "-d", "px-smoke-x"],
    ]);
    const nothing = fallbackCommands({
      orca: "orca",
      repo: ABS_REPO,
      id: null,
      worktree: null,
      branch: null,
    });
    assert.deepEqual(nothing, []);
    for (const argv of cmds)
      for (const a of argv)
        assert.ok(
          !a.startsWith("--force") &&
            a !== "-f" &&
            a !== "-D" &&
            a !== "--delete-branch",
          a,
        );
  });

  test("plan:HO-2-5 other sessions' names and folders are redacted", () => {
    const sessions = [
      {
        ref: { host: "orca", id: "own1", name: "own1", data: { run: "r" } },
        liveness: "idle",
      },
      {
        ref: {
          host: "orca",
          id: "other",
          name: "secret work",
          worktree: "/u/x",
          data: { handle: "term_x" },
        },
        liveness: "running",
      },
    ];
    assert.deepEqual(redactList(sessions, "own1"), [
      sessions[0],
      {
        ref: { host: "orca", id: "other", name: "<redacted>" },
        liveness: "running",
      },
    ]);
  });
});

/**
 * A fake `orca` at an absolute path: a shell script on POSIX, a .cmd file on
 * Windows, both running fake-orca.js with this Node.
 * @param {string} dir
 */
function writeFakeBin(dir) {
  if (process.platform === "win32") {
    const file = path.join(dir, "orca.cmd");
    fs.writeFileSync(file, `@"${process.execPath}" "${FAKE}" %*\r\n`);
    return file;
  }
  const file = path.join(dir, "orca");
  fs.writeFileSync(
    file,
    `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`,
    { mode: 0o755 },
  );
  return file;
}

/**
 * A temporary home with a fake `orca` and a git repository.
 * @param {any} t @param {Record<string, unknown>} [mode]
 */
async function setup(t, mode) {
  const { rootDir } = await createTempFolders({ t, prefix: "px-ho2-" });
  const root = fs.realpathSync(rootDir);
  const home = path.join(root, "home");
  fs.mkdirSync(path.join(home, "fake-orca"), { recursive: true });
  if (mode)
    fs.writeFileSync(
      path.join(home, "fake-orca", "mode.json"),
      JSON.stringify(mode),
    );
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  await initGitRepo(repo);
  await commitFile(repo, "README.md", "smoke\n", "init");
  return { root, home, repo, bin: writeFakeBin(root) };
}

/**
 * Runs the smoke script with `home` as the home folder. `ORCA_TERMINAL_HANDLE`
 * is HANDLE and `ORCA_AGENT_SESSION_ID` is set, as in an Orca terminal, unless
 * `env` unsets them.
 * @param {string[]} args @param {string} home
 * @param {{env?: Record<string, string | undefined>, onOut?: (out: string, child: import("node:child_process").ChildProcess) => void}} [options]
 * @returns {Promise<{code: number | null, stdout: string, stderr: string}>}
 */
function runSmoke(args, home, options = {}) {
  /** @type {Record<string, string | undefined>} */
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.toUpperCase().startsWith("ORCA_")) env[k] = v;
  }
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    ORCA_TERMINAL_HANDLE: HANDLE,
    ORCA_AGENT_SESSION_ID: "4e2c9a17",
    PX_SMOKE_POLL_MS: "50",
    PX_SMOKE_GRACE_MS: "3000",
    ...options.env,
  });
  for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SMOKE, ...args], {
      env: /** @type {Record<string, string>} */ (env),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      stdout += d;
      options.onOut?.(stdout, child);
    });
    child.stderr.on("data", (d) => {
      stderr += d;
    });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

/** @param {string} home @param {string} file @returns {any[]} */
function lines(home, file) {
  const p = path.join(home, "fake-orca", file);
  if (!fs.existsSync(p)) return [];
  return fs
    .readFileSync(p, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

/** @param {string} home @returns {{argv: string[], orcaEnv: string[]}[]} */
const calls = (home) => lines(home, "calls.jsonl");

/** Calls whose first two arguments include `verb`. @param {string} home @param {string} verb */
const callsTo = (home, verb) =>
  calls(home).filter((c) => c.argv.slice(0, 2).includes(verb));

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

/**
 * What every run must hold: no force, no `-D`, no ORCA_ variable in a call,
 * and no call that names another user's worker.
 * @param {string} home
 */
function assertSafe(home) {
  for (const c of calls(home)) {
    const text = c.argv.join(" ");
    assert.ok(!/--force|--delete-branch|(^| )-D( |$)/.test(text), text);
    assert.deepEqual(c.orcaEnv, [], `ORCA_ variables reached: ${text}`);
    assert.ok(!text.includes(FOREIGN), `touched another session: ${text}`);
  }
}

const SLOW = { timeout: 120000 };
const clean = { worktrees: 1, branches: "" };

describe("HO-2 smoke script against a fake orca", () => {
  test(
    "plan:HO-2-6 a full run on a new worktree passes, prints each step and cleans up",
    SLOW,
    async (t) => {
      const { home, repo, bin } = await setup(t);
      const r = await runSmoke(
        ["--repo", repo, "--orca", bin, "--timeout", "30"],
        home,
      );
      assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
      assert.deepEqual(stepsRun(r.stdout), STEPS);
      for (const label of ["request:", "result:"])
        assert.ok(r.stdout.includes(label), label);
      assert.match(r.stdout, /^PASS/m);
      assert.doesNotMatch(r.stdout, /secret work|secret-work/);
      assertSafe(home);
      const [spec] = lines(home, "specs.jsonl");
      assert.equal(spec.spec, PROMPT);
      assert.equal(spec.from, HANDLE);
      assert.ok(spec.model);
      const [wake] = lines(home, "received.jsonl");
      assert.deepEqual(wake, {
        to: "dispatch:ctx_smoke000001",
        body: WAKE_TEXT,
        from: HANDLE,
        run: "run_smoke",
      });
      for (const verb of ["worker-stop", "worker-release"])
        assert.equal(callsTo(home, verb).length, 1, verb);
      assert.equal(
        callsTo(home, "worktree").filter((c) => c.argv[1] === "rm").length,
        1,
      );
      assert.deepEqual(await leftovers(repo), clean);
    },
  );

  test(
    "plan:HO-2-7 a folder placement runs in the repository and makes no worktree",
    SLOW,
    async (t) => {
      const { home, repo, bin } = await setup(t);
      const r = await runSmoke(
        [
          "--repo",
          repo,
          "--orca",
          bin,
          "--placement",
          "folder",
          "--model",
          "sonnet",
          "--parent-handle",
          "term_parent",
          "--timeout",
          "30",
        ],
        home,
        { env: { ORCA_TERMINAL_HANDLE: undefined } },
      );
      assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
      assert.deepEqual(stepsRun(r.stdout), STEPS);
      assertSafe(home);
      const [start] = callsTo(home, "orchestration").filter(
        (c) => c.argv[1] === "worker-start",
      );
      assert.ok(start.argv.includes(`path:${repo}`));
      assert.equal(lines(home, "specs.jsonl")[0].model, "sonnet");
      assert.equal(lines(home, "specs.jsonl")[0].from, "term_parent");
      assert.equal(callsTo(home, "worktree").length, 0);
      assert.deepEqual(await leftovers(repo), clean);
    },
  );

  test(
    "plan:HO-2-8 a failed spawn exits non-zero and removes the worktree and branch it made",
    SLOW,
    async (t) => {
      const { home, repo, bin } = await setup(t, { rejectStart: true });
      const r = await runSmoke(
        ["--repo", repo, "--orca", bin, "--timeout", "30"],
        home,
      );
      assert.equal(r.code, 1, `${r.stdout}\n${r.stderr}`);
      assert.deepEqual(stepsRun(r.stdout), STEPS.slice(0, 4));
      assert.match(r.stdout, /^FAIL at spawn: .*Orca would not start/m);
      assertSafe(home);
      assert.equal(callsTo(home, "worker-stop").length, 0);
      assert.equal(callsTo(home, "worker-release").length, 0);
      assert.deepEqual(await leftovers(repo), clean);
    },
  );

  test(
    "plan:HO-2-9 a failure after spawn still releases the worker and its worktree",
    SLOW,
    async (t) => {
      const { home, repo, bin } = await setup(t, { ignoreSend: true });
      const r = await runSmoke(
        ["--repo", repo, "--orca", bin, "--timeout", "3"],
        home,
      );
      assert.equal(r.code, 1, `${r.stdout}\n${r.stderr}`);
      assert.deepEqual(stepsRun(r.stdout), STEPS.slice(0, 7));
      assert.match(r.stdout, /^FAIL at woke: /m);
      assertSafe(home);
      assert.equal(callsTo(home, "worker-release").length, 1);
      assert.deepEqual(await leftovers(repo), clean);
    },
  );

  test(
    "plan:HO-2-10 when release fails the script stops and releases the worker itself",
    SLOW,
    async (t) => {
      const { home, repo, bin } = await setup(t, { failStop: 2 });
      const r = await runSmoke(
        ["--repo", repo, "--orca", bin, "--timeout", "30"],
        home,
      );
      assert.equal(r.code, 1, `${r.stdout}\n${r.stderr}`);
      assert.deepEqual(stepsRun(r.stdout), STEPS.slice(0, 10));
      assert.match(r.stdout, /^FAIL at release: /m);
      assertSafe(home);
      // the plugin's release, the plugin's retry in clean-up, then the script's own
      assert.equal(callsTo(home, "worker-stop").length, 3);
      assert.equal(callsTo(home, "worker-release").length, 1);
      assert.match(r.stdout, /nothing left behind/);
      assert.deepEqual(await leftovers(repo), clean);
    },
  );

  test(
    "plan:HO-2-11 a worktree that stays busy is removed again until it goes",
    SLOW,
    async (t) => {
      const { home, repo, bin } = await setup(t, { rmFail: 2 });
      const r = await runSmoke(
        ["--repo", repo, "--orca", bin, "--timeout", "30"],
        home,
      );
      assert.equal(r.code, 1, `${r.stdout}\n${r.stderr}`);
      assert.match(r.stdout, /^FAIL at release: .*worktree/m);
      assertSafe(home);
      const rms = callsTo(home, "worktree").filter((c) => c.argv[1] === "rm");
      assert.ok(rms.length >= 3, `rm ran ${rms.length} times`);
      assert.match(r.stdout, /nothing left behind/);
      assert.deepEqual(await leftovers(repo), clean);
    },
  );

  test(
    "plan:HO-2-12 a worker that shows exited right after it starts is given a grace period",
    SLOW,
    async (t) => {
      const slow = await setup(t, { exitedMs: 800 });
      const ok = await runSmoke(
        ["--repo", slow.repo, "--orca", slow.bin, "--timeout", "30"],
        slow.home,
      );
      assert.equal(ok.code, 0, `${ok.stdout}\n${ok.stderr}`);
      assert.deepEqual(stepsRun(ok.stdout), STEPS);
      assert.deepEqual(await leftovers(slow.repo), clean);

      const gone = await setup(t, { exitedMs: 600000 });
      const bad = await runSmoke(
        ["--repo", gone.repo, "--orca", gone.bin, "--timeout", "30"],
        gone.home,
        { env: { PX_SMOKE_GRACE_MS: "600" } },
      );
      assert.equal(bad.code, 1, `${bad.stdout}\n${bad.stderr}`);
      assert.match(bad.stdout, /^FAIL at ready: .*exited/m);
      assert.deepEqual(await leftovers(gone.repo), clean);
    },
  );

  test(
    "plan:HO-2-13 an orca command that hangs is killed and reported",
    SLOW,
    async (t) => {
      const { home, repo, bin } = await setup(t, { hangFirstList: true });
      const r = await runSmoke(
        ["--repo", repo, "--orca", bin, "--timeout", "30"],
        home,
        { env: { PX_SMOKE_EXEC_MS: "1500" } },
      );
      assert.equal(r.code, 1, `${r.stdout}\n${r.stderr}`);
      assert.deepEqual(stepsRun(r.stdout), ["preflight"]);
      assert.match(r.stdout, /timed out after 1\.5 s/);
      assert.deepEqual(await leftovers(repo), clean);
    },
  );

  test(
    "plan:HO-2-14 no parent session is a usage error and orca is never run",
    SLOW,
    async (t) => {
      const { home, repo, bin } = await setup(t);
      const r = await runSmoke(["--repo", repo, "--orca", bin], home, {
        env: { ORCA_TERMINAL_HANDLE: undefined },
      });
      assert.equal(r.code, 2, `${r.stdout}\n${r.stderr}`);
      assert.match(r.stderr, /--parent-handle/);
      assert.equal(calls(home).length, 0);
    },
  );

  test(
    "plan:HO-2-16 a wake that real Orca runs as a follow-up dispatch passes, and release by ref.id closes the follow-up",
    SLOW,
    async (t) => {
      const { home, repo, bin } = await setup(t, { followUp: true });
      const r = await runSmoke(
        ["--repo", repo, "--orca", bin, "--timeout", "30"],
        home,
      );
      assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
      assert.deepEqual(stepsRun(r.stdout), STEPS);
      assert.match(r.stdout, /list for ref\.id after the wake: /);
      assertSafe(home);
      const released = callsTo(home, "worker-release").map((c) => c.argv);
      assert.ok(released.some((a) => a.includes("ctx_smoke000002")));
      assert.ok(!released.some((a) => a.includes("ctx_smoke000001")));
      assert.deepEqual(await leftovers(repo), clean);
    },
  );

  test(
    "plan:HO-2-17 the follow-up dispatch is released even when release fails",
    SLOW,
    async (t) => {
      const { home, repo, bin } = await setup(t, {
        followUp: true,
        failStop: 2,
      });
      const r = await runSmoke(
        ["--repo", repo, "--orca", bin, "--timeout", "30"],
        home,
      );
      assert.equal(r.code, 1, `${r.stdout}\n${r.stderr}`);
      assert.match(r.stdout, /^FAIL at release: /m);
      assertSafe(home);
      const released = callsTo(home, "worker-release").map((c) => c.argv);
      assert.ok(released.some((a) => a.includes("ctx_smoke000002")));
      assert.ok(!released.some((a) => a.includes("ctx_smoke000001")));
      assert.deepEqual(await leftovers(repo), clean);
    },
  );

  test(
    "plan:CW-1-12 a worker that runs as a chat is woken with agent send, which opens no follow-up dispatch",
    SLOW,
    async (t) => {
      const { home, repo, bin } = await setup(t, {
        chat: true,
        followUp: true,
      });
      const r = await runSmoke(
        ["--repo", repo, "--orca", bin, "--timeout", "30"],
        home,
      );
      assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
      assert.deepEqual(stepsRun(r.stdout), STEPS);
      assertSafe(home);
      assert.deepEqual(lines(home, "received.jsonl"), [
        { to: "orca_session_id:chat-smoke1", body: WAKE_TEXT },
      ]);
      assert.deepEqual(lines(home, "followups.jsonl"), []);
      assert.equal(callsTo(home, "send").length, 1);
      const released = callsTo(home, "worker-release").map((c) => c.argv);
      assert.ok(released.some((a) => a.includes("ctx_smoke000001")));
      assert.deepEqual(await leftovers(repo), clean);
    },
  );

  test(
    "plan:CW-1-13 a chat that agent send refuses as a terminal agent is woken through its dispatch",
    SLOW,
    async (t) => {
      const { home, repo, bin } = await setup(t, {
        chat: true,
        terminalAgent: true,
      });
      const r = await runSmoke(
        ["--repo", repo, "--orca", bin, "--timeout", "30"],
        home,
      );
      assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
      assertSafe(home);
      const [wake] = lines(home, "received.jsonl");
      assert.equal(wake.to, "dispatch:ctx_smoke000001");
      assert.equal(wake.body, WAKE_TEXT);
      assert.deepEqual(await leftovers(repo), clean);
    },
  );

  skipOn(
    "win32",
    "plan:HO-2-15 Ctrl-C cleans up before the script exits",
    SLOW,
    async (t) => {
      const { home, repo, bin } = await setup(t, { ignoreSend: true });
      let sent = false;
      const r = await runSmoke(
        ["--repo", repo, "--orca", bin, "--timeout", "60"],
        home,
        {
          onOut: (out, child) => {
            if (!sent && /\[7\/11\] woke\n[\s\S]*waiting:/.test(out)) {
              sent = true;
              child.kill("SIGINT");
            }
          },
        },
      );
      assert.equal(r.code, 1, `${r.stdout}\n${r.stderr}`);
      assert.match(r.stdout, /interrupted/);
      assert.match(r.stdout, /nothing left behind/);
      assertSafe(home);
      assert.equal(callsTo(home, "worker-release").length, 1);
      assert.deepEqual(await leftovers(repo), clean);
    },
  );
});

// HC-2: live smoke test of host-claude-code against the real Claude Code.
// Drives runtime-claude-code (`model`, `launch`) and host-claude-code
// (`spawn`, `send`, `list`, `release`) over their stdio protocol as the core
// would, then stops and releases whatever it started, even after a failure.
// Run it by hand before a release; see README.md. CI never runs it against
// real Claude Code.

import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildEnv } from "plexus-plugin-testkit";
import { PluginProcess } from "../../../../plugin-testkit/src/plugin-process.js";
import { isIdentityName, readSessionRecords } from "../src/plugin.js";
import {
  cmdLine,
  fallbackCommands,
  launchParams,
  liveInteractive,
  parseArgs,
  redactEntry,
  redactList,
  releaseParams,
  STEPS,
  smokeNames,
  spawnParams,
  USAGE,
  WAKE_TEXT,
} from "./steps.js";

const HOST_PKG = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const RUNTIME_PKG = path.resolve(HOST_PKG, "..", "runtime-claude-code");
const PLEXUS_PKG = path.resolve(HOST_PKG, "..", "..");
const POLL_MS = 1000;
const CALL_MS = 30000;
const SLOW_CALL_MS = 120000;
// The tests shorten it; it is not an option.
const EXEC_MS = Number(process.env.PX_SMOKE_EXEC_MS) || 60000;
const STOP_MS = 5000;
const STDERR_LINES = 20;
const LOG_LINES = 15;

/**
 * @typedef {import("./steps.js").SmokeOptions} SmokeOptions
 * @typedef {{exit: number, stdout: string, stderr: string}} ExecResult
 * @typedef {{host: string, id: string, name: string, worktree?: string, data?: Record<string, unknown>}} Ref
 * @typedef {{ref: Ref, liveness: string}} Listed
 */

/** A step failed; `message` says why. */
class StepFailure extends Error {}

/** @param {string} message @returns {never} */
function fail(message) {
  throw new StepFailure(message);
}

/** @param {string} line */
const out = (line) => process.stdout.write(`${line}\n`);

/** @param {string} label @param {unknown} value */
const show = (label, value) =>
  out(
    `  ${label} ${typeof value === "string" ? value : JSON.stringify(value)}`,
  );

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @param {string} text @param {number} n */
const lastLines = (text, n) =>
  String(text).split(/\r?\n/).filter(Boolean).slice(-n);

/** @param {number} pid */
function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return /** @type {any} */ (err)?.code === "EPERM";
  }
}

/**
 * The environment for direct `claude` commands: this one without
 * session-identity variables, as the plugin gives the sessions it starts, so
 * both see the same config folder.
 */
function claudeEnv() {
  /** @type {Record<string, string>} */
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !isIdentityName(k)) env[k] = v;
  }
  return env;
}

/**
 * Kills a child and its descendants: `claude.cmd` runs claude under cmd.exe.
 * @param {import("node:child_process").ChildProcess} child
 */
function killTree(child) {
  if (process.platform === "win32" && child.pid)
    execFile(
      "taskkill",
      ["/pid", String(child.pid), "/t", "/f"],
      { windowsHide: true },
      () => {},
    );
  else child.kill("SIGKILL");
}

/**
 * Runs `argv` without a shell, for at most EXEC_MS; a `.cmd` or `.bat` file runs through
 * `cmd.exe /d /s /c` on Windows (plugin/README.md 3.1).
 * @param {string[]} argv @param {{env?: Record<string, string>}} [options]
 * @returns {Promise<ExecResult>}
 */
function exec(argv, options = {}) {
  let [cmd, ...args] = argv;
  const lower = cmd.toLowerCase();
  const viaCmd =
    process.platform === "win32" &&
    (lower.endsWith(".cmd") || lower.endsWith(".bat"));
  if (viaCmd) {
    args = ["/d", "/s", "/c", cmdLine(cmd, args)];
    cmd = process.env.ComSpec || "cmd.exe";
  }
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    /** @type {NodeJS.Timeout | undefined} */
    let timer;
    let done = false;
    /** @param {ExecResult} r */
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    const child = spawn(cmd, args, {
      env: options.env ?? process.env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments: viaCmd,
    });
    // A descendant can hold the pipes open, so resolve without waiting for close.
    timer = setTimeout(() => {
      killTree(child);
      child.stdout.destroy();
      child.stderr.destroy();
      finish({
        exit: -1,
        stdout,
        stderr: `${stderr}timed out after ${EXEC_MS / 1000} s`,
      });
    }, EXEC_MS);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.stderr.on("data", (d) => {
      stderr += d;
    });
    child.on("error", (err) =>
      finish({ exit: -1, stdout, stderr: `${stderr}${err.message}` }),
    );
    child.on("close", (code) => finish({ exit: code ?? -1, stdout, stderr }));
  });
}

/** @param {ExecResult} r */
const brief = (r) =>
  `exit ${r.exit}${r.stdout.trim() ? `, stdout ${JSON.stringify(lastLines(r.stdout, 3).join(" | "))}` : ""}${r.stderr.trim() ? `, stderr ${JSON.stringify(lastLines(r.stderr, 3).join(" | "))}` : ""}`;

function plexusVersion() {
  try {
    return JSON.parse(
      fs.readFileSync(path.join(PLEXUS_PKG, "package.json"), "utf8"),
    ).version;
  } catch {
    return "0.0.0";
  }
}

class Smoke {
  /** @param {SmokeOptions} options */
  constructor(options) {
    this.o = options;
    this.names = smokeNames(Date.now().toString(36));
    this.version = plexusVersion();
    // The plugin reads `~/.claude/sessions`; it never receives CLAUDE_CONFIG_DIR (SCR-036).
    this.sessionsDir = path.join(os.homedir(), ".claude", "sessions");
    this.repo = options.repo;
    /** @type {string | null} */
    this.root = null;
    /** @type {string | null} */
    this.scratch = null;
    /** @type {string | null} */
    this.worktree = null;
    /** Whether the branch was checked absent, so the run may delete it. */
    this.ownsBranch = false;
    /** @type {PluginProcess | null} */
    this.runtime = null;
    /** @type {PluginProcess | null} */
    this.host = null;
    /** @type {string} */
    this.model = "";
    /** @type {{argv: string[], env?: Record<string, string>} | null} */
    this.launched = null;
    /** @type {Ref | null} */
    this.ref = null;
    this.released = false;
    /** @type {number | undefined} */
    this.marker = undefined;
    this.interrupted = false;
    this.spawnTried = false;
  }

  /** @returns {Promise<number>} the exit code */
  async run() {
    const onSignal = () => {
      if (this.interrupted) process.exit(130);
      this.interrupted = true;
      out("interrupted: cleaning up; interrupt again to quit at once");
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
    out("Plexus host-claude-code live smoke test");
    /** @type {{step: string, reason: string} | null} */
    let failed = null;
    let index = 0;
    try {
      for (const step of STEPS) {
        index += 1;
        out(`[${index}/${STEPS.length}] ${step}`);
        if (this.interrupted) fail("interrupted");
        await this.step(step);
        out("  ok");
      }
    } catch (err) {
      const reason =
        err instanceof StepFailure
          ? err.message
          : String(/** @type {any} */ (err)?.stack ?? err);
      failed = { step: STEPS[index - 1], reason };
      out(`FAIL at ${failed.step}: ${reason}`);
      /** @type {[string, PluginProcess | null][]} */
      const procs = [
        ["runtime", this.runtime],
        ["host", this.host],
      ];
      for (const [label, proc] of procs) {
        const lines = proc ? lastLines(proc.stderr, STDERR_LINES) : [];
        if (lines.length) {
          out(`  ${label} plugin stderr (last ${lines.length} lines):`);
          for (const l of lines) out(`    ${l}`);
        }
      }
    }
    const cleaned = await this.cleanup();
    if (failed) return 1;
    if (!cleaned) {
      out("FAIL: clean-up incomplete; see above");
      return 1;
    }
    out(`PASS: ${STEPS.length} steps passed and everything was cleaned up`);
    return 0;
  }

  /** @param {string} step */
  async step(step) {
    switch (step) {
      case "preflight":
        return this.preflight();
      case "start":
        return this.start();
      case "launch":
        return this.launch();
      case "spawn":
        return this.spawn();
      case "ready":
        return this.ready();
      case "send":
        return this.send();
      case "woke":
        return this.woke();
      case "list":
        return this.list();
      case "release":
        return this.release();
      case "released":
        return this.releasedStep();
      case "interactive":
        return this.interactive();
      default:
        fail(`unknown step ${step}`);
    }
  }

  /**
   * Runs a command, printing it and its result.
   * @param {string[]} argv @param {{env?: Record<string, string>}} [options]
   */
  async cmd(argv, options) {
    show("run:", argv);
    const r = await exec(argv, options);
    show("result:", brief(r));
    return r;
  }

  /** @param {string[]} args */
  claude(args) {
    return this.cmd([this.o.claude, ...args], { env: claudeEnv() });
  }

  /** @param {string[]} args */
  git(args) {
    return this.cmd(["git", "-C", this.repo, ...args]);
  }

  /**
   * Sends one request and prints it and its result.
   * @param {PluginProcess | null} proc @param {string} method @param {any} params
   * @param {{ms?: number, quiet?: boolean, print?: (r: any) => unknown}} [options]
   * @returns {Promise<any>} the result
   */
  async call(proc, method, params, options = {}) {
    if (!proc || proc.exited) fail(`the plugin is not running for ${method}`);
    const p = /** @type {PluginProcess} */ (proc);
    if (!options.quiet) show("request:", `${method} ${JSON.stringify(params)}`);
    const outcome = await p.request(method, params, options.ms ?? CALL_MS);
    if (outcome.timeout) fail(`${method} got no answer in time`);
    if (outcome.exited) fail(`the plugin exited during ${method}`);
    const msg = outcome.response;
    if (msg.error)
      fail(`${method}: protocol error ${JSON.stringify(msg.error)}`);
    const result = msg.result;
    if (!options.quiet)
      show("result:", options.print ? options.print(result) : result);
    return result;
  }

  /** @param {any} result @param {string} what */
  expectOk(result, what) {
    if (result?.ok !== true)
      fail(
        `${what} failed: ${result?.code ?? "no code"}: ${result?.reason ?? JSON.stringify(result)}`,
      );
  }

  /** @param {Listed[]} sessions */
  own(sessions) {
    const id = this.ref?.id;
    return sessions.find((s) => s.ref.id === id) ?? null;
  }

  /** @param {any} result */
  printList = (result) =>
    result?.ok === true && Array.isArray(result.sessions)
      ? {
          ...result,
          sessions: redactList(result.sessions, this.ref?.id ?? ""),
        }
      : result;

  /** One `list` call, printed with other sessions redacted. */
  async listed() {
    const result = await this.call(
      this.host,
      "list",
      {},
      {
        print: this.printList,
      },
    );
    this.expectOk(result, "list");
    return result;
  }

  /** The smoke session's record in the sessions folder, if any. */
  async ownRecord() {
    const id = this.ref?.id;
    const records = await readSessionRecords(this.sessionsDir);
    return (
      records.find((r) => r.record.jobId === id || r.record.sessionId === id) ??
      null
    );
  }

  /** @param {boolean} all */
  async agents(all) {
    const r = await exec(
      [this.o.claude, "agents", ...(all ? ["--all"] : []), "--json"],
      { env: claudeEnv() },
    );
    try {
      const parsed = JSON.parse(r.stdout);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  deadline() {
    return Date.now() + this.o.timeoutS * 1000;
  }

  async preflight() {
    show(
      "platform:",
      `${process.platform} ${os.release()}, node ${process.version}`,
    );
    const version = await this.claude(["--version"]);
    if (version.exit !== 0) fail(`${this.o.claude} --version did not run`);
    if (process.env.CLAUDE_CONFIG_DIR)
      show(
        "note:",
        "CLAUDE_CONFIG_DIR is set but plugins never receive it (SCR-036); the run uses ~/.claude",
      );
    show("sessions folder:", this.sessionsDir);
    try {
      this.repo = fs.realpathSync(this.o.repo);
    } catch {
      fail(`--repo ${this.o.repo} does not exist`);
    }
    const top = await this.git(["rev-parse", "--show-toplevel"]);
    if (top.exit !== 0) fail(`${this.repo} is not a git repository`);
    const head = await this.git(["rev-parse", "--verify", "--quiet", "HEAD"]);
    if (head.exit !== 0) fail(`${this.repo} has no commit`);
    if (this.o.base !== undefined) {
      const base = await this.git([
        "rev-parse",
        "--verify",
        "--quiet",
        `${this.o.base}^{commit}`,
      ]);
      if (base.exit !== 0) fail(`--base ${this.o.base} is not a commit`);
    }
    const branch = await this.git([
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/heads/${this.names.branch}`,
    ]);
    if (branch.exit !== 1) fail(`branch ${this.names.branch} already exists`);
    this.ownsBranch = true;
    // Inside the repository, so the worktree inherits Claude Code's trust.
    this.root = path.join(this.repo, ".px-smoke-worktrees");
    fs.mkdirSync(this.root, { recursive: true });
    this.scratch = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "px-smoke-plugins-")),
    );
    this.worktree = path.join(this.root, this.names.name);
    show("worktree root:", this.root);
  }

  async start() {
    const scratch = /** @type {string} */ (this.scratch);
    const dataDir = path.join(scratch, "data");
    fs.mkdirSync(dataDir);
    for (const [label, pkg, id, iface] of [
      ["runtime", RUNTIME_PKG, "runtime-claude-code", "runtime"],
      ["host", HOST_PKG, "host-claude-code", "host"],
    ]) {
      const pluginDir = path.join(scratch, id);
      fs.mkdirSync(pluginDir);
      const proc = new PluginProcess({
        command: process.execPath,
        args: [path.join(pkg, "src", "index.js")],
        cwd: pkg,
        env: buildEnv(process.env, { id }, pluginDir),
        monitored: false,
      }).start();
      if (label === "runtime") this.runtime = proc;
      else this.host = proc;
      const described = await this.call(
        proc,
        "describe",
        { protocol: 1, plexus_version: this.version },
        { ms: 10000 },
      );
      if (
        described?.ok !== true ||
        described.id !== id ||
        described.interface !== iface ||
        described.protocol !== 1
      )
        fail(`${id} describe is not ${iface} plugin ${id} on protocol 1`);
      const init = await this.call(proc, "init", {
        config: { claude_bin: this.o.claude },
        secrets: {},
        plugin_dir: pluginDir,
        data_dir: dataDir,
        plexus_version: this.version,
        log_level: "info",
      });
      this.expectOk(init, `${id} init`);
    }
  }

  async launch() {
    if (this.o.model) {
      this.model = this.o.model;
      show("model:", `${this.model} (from --model)`);
    } else {
      const m = await this.call(this.runtime, "model", { tier: "cheap" });
      this.expectOk(m, "model");
      this.model = m.id;
    }
    const launched = await this.call(
      this.runtime,
      "launch",
      launchParams({
        model: this.model,
        cwd: /** @type {string} */ (this.worktree),
        name: this.names.name,
      }),
    );
    this.expectOk(launched, "launch");
    if (launched.stdin !== undefined)
      fail("launch put the prompt on stdin; host spawn params cannot carry it");
    this.launched = launched;
  }

  async spawn() {
    this.spawnTried = true;
    const result = await this.call(
      this.host,
      "spawn",
      spawnParams({
        names: this.names,
        repo: this.repo,
        root: /** @type {string} */ (this.root),
        base: this.o.base,
        model: this.model,
        launch: /** @type {{argv: string[]}} */ (this.launched),
      }),
      { ms: SLOW_CALL_MS },
    );
    this.expectOk(result, "spawn");
    this.ref = result.ref;
    const ref = /** @type {Ref} */ (this.ref);
    if (typeof ref?.id !== "string" || !ref.id)
      fail("spawn returned no ref.id");
    if (ref.worktree !== this.worktree)
      fail(`ref.worktree is ${ref.worktree}, not ${this.worktree}`);
    if (!fs.existsSync(ref.worktree)) fail(`${ref.worktree} was not created`);
  }

  /**
   * Polls `list` until `done` returns true; `done` returns a status to show
   * while waiting.
   * @param {(own: Listed | null) => true | string} done
   */
  async waitList(done) {
    show("request:", "list {} (every second)");
    const end = this.deadline();
    let last = "";
    for (;;) {
      if (this.interrupted) fail("interrupted");
      const result = await this.call(this.host, "list", {}, { quiet: true });
      this.expectOk(result, "list");
      const own = this.own(result.sessions);
      const state = done(own);
      if (state === true) {
        show("result:", this.printList(result));
        return own;
      }
      if (state !== last) show("waiting:", state);
      last = state;
      if (Date.now() > end)
        fail(`timed out after ${this.o.timeoutS}s; last seen: ${state}`);
      await sleep(POLL_MS);
    }
  }

  async ready() {
    await this.waitList((own) => {
      if (!own) return "not listed yet";
      if (own.liveness === "exited") fail("the session exited");
      return own.liveness === "idle" ? true : own.liveness;
    });
    const id = /** @type {Ref} */ (this.ref).id;
    const entry = (await this.agents(false)).find(
      (e) => e?.id === id || e?.sessionId === id,
    );
    show(
      "claude agents --json entry:",
      entry ? redactEntry(entry, this.names.name) : "none",
    );
    if (entry?.state === "blocked")
      fail(
        `the session is waiting for the user (state blocked), for example to log in; see ${this.o.claude} logs ${id}`,
      );
  }

  async send() {
    const rec = await this.ownRecord();
    const r = rec?.record;
    this.marker = r?.statusUpdatedAt ?? r?.updatedAt;
    show(
      "record before:",
      r ? { status: r.status, statusUpdatedAt: this.marker } : "none",
    );
    const started = Date.now();
    const result = await this.call(this.host, "send", {
      ref: this.ref,
      text: WAKE_TEXT,
    });
    show("took:", `${Date.now() - started} ms`);
    this.expectOk(result, "send");
  }

  async woke() {
    if (typeof this.marker !== "number")
      fail("the session record has no statusUpdatedAt or updatedAt to watch");
    const end = this.deadline();
    let last = "";
    for (;;) {
      if (this.interrupted) fail("interrupted");
      const r = (await this.ownRecord())?.record;
      const marker = r?.statusUpdatedAt ?? r?.updatedAt;
      const state = r ? `${r.status} at ${marker}` : "no record";
      if (
        r &&
        marker > /** @type {number} */ (this.marker) &&
        r.status === "idle"
      ) {
        show("record after:", { status: r.status, statusUpdatedAt: marker });
        break;
      }
      if (state !== last) show("waiting:", state);
      last = state;
      if (Date.now() > end)
        fail(
          `the session did not run the wake-up turn within ${this.o.timeoutS}s (its record did not go back to idle after send); last seen: ${state}`,
        );
      await sleep(POLL_MS);
    }
    const logs = await exec(
      [this.o.claude, "logs", /** @type {Ref} */ (this.ref).id],
      { env: claudeEnv() },
    );
    if (logs.exit !== 0) show("logs:", brief(logs));
    show(`${this.o.claude} logs (last ${LOG_LINES} lines):`, "");
    for (const l of lastLines(logs.stdout, LOG_LINES)) out(`    ${l}`);
  }

  async list() {
    const result = await this.listed();
    const own = this.own(result.sessions);
    if (!own) fail("list does not report the session");
    if (!["running", "idle"].includes(own.liveness))
      fail(`list reports the session ${own.liveness}`);
  }

  async release() {
    const result = await this.call(
      this.host,
      "release",
      releaseParams(/** @type {Ref} */ (this.ref)),
      { ms: SLOW_CALL_MS },
    );
    this.expectOk(result, "release");
    this.released = true;
    if (this.worktree && fs.existsSync(this.worktree))
      fail(`${this.worktree} still exists after release`);
  }

  async releasedStep() {
    const result = await this.listed();
    const own = this.own(result.sessions);
    if (own && own.liveness !== "exited")
      fail(`list reports the released session ${own.liveness}`);
    const id = /** @type {Ref} */ (this.ref).id;
    const entry = (await this.agents(true)).find(
      (e) => e?.id === id || e?.sessionId === id,
    );
    show(
      "claude agents --all --json entry:",
      entry ? redactEntry(entry, this.names.name) : "none",
    );
  }

  async interactive() {
    const records = await readSessionRecords(this.sessionsDir);
    const live = liveInteractive(records, isAlive);
    const entries = (await this.agents(false)).filter(
      (e) => e?.kind !== "background",
    );
    show(
      "claude agents --json entries not in the background:",
      entries.map((e) => redactEntry(e, this.names.name)),
    );
    if (live.length === 0) {
      show(
        "skipped:",
        "no session the user opened is running; open `claude` in another terminal to check assumption A3",
      );
      return;
    }
    const result = await this.listed();
    /** @type {string[]} */
    const missing = [];
    for (const { pid, record } of live) {
      const s = /** @type {Listed[]} */ (result.sessions).find(
        (x) => x.ref.id === record.sessionId,
      );
      show(`pid ${pid}:`, s ? s.liveness : "not listed");
      if (!s || s.liveness === "exited") missing.push(String(pid));
    }
    if (missing.length)
      fail(
        `A3 does not hold: list reports the user's open session(s) with pid ${missing.join(", ")} as gone`,
      );
  }

  /** @returns {Promise<boolean>} whether nothing was left behind */
  async cleanup() {
    out("clean-up");
    let clean = true;
    const cmds = fallbackCommands({
      claude: this.o.claude,
      repo: this.repo,
      id: this.ref?.id ?? null,
      worktree: this.worktree ?? "",
      branch: this.names.branch,
    });
    /** @param {string} verb */
    const find = (verb) =>
      /** @type {string[]} */ (cmds.find((c) => c.includes(verb)));
    if (this.ref && !this.released) {
      if (this.host && !this.host.exited) {
        try {
          const r = await this.call(
            this.host,
            "release",
            releaseParams(this.ref),
            { ms: SLOW_CALL_MS },
          );
          this.released = r?.ok === true;
        } catch (err) {
          show("release:", /** @type {Error} */ (err).message);
        }
      }
      if (!this.released) {
        const stop = await this.cmd(find("stop"), { env: claudeEnv() });
        if (stop.exit !== 0) {
          clean = false;
          show(
            "left:",
            `session ${this.ref.id}; stop it with: ${this.o.claude} stop ${this.ref.id}`,
          );
        }
      }
    }
    if (!this.ref && this.spawnTried) {
      // spawn may have started a session it did not report; its name is unique.
      const lost = (await this.agents(false)).find(
        (e) => e?.name === this.names.name && e?.id,
      );
      if (lost) {
        const id = String(lost.id);
        const stop = await this.cmd([this.o.claude, "stop", id], {
          env: claudeEnv(),
        });
        if (stop.exit !== 0) {
          clean = false;
          show(
            "left:",
            `session ${id}; stop it with: ${this.o.claude} stop ${id}`,
          );
        }
      }
    }
    if (this.worktree && fs.existsSync(this.worktree)) {
      const r = await this.cmd(find("worktree"));
      if (r.exit !== 0) {
        clean = false;
        show("left:", `worktree ${this.worktree}`);
      }
    }
    if (this.ownsBranch) {
      const exists = await exec([
        "git",
        "-C",
        this.repo,
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/heads/${this.names.branch}`,
      ]);
      if (exists.exit === 0) {
        const r = await this.cmd(find("branch"));
        if (r.exit !== 0) {
          clean = false;
          show("left:", `branch ${this.names.branch} in ${this.repo}`);
        }
      }
    }
    for (const proc of [this.host, this.runtime]) {
      if (!proc || proc.exited) continue;
      await proc.request("shutdown", {}, STOP_MS);
      await proc.stop(STOP_MS);
    }
    show("plugins:", "stopped");
    if (this.scratch)
      fs.rmSync(this.scratch, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    if (this.root && fs.readdirSync(this.root).length === 0)
      fs.rmdirSync(this.root);
    if (clean) show("result:", "nothing left behind");
    return clean;
  }
}

/** @param {string[]} args @returns {Promise<number>} */
async function main(args) {
  const parsed = parseArgs(args, process.cwd());
  if (parsed.help) {
    out(USAGE);
    return 0;
  }
  if (!parsed.ok) {
    process.stderr.write(`${parsed.error}\n\n${USAGE}\n`);
    return 2;
  }
  return new Smoke(parsed.options).run();
}

process.exit(await main(process.argv.slice(2)));

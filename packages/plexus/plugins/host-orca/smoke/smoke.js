// HO-2: live smoke test of host-orca against the real Orca.
// Drives runtime-claude-code (`model`) and host-orca (`spawn`, `send`, `list`,
// `whoami`, `release`) over their stdio protocol as the core would, then
// stops and releases whatever it started, even after a failure. Run it by
// hand before a release; see README.md. CI never runs it against real Orca.

import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildEnv } from "plexus-plugin-testkit";
import { PluginProcess } from "../../../../plugin-testkit/src/plugin-process.js";
import { cmdLine } from "../../host-claude-code/smoke/steps.js";
import {
  fallbackCommands,
  parentRef,
  parseArgs,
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
const CALL_MS = 30000;
const SLOW_CALL_MS = 120000;
const STOP_MS = 5000;
const STDERR_LINES = 20;
// The tests shorten these; they are not options.
const EXEC_MS = Number(process.env.PX_SMOKE_EXEC_MS) || 60000;
const POLL_MS = Number(process.env.PX_SMOKE_POLL_MS) || 500;
// How long a new worker may show no live state, and a busy worktree may stay.
const GRACE_MS = Number(process.env.PX_SMOKE_GRACE_MS) || 10000;

/**
 * @typedef {import("./steps.js").SmokeOptions} SmokeOptions
 * @typedef {{exit: number, stdout: string, stderr: string}} ExecResult
 * @typedef {{host: string, id: string, name: string, worktree?: string, data?: Record<string, string>}} Ref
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

/**
 * The environment for direct `orca` commands: this one without `ORCA_`
 * variables, as the plugin runs them. Orca would take the call as that
 * session's and refuse `--from`.
 */
function orcaEnv() {
  /** @type {Record<string, string>} */
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.toUpperCase().startsWith("ORCA_")) env[k] = v;
  }
  return env;
}

/**
 * Kills a child and its descendants: a `.cmd` file runs under cmd.exe.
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

/** The error code of an `orca ... --json` failure, if its stdout says one. @param {ExecResult} r */
function orcaCode(r) {
  try {
    return String(JSON.parse(r.stdout)?.error?.code ?? "");
  } catch {
    return "";
  }
}

/**
 * What to print of a command. Orca's own output can name other sessions, so
 * only its exit status and error code are shown.
 * @param {ExecResult} r @param {boolean} isOrca
 */
function brief(r, isOrca) {
  const code = isOrca ? orcaCode(r) : "";
  const text = (/** @type {string} */ s) =>
    JSON.stringify(lastLines(s, 3).join(" | "));
  return [
    `exit ${r.exit}`,
    code && `error ${code}`,
    !isOrca && r.stdout.trim() && `stdout ${text(r.stdout)}`,
    r.stderr.trim() && `stderr ${text(r.stderr)}`,
  ]
    .filter(Boolean)
    .join(", ");
}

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
    this.repo = options.repo;
    /** @type {string | null} */
    this.scratch = null;
    /** Whether the branch was checked absent, so the run may delete it. */
    this.ownsBranch = false;
    /** @type {PluginProcess | null} */
    this.runtime = null;
    /** @type {PluginProcess | null} */
    this.host = null;
    this.model = "";
    /** @type {Ref | null} */
    this.ref = null;
    this.released = false;
    this.spawnTried = false;
    this.spawnedAt = 0;
    this.interrupted = false;
    /** Follow-up dispatches of the worker's terminal, still to release. */
    this.followIds = new Set();
    this.followLeft = new Set();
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
    out("Plexus host-orca live smoke test");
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
      case "model":
        return this.pickModel();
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
      case "whoami":
        return this.whoami();
      case "release":
        return this.release();
      case "released":
        return this.releasedStep();
      default:
        fail(`unknown step ${step}`);
    }
  }

  /**
   * Runs a command, printing it and its result.
   * @param {string[]} argv
   */
  async cmd(argv) {
    show("run:", argv);
    const isOrca = argv[0] === this.o.orca;
    const r = await exec(argv, isOrca ? { env: orcaEnv() } : {});
    show("result:", brief(r, isOrca));
    return r;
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
      { print: this.printList },
    );
    this.expectOk(result, "list");
    return result;
  }

  deadline() {
    return Date.now() + this.o.timeoutS * 1000;
  }

  /**
   * Polls `list` until `done` returns true; `done` returns a status to show
   * while waiting.
   * @param {(own: Listed | null, sessions: Listed[]) => true | string} done
   */
  async waitList(done) {
    show("request:", "list {} (repeatedly)");
    const end = this.deadline();
    let last = "";
    for (;;) {
      if (this.interrupted) fail("interrupted");
      const result = await this.call(this.host, "list", {}, { quiet: true });
      this.expectOk(result, "list");
      const own = this.own(result.sessions);
      const state = done(own, result.sessions);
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

  async preflight() {
    show(
      "platform:",
      `${process.platform} ${os.release()}, node ${process.version}`,
    );
    show("parent:", this.o.parentHandle);
    const answer = await this.cmd([
      this.o.orca,
      "orchestration",
      "worker-list",
      "--json",
    ]);
    if (answer.exit !== 0)
      fail(`${this.o.orca} did not answer: is Orca running?`);
    try {
      this.repo = fs.realpathSync(this.o.repo);
    } catch {
      fail(`--repo ${this.o.repo} does not exist`);
    }
    const top = await this.git(["rev-parse", "--show-toplevel"]);
    if (top.exit !== 0) fail(`${this.repo} is not a git repository`);
    const head = await this.git(["rev-parse", "--verify", "--quiet", "HEAD"]);
    if (head.exit !== 0) fail(`${this.repo} has no commit`);
    if (this.o.placement === "new_worktree") {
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
    }
    this.scratch = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "px-smoke-plugins-")),
    );
  }

  async start() {
    const scratch = /** @type {string} */ (this.scratch);
    const dataDir = path.join(scratch, "data");
    fs.mkdirSync(dataDir);
    for (const [label, pkg, id, iface, config] of [
      ["runtime", RUNTIME_PKG, "runtime-claude-code", "runtime", {}],
      ["host", HOST_PKG, "host-orca", "host", { orca_bin: this.o.orca }],
    ]) {
      const pluginDir = path.join(scratch, String(id));
      fs.mkdirSync(pluginDir);
      const proc = new PluginProcess({
        command: process.execPath,
        args: [path.join(String(pkg), "src", "index.js")],
        cwd: String(pkg),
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
        config,
        secrets: {},
        plugin_dir: pluginDir,
        data_dir: dataDir,
        plexus_version: this.version,
        log_level: "info",
      });
      this.expectOk(init, `${id} init`);
    }
  }

  async pickModel() {
    if (this.o.model) {
      this.model = this.o.model;
      show("model:", `${this.model} (from --model)`);
      return;
    }
    const m = await this.call(this.runtime, "model", { tier: "cheap" });
    this.expectOk(m, "model");
    this.model = m.id;
  }

  async spawn() {
    this.spawnTried = true;
    const result = await this.call(
      this.host,
      "spawn",
      spawnParams({
        names: this.names,
        repo: this.repo,
        root: path.join(os.tmpdir(), "px-smoke-worktrees"),
        base: this.o.base,
        model: this.model,
        placement: this.o.placement,
        parent: parentRef(this.o.parentHandle),
      }),
      { ms: SLOW_CALL_MS },
    );
    this.expectOk(result, "spawn");
    this.ref = result.ref;
    this.spawnedAt = Date.now();
    const ref = /** @type {Ref} */ (this.ref);
    if (ref?.host !== "orca" || typeof ref.id !== "string" || !ref.id)
      fail("spawn returned no orca ref with an id");
    const data = ref.data ?? {};
    for (const key of ["run", "task", "from", "handle"])
      if (typeof data[key] !== "string" || !data[key])
        fail(`ref.data.${key} is missing`);
    if (data.from !== this.o.parentHandle)
      fail(`ref.data.from is ${data.from}, not the parent handle`);
    if (this.o.placement === "folder") {
      if (ref.worktree !== undefined)
        fail("a folder placement must not return ref.worktree");
    } else if (!ref.worktree || !path.isAbsolute(ref.worktree)) {
      fail("spawn returned no absolute ref.worktree");
    } else if (!fs.existsSync(ref.worktree)) {
      fail(`${ref.worktree} was not created`);
    }
  }

  async ready() {
    await this.waitList((own) => {
      if (!own) return "not listed yet";
      if (own.liveness === "exited") {
        // Orca can show a new worker with no live state for a moment.
        if (Date.now() - this.spawnedAt > GRACE_MS)
          fail("the worker exited before its first turn ended");
        return "exited (within the grace period)";
      }
      return own.liveness === "idle" ? true : own.liveness;
    });
  }

  async send() {
    const result = await this.call(this.host, "send", {
      ref: this.ref,
      text: WAKE_TEXT,
    });
    this.expectOk(result, "send");
  }

  /**
   * The follow-up dispatches Orca made for the worker's terminal: another
   * dispatch with the worker's terminal handle (host.md 6).
   * @param {Listed[]} sessions
   */
  followUps(sessions) {
    const ref = /** @type {Ref} */ (this.ref);
    return sessions.filter(
      (s) => s.ref.id !== ref.id && s.ref.data?.handle === ref.data?.handle,
    );
  }

  async woke() {
    let ranOwn = false;
    let ranFollow = false;
    /** @type {string | null} */
    let followId = null;
    await this.waitList((own, sessions) => {
      if (own?.liveness === "running") ranOwn = true;
      const follow = this.followUps(sessions)[0];
      if (follow) {
        followId = follow.ref.id;
        this.followIds.add(follow.ref.id);
        if (follow.liveness === "running") ranFollow = true;
        if (ranFollow && follow.liveness === "idle") return true;
      }
      if (ranOwn && own?.liveness === "idle") return true;
      if (own?.liveness === "exited" && !follow) fail("the worker exited");
      return follow
        ? `follow-up ${follow.ref.id} ${follow.liveness}`
        : `${own?.liveness ?? "not listed"}, waiting for the wake-up turn to start`;
    }).catch((err) => {
      if (err instanceof StepFailure && /timed out/.test(err.message))
        fail(
          `the worker did not run the wake-up turn within ${this.o.timeoutS}s (neither the worker nor a follow-up dispatch showed running and then idle after send); ${err.message}`,
        );
      throw err;
    });
    show("follow-up dispatch:", followId ?? "none (the worker ran it itself)");
    const after = this.own(
      (await this.call(this.host, "list", {}, { quiet: true })).sessions,
    );
    show(
      "list for ref.id after the wake:",
      after
        ? { liveness: after.liveness, handle: after.ref.data?.handle ?? null }
        : "not listed",
    );
  }

  /** Stops and releases every follow-up dispatch of the worker's terminal. */
  async releaseFollowUps() {
    if (!this.ref || !this.host || this.host.exited) return;
    const listed = await this.call(this.host, "list", {}, { quiet: true });
    if (listed?.ok === true)
      for (const f of this.followUps(listed.sessions))
        this.followIds.add(f.ref.id);
    for (const id of this.followIds) {
      const [stop, release] = fallbackCommands({
        orca: this.o.orca,
        repo: this.repo,
        id,
        worktree: null,
        branch: null,
      });
      await this.cmd(stop);
      const r = await this.cmd(release);
      if (r.exit === 0 || orcaCode(r) === "already_released") {
        this.followIds.delete(id);
        this.followLeft.delete(id);
      } else this.followLeft.add(id);
    }
  }

  async list() {
    const result = await this.listed();
    const own = this.own(result.sessions);
    if (!own) fail("list does not report the worker");
    if (!["running", "idle"].includes(own.liveness))
      fail(`list reports the worker ${own.liveness}`);
  }

  async whoami() {
    const ref = /** @type {Ref} */ (this.ref);
    const result = await this.call(this.host, "whoami", {
      env: { ORCA_TERMINAL_HANDLE: ref.data?.handle },
    });
    this.expectOk(result, "whoami");
    // After a wake-up Orca's follow-up dispatch owns the terminal handle.
    if (result.ref?.id !== ref.id && !this.followIds.has(result.ref?.id))
      fail(
        `whoami named ${result.ref?.id}, not the spawned worker ${ref.id} or its follow-up`,
      );
  }

  async release() {
    const ref = /** @type {Ref} */ (this.ref);
    await this.releaseFollowUps();
    const result = await this.call(this.host, "release", releaseParams(ref), {
      ms: SLOW_CALL_MS,
    });
    this.expectOk(result, "release");
    this.released = true;
    if (ref.worktree && fs.existsSync(ref.worktree))
      fail(`${ref.worktree} still exists after release`);
  }

  async releasedStep() {
    const result = await this.listed();
    const own = this.own(result.sessions);
    if (own && own.liveness !== "exited")
      fail(`list reports the released worker ${own.liveness}`);
    const ref = /** @type {Ref} */ (this.ref);
    if (ref.worktree && (await this.worktreePath()))
      fail(`git still lists the worktree ${ref.worktree}`);
  }

  /** The worktree of the smoke branch, from git; null when there is none. */
  async worktreePath() {
    if (!this.ownsBranch) return null;
    const r = await exec(
      ["git", "-C", this.repo, "worktree", "list", "--porcelain"],
      {},
    );
    let current = "";
    for (const line of r.stdout.split(/\r?\n/)) {
      if (line.startsWith("worktree ")) current = line.slice(9);
      if (line === `branch refs/heads/${this.names.branch}`) return current;
    }
    return null;
  }

  /**
   * Removes the worktree with Orca, never forced, retrying while it stays
   * busy: on Windows a stopped worker can hold its folder for a while.
   * @param {string} worktree
   */
  async removeWorktree(worktree) {
    const [rm] = fallbackCommands({
      orca: this.o.orca,
      repo: this.repo,
      id: null,
      worktree,
      branch: null,
    });
    const end = Date.now() + GRACE_MS;
    for (;;) {
      const r = await this.cmd(rm);
      if (r.exit === 0) return true;
      if (Date.now() > end) return false;
      await sleep(POLL_MS);
    }
  }

  /** @returns {Promise<boolean>} whether nothing was left behind */
  async cleanup() {
    out("clean-up");
    let clean = true;
    const id = this.ref?.id ?? null;
    if (this.ref) {
      await this.releaseFollowUps().catch((err) =>
        show("follow-ups:", /** @type {Error} */ (err).message),
      );
      for (const f of this.followLeft) {
        clean = false;
        show(
          "left:",
          `follow-up dispatch ${f}; release it with ${this.o.orca} orchestration worker-release --dispatch ${f}`,
        );
      }
    }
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
        const [stop, release] = fallbackCommands({
          orca: this.o.orca,
          repo: this.repo,
          id,
          worktree: null,
          branch: null,
        });
        await this.cmd(stop);
        const r = await this.cmd(release);
        // A worker the stop already released answers already_released.
        if (r.exit !== 0 && orcaCode(r) !== "already_released") {
          clean = false;
          show(
            "left:",
            `worker ${id}; release it with: ${release.slice(0, -1).join(" ")}`,
          );
        }
      }
    }
    const worktree = (await this.worktreePath()) ?? null;
    if (worktree && !(await this.removeWorktree(worktree))) {
      clean = false;
      show(
        "left:",
        `worktree ${worktree}; remove it with: ${this.o.orca} worktree rm --worktree path:${worktree}`,
      );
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
        const [del] = fallbackCommands({
          orca: this.o.orca,
          repo: this.repo,
          id: null,
          worktree: null,
          branch: this.names.branch,
        });
        const r = await this.cmd(del);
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
    if (clean) show("result:", "nothing left behind");
    return clean;
  }
}

/** @param {string[]} args @returns {Promise<number>} */
async function main(args) {
  const parsed = parseArgs(args, process.cwd(), process.env);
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

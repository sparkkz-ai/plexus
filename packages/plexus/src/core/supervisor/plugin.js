// One running plugin process: protocol 1 over stdin and stdout (plugin README
// section 4), call timeouts with `ping` (3.6), crash detection (3.5) and the
// shutdown sequence (3.9). The supervisor (index.js) owns states and policy.

import { execFile, spawn } from "node:child_process";
import {
  createLineReader,
  encodeMessage,
  MAX_MESSAGE_BYTES,
  normalizeResponse,
  validateResponse,
} from "plexus-plugin-sdk/protocol";
import {
  DEFAULT_TIMEOUTS,
  EXIT_DRAIN_MS,
  EXIT_WAIT_MS,
  KILL_GRACE_MS,
} from "./timeouts.js";

const STDERR_TAIL = 20;

/**
 * @typedef {{setTimeout(fn: () => void, ms: number): any, clearTimeout(handle: any): void}} Timers
 * @typedef {Record<string, any>} Result
 * @typedef {{
 *   id: number,
 *   method: string,
 *   resolve: (r: Result) => void,
 *   timer: any,
 * }} InFlight
 * @typedef {{
 *   method: string,
 *   params: Record<string, unknown>,
 *   timeoutMs: number,
 *   resolve: (r: Result) => void,
 * }} Queued
 */

/**
 * @param {string} code @param {string} reason
 * @returns {Result}
 */
export function serverFail(code, reason) {
  return { ok: false, code, reason };
}

/**
 * Ends a process tree at once: `taskkill /t /f` on Windows (a `.cmd` launch
 * leaves the plugin under cmd.exe), SIGKILL elsewhere. Windows needs the
 * parent alive for `/t` to find the tree.
 * @param {import("node:child_process").ChildProcess} child
 * @param {NodeJS.Platform} platform
 */
export function killTree(child, platform) {
  if (platform === "win32" && child.pid !== undefined) {
    execFile(
      "taskkill",
      ["/pid", String(child.pid), "/t", "/f"],
      { windowsHide: true },
      () => {
        if (child.exitCode === null && child.signalCode === null)
          child.kill("SIGKILL");
      },
    );
    return;
  }
  child.kill("SIGKILL");
}

export class PluginInstance {
  /**
   * @param {{
   *   pluginId: string,
   *   command: string,
   *   args: string[],
   *   windowsVerbatimArguments?: boolean,
   *   cwd: string,
   *   env: Record<string, string>,
   *   platform: NodeJS.Platform,
   *   timers: Timers,
   *   onStderr: (line: string) => void,
   *   onCrash: (detail: string) => void,
   *   onLateResponse: (id: number, method: string) => void,
   *   redact?: (text: string) => string,
   *   killTree?: typeof killTree,
   * }} options
   */
  constructor(options) {
    this.options = options;
    /** Applied to the stderr tail and crash details (README 3.7). */
    this.redact = options.redact ?? ((/** @type {string} */ text) => text);
    this.killTree = options.killTree ?? killTree;
    this.nextId = 1;
    /** Requests beyond this many in flight wait in the queue (README 4.2). */
    this.maxConcurrency = 1;
    /** @type {Map<number, InFlight>} */
    this.inFlight = new Map();
    /** Ids failed with `timeout` whose late response is discarded. */
    /** @type {Map<number, string>} */
    this.timedOut = new Map();
    /** @type {Queued[]} */
    this.queue = [];
    this.active = 0;
    this.crashed = false;
    this.stopping = false;
    this.exited = false;
    /** @type {string[]} */
    this.stderrTail = [];
    /** @type {() => void} */
    this.markExited = () => {};
    this.exitPromise = new Promise((resolve) => {
      this.markExited = () => resolve(undefined);
    });
    /** @type {import("node:child_process").ChildProcessWithoutNullStreams | null} */
    this.child = null;
    /** @type {any} */
    this.exitTimer = null;
  }

  /**
   * The process has ended: in-flight and queued calls fail `crashed`.
   * @param {string} detail
   */
  finish(detail) {
    if (this.exited) return;
    this.exited = true;
    if (this.exitTimer !== null)
      this.options.timers.clearTimeout(this.exitTimer);
    this.exitTimer = null;
    if (!this.stopping) this.crash(detail);
    this.failAll("crashed", `plugin ${this.options.pluginId} exited`);
    for (const id of this.timedOut.keys()) this.timedOut.delete(id);
    this.markExited();
  }

  /**
   * Ends tracking of a process whose pipes stay open (a surviving child holds
   * them, or the kill did not take): the pipes are closed on this side.
   * @param {string} detail
   */
  abandon(detail) {
    const child = this.child;
    if (child) {
      for (const stream of [child.stdin, child.stdout, child.stderr]) {
        stream?.destroy();
      }
    }
    this.finish(detail);
  }

  spawn() {
    const { command, args, cwd, env, windowsVerbatimArguments } = this.options;
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments,
    });
    this.child = child;
    child.on("close", (code, signal) =>
      this.finish(`process exited (code ${code}, signal ${signal})`),
    );
    // `close` waits for the pipes, which a surviving child may hold open; the
    // exit itself is final once the remaining output has had time to drain.
    child.on("exit", (code, signal) => {
      if (this.exited || this.exitTimer !== null) return;
      this.exitTimer = this.options.timers.setTimeout(() => {
        this.exitTimer = null;
        this.abandon(`process exited (code ${code}, signal ${signal})`);
      }, EXIT_DRAIN_MS);
    });
    child.on("error", (err) => this.finish(`process error: ${err.message}`));
    child.stdin.on("error", () => {});

    const reader = createLineReader({
      onMessage: (msg) => this.onMessage(msg),
      onProtocolViolation: (err) =>
        this.crash(`stdout is not protocol: ${err.message}`),
    });
    child.stdout.on("data", (chunk) => {
      if (!this.crashed) reader.feed(chunk);
    });

    let partial = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (/** @type {string} */ chunk) => {
      partial += chunk;
      let at = partial.indexOf("\n");
      while (at >= 0) {
        this.stderrLine(partial.slice(0, at).replace(/\r$/, ""));
        partial = partial.slice(at + 1);
        at = partial.indexOf("\n");
      }
      if (partial.length > MAX_MESSAGE_BYTES) {
        this.stderrLine(partial);
        partial = "";
      }
    });
    child.stderr.on("end", () => {
      if (partial) this.stderrLine(partial);
      partial = "";
    });
    return this;
  }

  /** @param {string} line */
  stderrLine(line) {
    this.stderrTail.push(this.redact(line));
    if (this.stderrTail.length > STDERR_TAIL) this.stderrTail.shift();
    this.options.onStderr(line);
  }

  /** @param {Record<string, unknown>} msg */
  onMessage(msg) {
    if (this.crashed) return;
    const check = validateResponse(msg);
    if (!check.valid) {
      this.crash(`invalid response: ${check.error}`);
      return;
    }
    const id = /** @type {number} */ (msg.id);
    const call = this.inFlight.get(id);
    if (call) {
      this.inFlight.delete(id);
      this.options.timers.clearTimeout(call.timer);
      this.active -= 1;
      call.resolve(normalizeResponse(msg));
      this.drain();
      return;
    }
    const lateMethod = this.timedOut.get(id);
    if (lateMethod !== undefined) {
      this.timedOut.delete(id);
      this.options.onLateResponse(id, lateMethod);
      return;
    }
    this.crash(`response with unknown id ${id}`);
  }

  /**
   * Sends one request. `priority` requests (ping, shutdown, the start
   * sequence) skip the concurrency queue.
   * @param {string} method
   * @param {Record<string, unknown>} params
   * @param {{timeoutMs: number, priority?: boolean}} options
   * @returns {Promise<Result>}
   */
  request(method, params, { timeoutMs, priority = false }) {
    if (this.crashed || this.exited) {
      return Promise.resolve(
        serverFail("crashed", `plugin ${this.options.pluginId} crashed`),
      );
    }
    return new Promise((resolve) => {
      if (!priority && this.active >= this.maxConcurrency) {
        this.queue.push({ method, params, timeoutMs, resolve });
        return;
      }
      this.dispatch(method, params, timeoutMs, resolve);
    });
  }

  /**
   * @param {string} method @param {Record<string, unknown>} params
   * @param {number} timeoutMs @param {(r: Result) => void} resolve
   */
  dispatch(method, params, timeoutMs, resolve) {
    const id = this.nextId++;
    const timer = this.options.timers.setTimeout(
      () => this.onTimeout(id),
      timeoutMs,
    );
    this.inFlight.set(id, { id, method, resolve, timer });
    this.active += 1;
    const child = /** @type {any} */ (this.child);
    if (child?.stdin.writable) {
      child.stdin.write(
        encodeMessage({ jsonrpc: "2.0", id, method, params: params ?? {} }),
      );
    }
  }

  drain() {
    while (this.queue.length > 0 && this.active < this.maxConcurrency) {
      const next = /** @type {Queued} */ (this.queue.shift());
      this.dispatch(next.method, next.params, next.timeoutMs, next.resolve);
    }
  }

  /** @param {number} id */
  onTimeout(id) {
    const call = this.inFlight.get(id);
    if (!call) return;
    this.inFlight.delete(id);
    this.timedOut.set(id, call.method);
    this.active -= 1;
    call.resolve(
      serverFail("timeout", `${call.method} did not answer in time`),
    );
    if (call.method === "ping") {
      this.crash("ping unanswered");
      return;
    }
    this.drain();
    if (
      !this.stopping &&
      !this.crashed &&
      call.method !== "shutdown" &&
      call.method !== "describe"
    ) {
      this.request(
        "ping",
        {},
        {
          timeoutMs: DEFAULT_TIMEOUTS.ping,
          priority: true,
        },
      );
    }
  }

  /** @param {string} code @param {string} reason */
  failAll(code, reason) {
    for (const call of this.inFlight.values()) {
      this.options.timers.clearTimeout(call.timer);
      call.resolve(serverFail(code, reason));
    }
    this.inFlight.clear();
    for (const q of this.queue.splice(0)) q.resolve(serverFail(code, reason));
    this.active = 0;
  }

  /**
   * A crash (README 3.5): in-flight calls fail `crashed` and the process
   * tree is killed. Not a crash while shutting down.
   * @param {string} detail
   */
  crash(detail) {
    if (this.crashed || this.stopping) return;
    this.crashed = true;
    this.failAll("crashed", `plugin ${this.options.pluginId} crashed`);
    if (!this.exited && this.child) {
      this.killTree(this.child, this.options.platform);
    }
    this.options.onCrash(this.redact(detail));
  }

  /**
   * Resolves true when the process exits within `ms` (injected timers).
   * @param {number} ms
   */
  waitExit(ms) {
    if (this.exited) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = this.options.timers.setTimeout(() => resolve(false), ms);
      this.exitPromise.then(() => {
        this.options.timers.clearTimeout(timer);
        resolve(true);
      });
    });
  }

  /**
   * README 3.9: `shutdown` (5 s), close stdin, wait 5 s for exit, SIGTERM,
   * wait 2 s, then kill the process tree. Windows has no SIGTERM a process can
   * handle, and terminating the direct child first would orphan the tree
   * under a `.cmd` launch, so there the tree is killed at once. The wait after
   * the kill is bounded too.
   */
  async stop() {
    if (this.exited) return;
    if (!this.crashed) {
      this.stopping = true;
      await this.request(
        "shutdown",
        {},
        {
          timeoutMs: DEFAULT_TIMEOUTS.shutdown,
          priority: true,
        },
      );
    }
    this.stopping = true;
    const child = /** @type {any} */ (this.child);
    if (!child) return;
    if (!child.stdin.destroyed) child.stdin.end();
    if (await this.waitExit(EXIT_WAIT_MS)) return;
    if (this.options.platform !== "win32") {
      child.kill("SIGTERM");
      if (await this.waitExit(KILL_GRACE_MS)) return;
    }
    this.killTree(child, this.options.platform);
    if (await this.waitExit(KILL_GRACE_MS)) return;
    this.abandon(`plugin ${this.options.pluginId} did not exit after kill`);
  }
}

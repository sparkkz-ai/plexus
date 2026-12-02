import { execFile, spawn } from "node:child_process";

/**
 * @typedef {{dir: "out" | "in", raw: string, msg?: any, method?: string}} TranscriptEntry
 * @typedef {{response?: any, timeout?: true, exited?: true}} Outcome
 */

/**
 * One plugin child process speaking protocol 1 over stdin and stdout.
 * Records every line in both directions, stderr, and the monitor's events.
 */
export class PluginProcess {
  /**
   * @param {{command: string, args: string[], windowsVerbatimArguments?: boolean, cwd: string, env: Record<string, string>, monitored: boolean}} spec
   */
  constructor(spec) {
    this.spec = spec;
    /** @type {TranscriptEntry[]} */
    this.transcript = [];
    /** @type {any[]} */
    this.events = [];
    this.stderr = "";
    /** Label stamped on monitor events, the test that was running. */
    this.phase = "";
    this.exited = false;
    /** @type {number | null} */
    this.exitCode = null;
    this.nextId = 1;
    /** @type {Map<number, string>} */
    this.methods = new Map();
    /** @type {Map<number, (o: Outcome) => void>} */
    this.pending = new Map();
    /** @type {Promise<void>} */
    this.exitPromise = Promise.resolve();
    /** @type {any} */
    this.child = null;
  }

  start() {
    const { command, args, cwd, env, monitored, windowsVerbatimArguments } =
      this.spec;
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe", monitored ? "pipe" : "ignore"],
      windowsHide: true,
      windowsVerbatimArguments,
    });
    this.child = child;
    this.exitPromise = new Promise((resolve) => {
      const finish = (/** @type {number | null} */ code) => {
        if (this.exited) return;
        this.exited = true;
        this.exitCode = code;
        for (const done of this.pending.values()) done({ exited: true });
        this.pending.clear();
        resolve();
      };
      child.on("close", finish);
      child.on("error", (/** @type {Error} */ err) => {
        this.stderr += `spawn failed: ${err.message}\n`;
        finish(null);
      });
    });
    child.stdin.on("error", () => {});
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (/** @type {string} */ d) => {
      this.stderr += d;
    });
    lines(child.stdout, (line) => this.onLine(line));
    if (monitored && child.stdio[3]) {
      const channel = /** @type {import("node:stream").Readable} */ (
        child.stdio[3]
      );
      lines(channel, (line) => {
        try {
          this.events.push({ ...JSON.parse(line), phase: this.phase });
        } catch {
          // ignore
        }
      });
    }
    return this;
  }

  /** @param {string} raw */
  onLine(raw) {
    /** @type {TranscriptEntry} */
    const entry = { dir: "in", raw };
    try {
      entry.msg = JSON.parse(raw);
    } catch {
      this.transcript.push(entry);
      return;
    }
    this.transcript.push(entry);
    const id = entry.msg?.id;
    if (Number.isInteger(id)) {
      entry.method = this.methods.get(id);
      const done = this.pending.get(id);
      if (done) {
        this.pending.delete(id);
        done({ response: entry.msg });
      }
    }
  }

  /**
   * Writes requests in a single write and returns their ids.
   * @param {[string, any][]} calls
   */
  sendMany(calls) {
    const ids = [];
    let text = "";
    for (const [method, params] of calls) {
      const id = this.nextId++;
      const msg = { jsonrpc: "2.0", id, method, params };
      const raw = JSON.stringify(msg);
      this.methods.set(id, method);
      this.transcript.push({ dir: "out", raw, msg, method });
      text += `${raw}\n`;
      ids.push(id);
    }
    if (!this.exited && this.child?.stdin.writable)
      this.child.stdin.write(text);
    return ids;
  }

  /** @param {string} method @param {any} [params] */
  send(method, params = {}) {
    return this.sendMany([[method, params]])[0];
  }

  /**
   * Waits for the response to `id`. A response that arrives after the
   * timeout is kept in the transcript and otherwise discarded.
   * @param {number} id @param {number} ms
   * @returns {Promise<Outcome>}
   */
  wait(id, ms) {
    const seen = this.transcript.find(
      (e) => e.dir === "in" && e.msg?.id === id,
    );
    if (seen) return Promise.resolve({ response: seen.msg });
    if (this.exited) return Promise.resolve({ exited: true });
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ timeout: true });
      }, ms);
      this.pending.set(id, (outcome) => {
        clearTimeout(timer);
        resolve(outcome);
      });
    });
  }

  /** @param {string} method @param {any} params @param {number} ms */
  request(method, params, ms) {
    return this.wait(this.send(method, params), ms);
  }

  closeStdin() {
    if (this.child && !this.child.stdin.destroyed) this.child.stdin.end();
  }

  /**
   * @param {number} ms
   * @returns {Promise<boolean>} whether the process exited in time
   */
  async waitExit(ms) {
    if (this.exited) return true;
    /** @type {any} */
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(resolve, ms);
    });
    await Promise.race([this.exitPromise, timeout]);
    clearTimeout(timer);
    return this.exited;
  }

  /**
   * Ends the process however it can (README 3.9): stdin closed, then
   * SIGTERM, then after `graceMs` SIGKILL (on Windows, `taskkill /t /f` on
   * the process tree, since a `.cmd` launch leaves the plugin under cmd.exe).
   * @param {number} graceMs
   */
  async stop(graceMs) {
    if (!this.child || this.exited) return;
    this.closeStdin();
    this.child.kill("SIGTERM");
    if (await this.waitExit(graceMs)) return;
    if (process.platform === "win32" && this.child.pid !== undefined) {
      await new Promise((resolve) => {
        execFile(
          "taskkill",
          ["/pid", String(this.child.pid), "/t", "/f"],
          { windowsHide: true },
          () => resolve(undefined),
        );
      });
    }
    if (!this.exited) this.child.kill("SIGKILL");
    await this.waitExit(graceMs);
  }
}

/**
 * Calls `onLine` for each LF-terminated line (a trailing CR is dropped).
 * @param {import("node:stream").Readable} stream
 * @param {(line: string) => void} onLine
 */
function lines(stream, onLine) {
  let buffer = "";
  stream.setEncoding("utf8");
  stream.on("data", (/** @type {string} */ chunk) => {
    buffer += chunk;
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      onLine(buffer.slice(0, index).replace(/\r$/, ""));
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
    }
  });
  stream.on("end", () => {
    if (buffer) onLine(buffer);
    buffer = "";
  });
}

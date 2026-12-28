// The tray's main process logic (ux/tray.md sections 1, 2, 6 and 9): finds
// the server through `.plexus/server.json`, reads the user token from the
// secret store, follows `/health` and the event stream, and keeps the seven
// states. Electron stays behind `shell`, so this runs in plain Node.
//
// The token lives only in this closure. It goes into request headers and
// nowhere else: not into a snapshot, a notification or a log line.

import { createRedactor, findServer, httpJson, USER_TOKEN } from "./core.js";
import { STATES, statusLine } from "./states.js";
import { openEventStream } from "./stream.js";

/** How long Start waits for `/health` (ux/tray.md section 6). */
export const START_WAIT_MS = 30000;
const RESTARTING = "Restarting Plexus…";
const START_POLL_MS = 500;
/** How long a restart may take before the tray says it failed. */
export const RESTART_WAIT_MS = 30000;
/** `board.show` is refetched at most once per this (api/http.md S7). */
export const BOARD_INTERVAL_MS = 1000;
/** How often `watch()` checks `/health`. */
export const CHECK_INTERVAL_MS = 5000;

/**
 * @typedef {import("./states.js").TrayState} TrayState
 *
 * @typedef {object} Snapshot What the shell and any window may see.
 * @property {TrayState} state
 * @property {string} status The menu status line.
 * @property {unknown[]} needsYou `board.show` `needs_you`.
 *
 * @typedef {object} Notice
 * @property {string} text
 * @property {string[]} buttons
 *
 * @typedef {object} Shell The Electron side: icon, menu and notifications.
 * @property {(snapshot: Snapshot) => void} render
 * @property {(notice: Notice) => void} notify
 *
 * @typedef {object} StartResult The outcome of `plexus start`.
 * @property {number} code
 * @property {string} stdout
 * @property {string} stderr
 *
 * @typedef {object} Timers
 * @property {(fn: () => void, ms: number) => any} setTimeout
 * @property {(handle: any) => void} clearTimeout
 *
 * @typedef {object} TrayDeps
 * @property {string} data The data folder.
 * @property {{ get(account: string): Promise<string | null | undefined> }} secrets
 * @property {{ nowMs(): number }} clock
 * @property {Timers} timers
 * @property {Shell} shell
 * @property {(line: string) => void} log
 * @property {() => Promise<StartResult>} runStart Runs `plexus start`.
 */

/** @param {TrayDeps} d */
export function createTray(d) {
  const redactor = createRedactor();
  /** @type {string | null} */
  let token = null;
  /** @type {TrayState} */
  let state = STATES.stopped;
  /** @type {string | undefined} */
  let version;
  /** @type {unknown[]} */
  let needsYou = [];
  /** A status line that replaces the state's own while connected. */
  /** @type {string | null} */
  let note = null;
  /** The stream was accepted since `/health` last failed. */
  let connected = false;
  /** @type {"stop" | "restart" | null} */
  let expecting = null;
  /** The restart being waited for: the old server's pid, and when to give up. */
  let restarting = { pid: /** @type {number | null} */ (null), until: 0 };
  let starting = false;
  let closed = false;
  /** @type {number | null} */
  let port = null;
  /** @type {number | null} */
  let pid = null;
  /** @type {{ close(): void } | null} */
  let stream = null;
  /** @type {string | undefined} */
  let lastEventId;
  /** @type {any} */
  let reconnectTimer = null;
  /** @type {any} */
  let boardTimer = null;
  /** @type {any} */
  let tickTimer = null;
  /** @type {((items: any[]) => void)[]} */
  const needsYouListeners = [];
  let boardBusy = false;
  let boardAgain = false;
  let lastBoardMs = Number.NEGATIVE_INFINITY;
  /** @type {Promise<void> | null} */
  let inflight = null;

  /** @param {string} line */
  const log = (line) => d.log(redactor.redact(line));

  /** @returns {Snapshot} */
  const snapshot = () => ({
    state,
    status: note ?? statusLine(state, { version, needsYou: needsYou.length }),
    needsYou: structuredClone(needsYou),
  });
  const render = () => d.shell.render(snapshot());

  /** @param {TrayState} next */
  const setState = (next) => {
    if (next !== STATES.running && next !== STATES.needsYou) note = null;
    if (next !== state) log(`tray: state ${next}`);
    state = next;
    render();
  };

  /** @param {Notice} notice */
  const notify = (notice) => {
    log(`tray: notification ${notice.text}`);
    d.shell.notify(notice);
  };

  const headers = () => ({
    authorization: `Bearer ${token}`,
    "x-plexus-client": "tray",
  });

  const readToken = async () => {
    if (token) return;
    try {
      const value = await d.secrets.get(USER_TOKEN);
      if (value) {
        redactor.add(value);
        token = value;
      }
    } catch (err) {
      log(`tray: secret store: ${message(err)}`);
    }
  };

  /**
   * The core's discovery: `/health` with no credential, `pid` checked
   * (SCR-089). The token goes only to `/api/*` once this succeeds.
   * @returns {Promise<{ port: number, pid: number, version: string } | null>}
   */
  const health = async () => {
    const found = await findServer(d.data);
    if (found?.health.ok !== true) return null;
    return {
      port: found.port,
      pid: found.health.pid,
      version: found.health.version,
    };
  };

  const dropStream = () => {
    stream?.close();
    stream = null;
    if (reconnectTimer) d.timers.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  };

  const unauthorized = () => {
    token = null;
    connected = false;
    dropStream();
    setState(STATES.notSignedIn);
  };

  /**
   * @param {"GET" | "POST"} method
   * @param {string} pathname
   * @param {Record<string, unknown>} [input]
   */
  const request = async (method, pathname, input) => {
    if (port === null || !token) {
      throw new Error("Plexus server is not running.");
    }
    const r = await httpJson(port, method, pathname, {
      headers: { ...headers(), "content-type": "application/json" },
      body: input === undefined ? undefined : JSON.stringify(input),
    });
    if (r.status === 401) unauthorized();
    return r;
  };

  const fetchBoard = async () => {
    try {
      const r = await request("GET", "/api/q/board.show");
      if (r.status !== 200 || r.json?.ok !== true) return;
      needsYou = Array.isArray(r.json.result?.needs_you)
        ? r.json.result.needs_you
        : [];
      if (connected) {
        setState(needsYou.length > 0 ? STATES.needsYou : STATES.running);
      }
      for (const fn of needsYouListeners) fn(structuredClone(needsYou));
    } catch (err) {
      log(`tray: board.show: ${message(err)}`);
    }
  };

  const refreshBoard = () => {
    if (boardBusy) {
      boardAgain = true;
      return;
    }
    if (boardTimer) return;
    const wait = lastBoardMs + BOARD_INTERVAL_MS - d.clock.nowMs();
    if (wait > 0) {
      boardTimer = d.timers.setTimeout(() => {
        boardTimer = null;
        refreshBoard();
      }, wait);
      return;
    }
    boardBusy = true;
    lastBoardMs = d.clock.nowMs();
    void fetchBoard().finally(() => {
      boardBusy = false;
      if (boardAgain && !closed) {
        boardAgain = false;
        refreshBoard();
      }
    });
  };

  /** Shown as Starting, with the restart's own status line. */
  const showRestarting = () => {
    setState(STATES.starting);
    note = RESTARTING;
    render();
  };

  /** Checks again in `ms`, unless a check is due already. @param {number} ms */
  const checkIn = (ms) => {
    reconnectTimer ??= d.timers.setTimeout(() => {
      reconnectTimer = null;
      void check();
    }, ms);
  };

  /** @param {number} serverPort */
  const openStream = (serverPort) => {
    /** @type {Record<string, string>} */
    const h = headers();
    if (lastEventId) h["last-event-id"] = lastEventId;
    stream = openEventStream(serverPort, h, {
      onOpen() {
        connected = true;
        // Only a new process shows that it did restart.
        if (expecting === "restart" && pid !== restarting.pid) {
          expecting = null;
          note = null;
          render();
          notify({ text: `Plexus restarted · v${version}`, buttons: [] });
        }
        // A stream resumed with Last-Event-ID sends no `hello`.
        if (
          h["last-event-id"] &&
          state !== STATES.running &&
          state !== STATES.needsYou
        ) {
          refreshBoard();
        }
      },
      onFrame(frame) {
        if (frame.id) lastEventId = frame.id;
        if (["hello", "change", "reset"].includes(frame.event)) refreshBoard();
      },
      onRefused(status) {
        stream = null;
        if (status === 401) unauthorized();
        else log(`tray: event stream refused with ${status}`);
      },
      onClose(retryMs) {
        stream = null;
        log("tray: event stream closed");
        if (closed) return;
        if (expecting === "restart") {
          // At once: a quick restart is over before the next check.
          connected = false;
          showRestarting();
          checkIn(START_POLL_MS);
          return;
        }
        checkIn(retryMs);
      },
    });
  };

  const runCheck = async () => {
    if (starting || closed) return;
    await readToken();
    if (closed) return;
    if (!token) {
      connected = false;
      dropStream();
      setState(STATES.notSignedIn);
      return;
    }
    const up = await health();
    if (closed) return;
    const late = expecting === "restart" && d.clock.nowMs() >= restarting.until;
    if (up) {
      if (late && up.pid === restarting.pid) restartFailed();
      pid = up.pid;
      port = up.port;
      version = up.version;
      if (!stream && !reconnectTimer) openStream(up.port);
      return;
    }
    const wasConnected = connected;
    connected = false;
    port = null;
    dropStream();
    if (late) {
      expecting = null;
      setState(STATES.crashed);
      notify({
        text: "Plexus has not started again after the restart",
        buttons: ["Start", "Open log"],
      });
      return;
    }
    if (expecting === "restart") {
      showRestarting();
      checkIn(START_POLL_MS);
      return;
    }
    if (expecting === "stop") {
      expecting = null;
      setState(STATES.stopped);
      return;
    }
    if (wasConnected) {
      setState(STATES.crashed);
      notify({
        text: "Plexus stopped unexpectedly",
        buttons: ["Start", "Open log"],
      });
      return;
    }
    if (state === STATES.crashed || state === STATES.upgradeNeeded) return;
    setState(STATES.stopped);
  };

  /** Checks `/health` once and updates the state; calls share one run. */
  const check = () => {
    inflight ??= runCheck().finally(() => {
      inflight = null;
    });
    return inflight;
  };

  /** @param {number} ms */
  const sleep = (ms) =>
    new Promise((resolve) => d.timers.setTimeout(() => resolve(null), ms));

  /** Start Plexus (ux/tray.md section 6). */
  const start = async () => {
    if (starting || closed) return;
    starting = true;
    const before = state;
    expecting = null;
    setState(STATES.starting);
    try {
      const r = await d.runStart();
      const output = `${r.stdout}\n${r.stderr}`;
      if (/upgrade Plexus/.test(output)) {
        log(`tray: start refused: ${lastLine(output)}`);
        setState(STATES.upgradeNeeded);
        notify({
          text: "Plexus needs an upgrade to open this data folder.",
          buttons: ["Open log"],
        });
        return;
      }
      let up = null;
      if (r.code === 0) {
        const deadline = d.clock.nowMs() + START_WAIT_MS;
        for (;;) {
          up = await health();
          if (up || closed || d.clock.nowMs() >= deadline) break;
          await sleep(START_POLL_MS);
        }
      }
      if (!up) {
        const last = lastLine(r.stderr) || lastLine(r.stdout);
        log(`tray: start failed: ${last}`);
        setState(before === STATES.crashed ? STATES.crashed : STATES.stopped);
        notify({
          text: `Plexus did not start. The log says: ${last}`,
          buttons: ["Open log"],
        });
        return;
      }
      if (/^already running/m.test(r.stdout)) {
        note = `Plexus is already running (pid ${up.pid})`;
      }
    } finally {
      starting = false;
    }
    await check();
  };

  /** The old server is still the one that runs. */
  const restartFailed = () => {
    expecting = null;
    note = null;
    render();
    notify({ text: "Plexus did not restart", buttons: ["Open log"] });
  };

  /**
   * @param {"server.stop" | "server.restart"} name
   * @returns {Promise<boolean>} False when the server did not take it.
   */
  const serverCommand = async (name) => {
    try {
      const r = await request("POST", `/api/cmd/${name}`, {});
      if (r.json?.ok === true) return true;
      log(`tray: ${name}: ${r.json?.error?.code ?? r.status}`);
    } catch (err) {
      log(`tray: ${name}: ${message(err)}`);
    }
    expecting = null;
    note = null;
    render();
    return false;
  };

  /** @returns {string | null} */
  const origin = () =>
    port === null || !token ? null : `http://127.0.0.1:${port}`;

  return {
    snapshot,
    /**
     * Calls `fn` with the needs-you items after each `board.show`.
     * @param {(items: any[]) => void} fn
     */
    onNeedsYou(fn) {
      needsYouListeners.push(fn);
    },
    check,
    start,
    /** Stop Plexus with `server.stop`; the state becomes Stopped. */
    async stop() {
      expecting = "stop";
      await serverCommand("server.stop");
    },
    /**
     * Restart Plexus with `server.restart`. No crash is reported; a notice
     * says when the new server runs, or that it does not.
     */
    async restart() {
      if (expecting === "restart") return;
      expecting = "restart";
      restarting = { pid, until: d.clock.nowMs() + RESTART_WAIT_MS };
      note = RESTARTING;
      render();
      if (!(await serverCommand("server.restart"))) restartFailed();
    },
    /**
     * Runs a command with the user token (ux/tray.md section 1). For other
     * main-process modules only; never exposed to a window.
     * @param {string} name
     * @param {Record<string, unknown>} [input]
     */
    async call(name, input = {}) {
      const r = await request("POST", `/api/cmd/${name}`, input);
      return { status: r.status, json: r.json };
    },
    /** The discovered server's loopback origin while signed in, else null. */
    origin,
    /**
     * The headers for a window's request (ux/tray.md section 9, constraint
     * 1): only for `/api/*` on the discovered server's origin, else null.
     * For the windows module's request hook; never given to a page.
     * @param {string} url
     * @returns {Record<string, string> | null}
     */
    authHeaders(url) {
      const o = origin();
      if (!o) return null;
      let u;
      try {
        u = new URL(url);
      } catch {
        return null;
      }
      if (u.origin !== o || !u.pathname.startsWith("/api/")) return null;
      return { Authorization: `Bearer ${token}`, "X-Plexus-Client": "tray" };
    },
    /** A window got a 401 from the server: Not signed in. */
    notSignedIn() {
      if (token) unauthorized();
    },
    /** Checks now and then every `CHECK_INTERVAL_MS` until `close()`. */
    watch() {
      const tick = () => {
        if (closed) return;
        tickTimer = d.timers.setTimeout(() => {
          void check().finally(tick);
        }, CHECK_INTERVAL_MS);
      };
      void check().finally(tick);
    },
    close() {
      closed = true;
      dropStream();
      for (const t of [boardTimer, tickTimer]) {
        if (t) d.timers.clearTimeout(t);
      }
      boardTimer = null;
      tickTimer = null;
    },
  };
}

/** @param {string} text */
function lastLine(text) {
  return (
    text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .at(-1) ?? ""
  );
}

/** @param {unknown} err */
function message(err) {
  return err instanceof Error ? err.message : String(err);
}

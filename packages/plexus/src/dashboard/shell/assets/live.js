// The live feed (ux/README.md section 9): one stream at `GET /api/events`,
// read with `fetch` so the page can send `Last-Event-ID` and see a 401.
// Reconnects with backoff; offline after 30 s without a connection, then
// polls `/health` every 15 s.

import { toSignIn } from "./api.js";
import { createSseParser } from "./sse.js";
import { reconnectDelay } from "./timing.js";

/** @typedef {"live" | "reconnecting" | "offline"} LiveState */

const OFFLINE_AFTER_MS = 30000;
const HEALTH_EVERY_MS = 15000;

/**
 * @param {object} handlers
 * @param {(data: any) => void} handlers.hello
 * @param {(data: any) => void} handlers.change
 * @param {(data: any) => void} handlers.reset
 * @param {(state: LiveState) => void} handlers.state
 * @param {() => void} handlers.back Connected again after being offline.
 */
export function createLive(handlers) {
  /** @type {LiveState | null} */
  let state = null;
  /** @type {number | null} */
  let lastRev = null;
  let attempt = 0;
  /** @type {any} */
  let retryTimer = null;
  /** @type {any} */
  let offlineTimer = null;

  /** @param {LiveState} next */
  function setState(next) {
    if (state === next) return;
    state = next;
    handlers.state(next);
  }

  /** @param {import("./sse.js").SseFrame} frame */
  function frame(frame) {
    /** @type {any} */
    let data = null;
    try {
      data = JSON.parse(frame.data);
    } catch {
      return;
    }
    for (const rev of [Number(frame.id), Number(data?.rev)]) {
      if (Number.isInteger(rev) && (lastRev === null || rev > lastRev)) {
        lastRev = rev;
      }
    }
    if (frame.event === "hello") handlers.hello(data);
    else if (frame.event === "change") handlers.change(data);
    else if (frame.event === "reset") handlers.reset(data);
  }

  function lost() {
    if (offlineTimer === null && state !== "offline") {
      offlineTimer = setTimeout(goOffline, OFFLINE_AFTER_MS);
    }
    schedule();
  }

  function goOffline() {
    offlineTimer = null;
    clearTimeout(retryTimer);
    setState("offline");
    schedule();
  }

  function schedule() {
    clearTimeout(retryTimer);
    if (state === "offline") {
      retryTimer = setTimeout(pollHealth, HEALTH_EVERY_MS);
    } else {
      attempt++;
      retryTimer = setTimeout(connect, reconnectDelay(attempt));
    }
  }

  async function pollHealth() {
    let ok = false;
    try {
      ok = (await fetch("/health", { cache: "no-store" })).ok;
    } catch {}
    if (ok) void connect();
    else schedule();
  }

  async function connect() {
    /** @type {Record<string, string>} */
    const headers = { Accept: "text/event-stream" };
    if (lastRev !== null) headers["Last-Event-ID"] = String(lastRev);
    /** @type {Response} */
    let res;
    try {
      res = await fetch("/api/events", {
        headers,
        credentials: "same-origin",
        cache: "no-store",
      });
    } catch {
      failed();
      return;
    }
    if (res.status === 401) {
      toSignIn();
      return;
    }
    if (!res.ok || !res.body) {
      failed();
      return;
    }
    const wasOffline = state === "offline";
    attempt = 0;
    clearTimeout(offlineTimer);
    offlineTimer = null;
    setState("live");
    if (wasOffline) handlers.back();
    const parser = createSseParser(frame);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parser.push(decoder.decode(value, { stream: true }));
      }
    } catch {}
    lost();
  }

  function failed() {
    if (state !== "offline") setState("reconnecting");
    lost();
  }

  return {
    start: () => void connect(),
    /** @returns {LiveState | null} */
    state: () => state,
  };
}

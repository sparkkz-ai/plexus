// Calls to the server's commands (ux/README.md section 1): `GET /api/q/` for
// effect `read`, `POST /api/cmd/` otherwise, with the cookie and
// `X-Plexus-Client: dashboard`.

import { hasUnsavedEdits, showSignedOut } from "./signed-out.js";

/**
 * @typedef {import("./errors.js").ApiErrorShape} ApiErrorShape
 * @typedef {{ result: any, rev: number }} Reply
 */

/** A command that failed with the error shape. */
export class ApiError extends Error {
  /**
   * @param {ApiErrorShape} error
   * @param {number} status
   * @param {string | null} [retryAfter]
   */
  constructor(error, status, retryAfter = null) {
    super(error.message);
    this.name = "ApiError";
    this.code = error.code;
    this.details = error.details ?? {};
    this.request_id = error.request_id;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

/** The server could not be reached. */
export class NetworkError extends Error {
  constructor() {
    super("Plexus server is not reachable");
    this.name = "NetworkError";
  }
}

let leaving = false;
let staying = false;

/**
 * While on, a 401 does not leave the page: the page is signing itself out
 * and shows the signed-out modal instead (settings.md 1.3).
 * @param {boolean} on
 */
export function stayOnSignOut(on) {
  staying = on;
}

/**
 * Goes to the sign-in screen once (a cookie that no longer works). With
 * unsaved edits on the page it shows the signed-out modal instead, so the
 * text stays to be copied (settings.md 3.3).
 */
export function toSignIn() {
  if (leaving || staying) return;
  if (hasUnsavedEdits()) {
    staying = true;
    showSignedOut();
    return;
  }
  leaving = true;
  location.assign("/signin");
}

/**
 * @param {string} url
 * @param {RequestInit} init
 * @returns {Promise<Reply>}
 */
async function request(url, init) {
  /** @type {Response} */
  let res;
  try {
    res = await fetch(url, { credentials: "same-origin", ...init });
  } catch {
    throw new NetworkError();
  }
  /** @type {any} */
  let body = null;
  try {
    body = await res.json();
  } catch {}
  if (res.status === 401) toSignIn();
  if (body?.ok === true) return { result: body.result, rev: Number(body.rev) };
  throw new ApiError(
    body?.error ?? {
      code: "internal",
      message: `HTTP ${res.status}`,
      request_id: res.headers.get("X-Plexus-Request-Id") ?? undefined,
    },
    res.status,
    res.headers.get("Retry-After"),
  );
}

/**
 * Runs a `read` command, args in the query string (API `http.md` 1.1).
 * @param {string} name
 * @param {Record<string, unknown>} [args]
 */
export function read(name, args = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined) continue;
    query.set(key, typeof value === "string" ? value : JSON.stringify(value));
  }
  const qs = query.size > 0 ? `?${query}` : "";
  return request(`/api/q/${name}${qs}`, {
    method: "GET",
    headers: { "X-Plexus-Client": "dashboard" },
  });
}

/**
 * Runs any other command, args as the JSON body.
 * @param {string} name
 * @param {Record<string, unknown>} [args]
 */
export function write(name, args = {}) {
  return request(`/api/cmd/${name}`, {
    method: "POST",
    headers: {
      "X-Plexus-Client": "dashboard",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
  });
}

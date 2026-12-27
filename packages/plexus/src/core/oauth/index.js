// Browser sign-in for plugins whose manifest declares `x-oauth`: an OAuth 2
// authorization-code flow with PKCE (S256) and a loopback redirect, plus the
// refresh of the short-lived access token. The server owns the flow and the
// secret store; the plugin only ever sees the access token as a secret in
// `init`. Nothing here names a particular service.
//
// The manifest declaration (`x-oauth`, a plugin package key):
//   authorize_url, token_url   https (or http on a loopback host)
//   scopes_default             scopes asked for, sent space separated
//   client_id_config           the `plugins.<id>` setting holding the client id
//   scopes_config              optional setting that overrides the scopes
//   client_secret              optional secret name; sent when it is set
//   secret, refresh_secret     secret names the tokens are stored under
//   config_from_token          optional {<setting>: "user_id"}: a setting the
//                              plugin gets from the sign-in when unset

import { createHash, randomBytes as nodeRandomBytes } from "node:crypto";
import http from "node:http";
import { CommandError } from "../registry/errors.js";
import { secretAccount } from "../secrets/store.js";

export const OAUTH_COMMANDS = Object.freeze([
  "plugin.oauthStart",
  "plugin.oauthStatus",
  "plugin.oauthSignOut",
]);

const LISTEN_MS = 5 * 60 * 1000;
const REFRESH_LEAD_MS = 10 * 60 * 1000;
const RETRY_MS = 5 * 60 * 1000;
const MAX_TIMER_MS = 2 ** 31 - 1;
const REQUEST_MS = 20000;
const NAME = /^[a-z][a-z0-9_]{0,63}$/;
// Answers that mean the refresh token will never work again.
const PERMANENT = new Set([
  "invalid_grant",
  "invalid_refresh_token",
  "bad_refresh_token",
  "token_revoked",
  "invalid_client",
  "account_inactive",
  "token_expired",
]);

/**
 * @typedef {object} OAuthDecl
 * @property {string} authorize_url
 * @property {string} token_url
 * @property {string[]} scopes_default
 * @property {string} client_id_config
 * @property {string} [scopes_config]
 * @property {string} [client_secret]
 * @property {string} secret
 * @property {string} refresh_secret
 * @property {Record<string, "user_id">} [config_from_token]
 *
 * @typedef {object} OAuthMeta What is kept about a sign-in besides the tokens.
 * @property {string | null} user_id
 * @property {number} expires_at Epoch ms the access token stops working.
 * @property {{at: number, reason: string, permanent: boolean} | null} error
 *   The last refresh that failed.
 *
 * @typedef {object} MetaStore
 * @property {(id: string) => OAuthMeta | null} get
 * @property {(id: string, meta: OAuthMeta) => void} set
 * @property {(id: string) => void} delete
 * @property {() => string[]} ids
 *
 * @typedef {object} Flow
 * @property {string} id
 * @property {string} url
 * @property {number} expiresAt
 * @property {() => void} cancel
 */

/** @param {string} value */
function allowedUrl(value) {
  try {
    const u = new URL(value);
    if (u.protocol === "https:") return true;
    return (
      u.protocol === "http:" &&
      (u.hostname === "127.0.0.1" || u.hostname === "localhost")
    );
  } catch {
    return false;
  }
}

/**
 * A package's `x-oauth` value when it is well formed and names only secrets
 * the package declares; otherwise null.
 * @param {unknown} raw @param {string[]} declared the package's secret names
 * @returns {OAuthDecl | null}
 */
export function readDecl(raw, declared) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const d = /** @type {Record<string, any>} */ (raw);
  const names = [d.secret, d.refresh_secret, d.client_secret].filter(
    (n) => n !== undefined,
  );
  if (
    typeof d.authorize_url !== "string" ||
    typeof d.token_url !== "string" ||
    !allowedUrl(d.authorize_url) ||
    !allowedUrl(d.token_url) ||
    !Array.isArray(d.scopes_default) ||
    !d.scopes_default.every(
      (/** @type {unknown} */ s) => typeof s === "string",
    ) ||
    typeof d.client_id_config !== "string" ||
    typeof d.secret !== "string" ||
    typeof d.refresh_secret !== "string" ||
    !names.every(
      (n) => typeof n === "string" && NAME.test(n) && declared.includes(n),
    )
  ) {
    return null;
  }
  return /** @type {OAuthDecl} */ (d);
}

/** The `plugin_state` key holding a plugin's sign-in details. */
const META_KEY = "core.oauth";

/**
 * The sign-in details, kept in the state database.
 * @param {import("../store/state/index.js").StateDb} state
 * @param {{ nowMs(): number }} clock
 * @returns {MetaStore}
 */
export function pluginStateMeta({ db }, clock) {
  return {
    get(id) {
      const row = /** @type {{ value: string } | undefined} */ (
        db
          .prepare(
            "SELECT value FROM plugin_state WHERE plugin = ? AND key = ?",
          )
          .get(id, META_KEY)
      );
      return row ? JSON.parse(row.value) : null;
    },
    set(id, meta) {
      db.prepare(
        `INSERT INTO plugin_state (plugin, key, value, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (plugin, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      ).run(id, META_KEY, JSON.stringify(meta), clock.nowMs());
    },
    delete(id) {
      db.prepare("DELETE FROM plugin_state WHERE plugin = ? AND key = ?").run(
        id,
        META_KEY,
      );
    },
    ids() {
      return /** @type {{ plugin: string }[]} */ (
        db
          .prepare("SELECT plugin FROM plugin_state WHERE key = ?")
          .all(META_KEY)
      ).map((r) => r.plugin);
    },
  };
}

/**
 * @param {object} o
 * @param {{has(id: string): boolean, def(id: string): {oauth?: OAuthDecl}, ids(): string[]}} o.plugins
 * @param {() => Record<string, any>} o.settings
 * @param {import("../secrets/store.js").SecretStore} o.store
 * @param {MetaStore} o.meta
 * @param {{nowMs(): number}} o.clock
 * @param {{setTimeout(fn: () => void, ms: number): any, clearTimeout(h: any): void}} o.timers
 * @param {typeof fetch} [o.fetch]
 * @param {(n: number) => Buffer} [o.randomBytes]
 * @param {(secret: string) => unknown} [o.secretChanged] Tells the plugins
 *   that receive `secret` to start again with its new value.
 * @param {(id: string) => unknown} [o.signedIn] After a completed browser
 *   sign-in and the restart: the server polls the plugin right away.
 * @param {(message: string, error?: unknown) => void} [o.log]
 * @param {number} [o.listenMs] How long the loopback listener waits.
 * @param {number} [o.refreshLeadMs] How long before expiry to refresh.
 */
export function createOAuth(o) {
  const fetchFn = o.fetch ?? globalThis.fetch;
  const log = o.log ?? (() => {});
  const listenMs = o.listenMs ?? LISTEN_MS;
  const lead = o.refreshLeadMs ?? REFRESH_LEAD_MS;
  const random = o.randomBytes ?? nodeRandomBytes;
  /** @type {(n: number) => string} */
  const token = (n) => random(n).toString("base64url");

  /** @type {Flow | null} */
  let flow = null;
  /** @type {Map<string, string>} the last ended flow's error per plugin */
  const flowErrors = new Map();
  /** @type {Map<string, any>} */
  const timersById = new Map();
  /** @type {Map<string, Promise<{ok: boolean, reason?: string}>>} */
  const refreshing = new Map();
  let closed = false;

  /** @param {string} id @returns {OAuthDecl | null} */
  function declOf(id) {
    return o.plugins.has(id) ? (o.plugins.def(id).oauth ?? null) : null;
  }

  /** @param {string} id @returns {OAuthDecl} */
  function need(id) {
    if (!o.plugins.has(id)) {
      throw new CommandError("not_found", `Plugin ${id} does not exist.`);
    }
    const decl = declOf(id);
    if (!decl) {
      throw new CommandError("unsupported", `Plugin ${id} has no sign-in.`);
    }
    return decl;
  }

  /** @param {string} id @param {OAuthDecl} d */
  const setting = (id, d) => o.settings().plugins?.[id]?.[d.client_id_config];

  /** @param {string} name */
  const read = (name) => o.store.get(secretAccount(name));

  /**
   * POSTs a token request and reads the answer.
   * @param {OAuthDecl} d @param {Record<string, string>} form
   * @returns {Promise<{ok: boolean, body?: any, reason?: any, permanent?: any}>}
   */
  async function tokenRequest(d, form) {
    const secret = d.client_secret ? await read(d.client_secret) : null;
    const body = new URLSearchParams(form);
    if (secret) body.set("client_secret", secret);
    let res;
    try {
      res = await fetchFn(d.token_url, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
        signal: AbortSignal.timeout(REQUEST_MS),
      });
    } catch {
      return { ok: false, reason: "unreachable", permanent: false };
    }
    /** @type {any} */
    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    const failed = !json || json.ok === false || typeof json.error === "string";
    if (!res.ok || failed) {
      const raw = typeof json?.error === "string" ? json.error : "";
      const reason = /^[a-z_]{1,60}$/.test(raw) ? raw : `http_${res.status}`;
      const permanent =
        PERMANENT.has(reason) ||
        (res.status >= 400 && res.status < 500 && res.status !== 429);
      return { ok: false, reason, permanent };
    }
    const access = json.access_token ?? json.authed_user?.access_token;
    if (typeof access !== "string" || !access) {
      return { ok: false, reason: "no_access_token", permanent: false };
    }
    return { ok: true, body: json };
  }

  /**
   * Stores a token answer: the refresh token first, so a rotated one is never
   * lost, then the access token and what is kept about the sign-in.
   * @param {string} id @param {OAuthDecl} d @param {Record<string, any>} body
   * @param {string | null} keepUser
   */
  async function store(id, d, body, keepUser) {
    if (typeof body.refresh_token === "string" && body.refresh_token) {
      await o.store.set(secretAccount(d.refresh_secret), body.refresh_token);
    }
    const access = body.access_token ?? body.authed_user?.access_token;
    await o.store.set(secretAccount(d.secret), access);
    const user = body.user_id ?? body.authed_user?.id ?? keepUser;
    const seconds = Number(body.expires_in);
    o.meta.set(id, {
      user_id: typeof user === "string" ? user : null,
      expires_at:
        o.clock.nowMs() +
        (Number.isFinite(seconds) && seconds > 0
          ? seconds * 1000
          : 3600 * 1000),
      error: null,
    });
    schedule(id);
  }

  /** @param {string} id @param {number} [after] ms */
  function schedule(id, after) {
    const old = timersById.get(id);
    if (old !== undefined) o.timers.clearTimeout(old);
    timersById.delete(id);
    const meta = o.meta.get(id);
    if (closed || !meta) return;
    const wait = Math.min(
      MAX_TIMER_MS,
      Math.max(1000, after ?? meta.expires_at - lead - o.clock.nowMs()),
    );
    const handle = o.timers.setTimeout(() => {
      timersById.delete(id);
      refresh(id, { force: true })
        .then((r) =>
          r.ok ? o.secretChanged?.(declOf(id)?.secret ?? "") : undefined,
        )
        .catch((err) => log(`oauth: refresh of ${id} failed`, err));
    }, wait);
    handle?.unref?.();
    timersById.set(id, handle);
  }

  /**
   * Refreshes the access token when it is near expiry (or with `force`). A
   * failure keeps the old tokens, so the plugin meets the refusal itself
   * (`unauthorized`), and is recorded for the status. Never throws.
   * @param {string} id @param {{force?: boolean}} [opts]
   * @returns {Promise<{ok: boolean, reason?: string}>}
   */
  function refresh(id, opts = {}) {
    const running = refreshing.get(id);
    if (running) return running;
    const work = (async () => {
      const d = declOf(id);
      const meta = o.meta.get(id);
      if (!d || !meta) return { ok: false, reason: "signed_out" };
      if (!opts.force && meta.expires_at - o.clock.nowMs() > lead) {
        return { ok: true };
      }
      const clientId = setting(id, d);
      const refreshToken = await read(d.refresh_secret);
      if (typeof clientId !== "string" || !clientId || !refreshToken) {
        return fail(id, meta, "no_refresh_token", true);
      }
      const r = await tokenRequest(d, {
        grant_type: "refresh_token",
        client_id: clientId,
        refresh_token: refreshToken,
      });
      if (!r.ok) return fail(id, meta, r.reason, r.permanent);
      await store(id, d, r.body, meta.user_id);
      return { ok: true };
    })()
      .catch((err) => {
        log(`oauth: refreshing ${id}`, err);
        return { ok: false, reason: "internal" };
      })
      .finally(() => refreshing.delete(id));
    refreshing.set(id, work);
    return work;
  }

  /**
   * @param {string} id @param {OAuthMeta} meta @param {string} reason
   * @param {boolean} permanent
   */
  function fail(id, meta, reason, permanent) {
    o.meta.set(id, {
      ...meta,
      error: { at: o.clock.nowMs(), reason, permanent },
    });
    if (!permanent) schedule(id, RETRY_MS);
    return { ok: false, reason };
  }

  /**
   * @param {string} id @param {OAuthDecl} d @param {string} code
   * @param {string} verifier @param {string} redirect
   */
  async function finish(id, d, code, verifier, redirect) {
    const r = await tokenRequest(d, {
      grant_type: "authorization_code",
      client_id: String(setting(id, d)),
      code,
      redirect_uri: redirect,
      code_verifier: verifier,
    });
    if (!r.ok) throw new Error(r.reason);
    await store(id, d, r.body, null);
    await restart(d.secret);
    try {
      await o.signedIn?.(id);
    } catch (err) {
      log(`oauth: after signing in ${id}`, err);
    }
  }

  /**
   * Tells the plugins to start again with the new secret. The tokens are
   * already stored, so a plugin that fails to restart does not undo a sign-in.
   * @param {string} secret
   */
  async function restart(secret) {
    try {
      await o.secretChanged?.(secret);
    } catch (err) {
      log(`oauth: restarting the plugins that use ${secret}`, err);
    }
  }

  /**
   * `plugin.oauthStart`: opens a one-shot listener on 127.0.0.1 and returns
   * the address the user opens in a browser. The code is exchanged when the
   * browser comes back; the outcome shows in `plugin.oauthStatus`.
   * @param {{id: string}} args
   */
  async function start({ id }) {
    const d = need(id);
    const clientId = setting(id, d);
    if (typeof clientId !== "string" || !clientId) {
      throw new CommandError(
        "invalid",
        `Set plugins.${id}.${d.client_id_config} first.`,
      );
    }
    if (flow && flow.id !== id) {
      throw new CommandError(
        "conflict",
        `A sign-in for ${flow.id} is in progress.`,
      );
    }
    flow?.cancel();
    flowErrors.delete(id);

    const verifier = token(32);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const state = token(16);
    const scopesSetting = d.scopes_config
      ? o.settings().plugins?.[id]?.[d.scopes_config]
      : null;
    const scopes =
      Array.isArray(scopesSetting) && scopesSetting.length > 0
        ? scopesSetting
        : d.scopes_default;

    /** @type {Flow | null} */
    let mine = null;
    /** @type {any} */
    let timeout = null;
    /** @param {string | null} error */
    const end = (error) => {
      if (timeout !== null) o.timers.clearTimeout(timeout);
      timeout = null;
      if (flow === mine) flow = null;
      if (error) flowErrors.set(id, error);
      server.close();
      // Let the page just written reach the browser first.
      setImmediate(() => server.closeAllConnections());
    };
    const redirectOf = () =>
      `http://127.0.0.1:${/** @type {any} */ (server.address()).port}/`;
    const server = http.createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      /** @param {number} status @param {string} text */
      const page = (status, text) => {
        res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
        res.end(text);
      };
      if (u.pathname !== "/") {
        res.writeHead(404).end();
        return;
      }
      // A request with another state is not ours: refuse it, keep waiting.
      if (u.searchParams.get("state") !== state) {
        page(400, "Plexus: this is not the sign-in that was started.");
        return;
      }
      const code = u.searchParams.get("code");
      if (!code) {
        const denied = u.searchParams.get("error");
        page(400, "Plexus: sign-in was not completed. You can close this tab.");
        end(denied && /^[a-z_]{1,60}$/.test(denied) ? denied : "no_code");
        return;
      }
      finish(id, d, code, verifier, redirectOf()).then(
        () => {
          page(200, "Plexus: signed in. You can close this tab.");
          end(null);
        },
        (err) => {
          const known =
            err instanceof Error && /^[a-z0-9_]{1,60}$/.test(err.message);
          const why = known ? err.message : "failed";
          if (!known) log(`oauth: signing in ${id} failed: ${err}`, err);
          page(400, `Plexus: sign-in failed (${why}). You can close this tab.`);
          end(why);
        },
      );
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve(undefined));
    });
    const url = new URL(d.authorize_url);
    for (const [k, v] of Object.entries({
      client_id: clientId,
      response_type: "code",
      redirect_uri: redirectOf(),
      scope: scopes.join(" "),
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
    })) {
      url.searchParams.set(k, v);
    }
    const expiresAt = o.clock.nowMs() + listenMs;
    mine = { id, url: url.toString(), expiresAt, cancel: () => end(null) };
    flow = mine;
    timeout = o.timers.setTimeout(() => end("timeout"), listenMs);
    timeout?.unref?.();
    return { url: mine.url, expires_at: new Date(expiresAt).toISOString() };
  }

  /**
   * `plugin.oauthStatus`.
   * @param {{id: string}} args
   */
  function status({ id }) {
    const d = need(id);
    const meta = o.meta.get(id);
    const clientId = setting(id, d);
    const pending = flow?.id === id ? flow : null;
    return {
      id,
      state: pending ? "pending" : meta ? "signed_in" : "signed_out",
      client_id_set: typeof clientId === "string" && clientId.length > 0,
      user_id: meta?.user_id ?? null,
      expires_at: meta ? new Date(meta.expires_at).toISOString() : null,
      url: pending?.url ?? null,
      error: pending
        ? null
        : meta
          ? (meta.error?.reason ?? null)
          : (flowErrors.get(id) ?? null),
    };
  }

  /**
   * `plugin.oauthSignOut`: deletes the tokens; the plugin starts again and
   * fails with `missing_secret` until the next sign-in.
   * @param {{id: string}} args
   */
  async function signOut({ id }) {
    const d = need(id);
    if (flow?.id === id) flow.cancel();
    flowErrors.delete(id);
    forget(id);
    await o.store.delete(secretAccount(d.refresh_secret));
    await o.store.delete(secretAccount(d.secret));
    await restart(d.secret);
    return status({ id });
  }

  /** @param {string} id */
  function forget(id) {
    const old = timersById.get(id);
    if (old !== undefined) o.timers.clearTimeout(old);
    timersById.delete(id);
    o.meta.delete(id);
  }

  return {
    commands: {
      "plugin.oauthStart": start,
      "plugin.oauthStatus": status,
      "plugin.oauthSignOut": signOut,
    },
    refresh,
    /**
     * Before a plugin reads `name`: refreshes it when it is an access token
     * near expiry.
     * @param {string} name
     */
    async fresh(name) {
      for (const id of o.plugins.ids()) {
        if (declOf(id)?.secret === name && o.meta.get(id)) await refresh(id);
      }
    },
    /**
     * A person set or deleted a secret. Replacing the access token by hand is
     * a static token, which wins: the managed sign-in ends.
     * @param {string} name
     */
    async changed(name) {
      for (const id of o.plugins.ids()) {
        const d = declOf(id);
        if (d?.secret !== name || !o.meta.get(id)) continue;
        forget(id);
        await o.store.delete(secretAccount(d.refresh_secret));
      }
    },
    /**
     * Settings a plugin gets from its sign-in when they are unset.
     * @param {string} id @param {Record<string, unknown> | undefined} config
     */
    configFor(id, config) {
      const d = declOf(id);
      const meta = o.meta.get(id);
      if (!d?.config_from_token || !meta?.user_id) return config;
      const out = { ...config };
      for (const [key, from] of Object.entries(d.config_from_token)) {
        if (from === "user_id" && out[key] === undefined) {
          out[key] = meta.user_id;
        }
      }
      return out;
    },
    /** Starts the refresh timers of the sign-ins already stored. */
    init() {
      for (const id of o.meta.ids()) if (declOf(id)) schedule(id);
    },
    /** Stops the timers and any open listener. */
    close() {
      closed = true;
      flow?.cancel();
      for (const h of timersById.values()) o.timers.clearTimeout(h);
      timersById.clear();
    },
  };
}

/**
 * What `plugin.list` shows of a plugin's sign-in; null when it has none.
 * @param {OAuthDecl | undefined} d
 */
export function oauthSummary(d) {
  return d ? { client_id_config: d.client_id_config } : null;
}

// The event stream, `GET /api/events` (spec/api/http.md section 4): one
// `change` frame per committed write transaction carrying the global
// revision and the events' ids, never their contents; replay after
// `Last-Event-ID`; `reset` when retention removed what a client missed.

/**
 * @typedef {import("node:http").IncomingMessage} IncomingMessage
 * @typedef {import("node:http").ServerResponse} ServerResponse
 * @typedef {import("../../../core/store/state/index.js").StateDb} StateDb
 * @typedef {import("../../../core/registry/credentials.js").Presented} Presented
 * @typedef {import("../../../core/registry/credentials.js").CredentialSource} CredentialSource
 *
 * @typedef {object} Timers
 * @property {(fn: () => void, ms: number) => any} setTimeout
 * @property {(handle: any) => void} clearTimeout
 *
 * @typedef {object} FrameEvent An `events` row as a `change` frame needs it.
 * @property {number} seq
 * @property {string} type
 * @property {string | null} job
 * @property {string | null} run
 * @property {string | null} session
 * @property {string} id
 *
 * @typedef {object} Connection
 * @property {ServerResponse} res
 * @property {Presented} presented
 * @property {number} sent The highest revision the client has.
 * @property {any} timer
 *
 * @typedef {ReturnType<typeof createEventStream>} EventStream
 */

/** Quiet time before a `: ping` (S5). */
export const PING_MS = 20000;
/** The client's reconnect delay, sent first. */
export const RETRY_MS = 3000;
/** Live connections the server holds at most. */
export const MAX_CONNECTIONS = 1000;
/** Transaction ends remembered for grouping replayed frames. */
const BOUNDARIES_KEPT = 10000;

/**
 * Calls `onCommit(rev)` after each write transaction on `state` commits,
 * with the global revision that transaction left.
 * @param {StateDb} state
 * @param {(rev: number) => void} onCommit
 */
export function trackCommits(state, onCommit) {
  /**
   * @param {StateDb["writeTransaction"]} original
   * @returns {StateDb["writeTransaction"]}
   */
  const wrap = (original) => (fn) => {
    let rev = 0;
    return original(async (tx) => {
      const value = await fn(tx);
      rev = tx.storeRev();
      return value;
    }).then((value) => {
      // The write has committed; a failure to report it must not fail it.
      try {
        onCommit(rev);
      } catch {}
      return value;
    });
  };
  state.writeTransaction = wrap(state.writeTransaction);
  state.transaction = wrap(state.transaction);
}

/**
 * @param {number} rev
 * @param {FrameEvent[]} rows
 */
function changeFrame(rev, rows) {
  const events = rows.map(({ type, job, run, session, id }) => ({
    type,
    job,
    run,
    session,
    id,
  }));
  return `id: ${rev}\nevent: change\ndata: ${JSON.stringify({ rev, events })}\n\n`;
}

/**
 * @param {object} options
 * @param {StateDb} options.state
 * @param {number} options.api The registry's API version, for `hello`.
 * @param {Timers} options.timers
 * @param {CredentialSource} options.credentials Checked again at each ping,
 *   so a credential that stops working closes its stream (S6).
 */
export function createEventStream(options) {
  const { state, api, timers, credentials } = options;
  // A connection of its own, so a read never sees an open transaction.
  /** @type {import("../../../core/store/state/index.js").StateReader | null} */
  let reader = null;
  const db = () => {
    if (!reader || reader.closed) reader = state.openReader();
    return reader.db;
  };
  /**
   * @param {string} sql
   * @param {number[]} params
   * @returns {any}
   */
  const get = (sql, ...params) =>
    db()
      .prepare(sql)
      .get(...params);
  const current = () =>
    Number(get("SELECT COALESCE(MAX(seq), 0) AS rev FROM events").rev);
  /**
   * @param {number} after
   * @param {number} upTo
   * @returns {FrameEvent[]}
   */
  const eventsBetween = (after, upTo) =>
    db()
      .prepare(
        "SELECT seq, type, job, run, session, id FROM events WHERE seq > ? AND seq <= ? ORDER BY seq",
      )
      .all(after, upTo)
      .map((r) => /** @type {FrameEvent} */ ({ ...r, seq: Number(r.seq) }));

  let last = state.storeRev();
  // Where transactions ended is known only after `floor`; replay sends each
  // earlier event as a frame of its own.
  let floor = last;
  /** @type {number[]} */
  const boundaries = [];
  const boundarySet = new Set();
  /** @type {Set<Connection>} */
  const connections = new Set();

  /** @param {Connection} conn */
  function arm(conn) {
    timers.clearTimeout(conn.timer);
    conn.timer = timers.setTimeout(() => void ping(conn), PING_MS);
  }

  /**
   * @param {Connection} conn
   * @param {string} text
   */
  function write(conn, text) {
    conn.res.write(text);
    arm(conn);
  }

  /** @param {Connection} conn */
  function drop(conn) {
    timers.clearTimeout(conn.timer);
    conn.timer = null;
    connections.delete(conn);
  }

  /** @param {Connection} conn */
  async function ping(conn) {
    conn.timer = null;
    let identity = null;
    try {
      identity = await credentials.authenticate(conn.presented);
    } catch {}
    if (!connections.has(conn)) return;
    if (!identity) {
      drop(conn);
      conn.res.end();
      return;
    }
    write(conn, ": ping\n\n");
  }

  return {
    /** True when the stream takes no more connections. */
    full: () => connections.size >= MAX_CONNECTIONS,

    /**
     * Starts a stream on `res` for an authenticated request.
     * @param {IncomingMessage} req
     * @param {ServerResponse} res
     * @param {Presented} presented
     * @param {string} requestId
     */
    open(req, res, presented, requestId) {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store",
        "X-Plexus-Request-Id": requestId,
      });
      res.write(`retry: ${RETRY_MS}\n\n`);
      const now = current();
      const header = String(req.headers["last-event-id"] ?? "").trim();
      const from = /^\d+$/.test(header) ? Number(header) : null;
      if (from === null) {
        res.write(
          `event: hello\ndata: ${JSON.stringify({ rev: now, api })}\n\n`,
        );
      } else if (from !== now) {
        const held = Number(
          get(
            "SELECT COUNT(*) AS n FROM events WHERE seq > ? AND seq <= ?",
            from,
            now,
          ).n,
        );
        if (held === now - from) {
          /** @type {FrameEvent[]} */
          let group = [];
          for (const row of eventsBetween(from, now)) {
            group.push(row);
            if (
              row.seq <= floor ||
              boundarySet.has(row.seq) ||
              row.seq === now
            ) {
              res.write(changeFrame(row.seq, group));
              group = [];
            }
          }
        } else {
          res.write(`event: reset\ndata: ${JSON.stringify({ rev: now })}\n\n`);
        }
      }
      /** @type {Connection} */
      const conn = { res, presented, sent: now, timer: null };
      connections.add(conn);
      arm(conn);
      res.on("close", () => drop(conn));
    },

    /**
     * A write transaction committed, leaving the global revision `rev`.
     * @param {number} rev
     */
    committed(rev) {
      if (rev <= last) return;
      const rows = eventsBetween(last, rev);
      last = rev;
      boundaries.push(rev);
      boundarySet.add(rev);
      if (boundaries.length > BOUNDARIES_KEPT) {
        floor = /** @type {number} */ (boundaries.shift());
        boundarySet.delete(floor);
      }
      if (rows.length === 0) return;
      const text = changeFrame(rev, rows);
      for (const conn of connections) {
        if (conn.sent >= rev) continue;
        conn.sent = rev;
        write(conn, text);
      }
    },

    /** Ends every stream (shutdown). */
    close() {
      for (const conn of [...connections]) {
        drop(conn);
        conn.res.end();
      }
      reader?.close();
      reader = null;
    },
  };
}

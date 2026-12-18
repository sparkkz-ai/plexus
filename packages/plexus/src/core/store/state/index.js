import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { createUlidGenerator } from "../../ids/index.js";

/** Format version of `state.db`; equals `PRAGMA user_version` set by `schema.sql`. */
export const FORMAT_VERSION = 3;

/** Absolute path of the bundled copy of `spec/data/sql/schema.sql`. */
export const SCHEMA_SQL_PATH = fileURLToPath(
  new URL("./schema.sql", import.meta.url),
);

/** Every table in `schema.sql`, sorted by name. */
export const STATE_TABLES = Object.freeze([
  "acks",
  "actions",
  "actions_log",
  "browser_sessions",
  "cursors",
  "deliveries",
  "events",
  "intake_events",
  "intake_items",
  "messages",
  "meta",
  "plugin_state",
  "proposals",
  "ref_cache",
  "reminders",
  "role_leases",
  "schedules",
  "sessions",
  "watch_cache",
  "worktrees",
]);

/**
 * Tables with a row `rev` column, mapped to their key column. This is the
 * allow-list for the revision helpers: no other table name reaches SQL.
 *
 * @type {Readonly<Record<string, string>>}
 */
export const REV_TABLES = Object.freeze({
  sessions: "id",
  role_leases: "role",
  intake_items: "id",
  actions: "id",
  reminders: "id",
  proposals: "id",
});

const BUSY_TIMEOUT_MS = 5000;
const WAL_AUTOCHECKPOINT_PAGES = 1000;

/**
 * Error raised by the state database module. `code` is an API error code
 * (`spec/api/README.md` section 1.3).
 */
export class StateDbError extends Error {
  /**
   * @param {"conflict" | "not_found" | "invalid" | "unavailable" | "internal"} code
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "StateDbError";
    this.code = code;
    this.details = details;
  }
}

/**
 * Path of the state database inside a data folder.
 *
 * @param {string} dataDir
 * @returns {string}
 */
export function stateDbPath(dataDir) {
  return path.join(dataDir, ".plexus", "state.db");
}

/**
 * Row revision as the API presents it: an opaque string.
 *
 * @param {number | bigint} rev
 * @returns {string}
 */
export function formatRowRev(rev) {
  return String(rev);
}

/**
 * Throws `conflict` with `details.current_rev` when `expectRev` is given and
 * differs from the row's revision.
 *
 * @param {{ rev: number | bigint }} row
 * @param {string | number | null | undefined} expectRev
 */
export function checkRowRev(row, expectRev) {
  if (expectRev === undefined || expectRev === null) return;
  const current = formatRowRev(row.rev);
  if (current !== String(expectRev)) {
    throw new StateDbError(
      "conflict",
      "The record changed since it was loaded.",
      { current_rev: current },
    );
  }
}

/**
 * @param {string} table
 * @returns {string} the key column
 */
function revTableKey(table) {
  if (!Object.hasOwn(REV_TABLES, table)) {
    throw new StateDbError(
      "internal",
      `Table ${JSON.stringify(table)} has no row revision.`,
      { table },
    );
  }
  return REV_TABLES[table];
}

/**
 * Current row revision, or null when the row does not exist.
 *
 * @param {DatabaseSync} db
 * @param {string} table one of REV_TABLES
 * @param {string} key
 * @returns {number | null}
 */
export function readRowRev(db, table, key) {
  const keyColumn = revTableKey(table);
  const row = /** @type {{ rev: number } | undefined} */ (
    db.prepare(`SELECT rev FROM "${table}" WHERE "${keyColumn}" = ?`).get(key)
  );
  return row ? Number(row.rev) : null;
}

/**
 * Updates one row of a REV_TABLES table and increments its `rev`. With
 * `expectRev`, a stale revision fails with `conflict` and changes nothing.
 * Call it inside a write transaction.
 *
 * @param {DatabaseSync} db
 * @param {string} table one of REV_TABLES
 * @param {string} key value of the table's key column
 * @param {Record<string, import("node:sqlite").SQLInputValue>} updates column values to set
 * @param {{ expectRev?: string | number | null }} [options]
 * @returns {number} the new revision
 */
export function updateRowWithRev(db, table, key, updates, options = {}) {
  const keyColumn = revTableKey(table);
  const entries = Object.entries(updates ?? {});
  if (entries.length === 0) {
    throw new StateDbError("internal", "No columns to update.", { table });
  }
  const columns = new Set(
    db
      .prepare(`SELECT name FROM pragma_table_info('${table}')`)
      .all()
      .map((r) => String(r.name)),
  );
  for (const [column] of entries) {
    if (!columns.has(column) || column === "rev" || column === keyColumn) {
      throw new StateDbError(
        "internal",
        `Column ${JSON.stringify(column)} cannot be updated on ${table}.`,
        { table, column },
      );
    }
  }
  const current = readRowRev(db, table, key);
  if (current === null) {
    throw new StateDbError("not_found", `No ${table} row ${key}.`, {
      table,
      key,
    });
  }
  checkRowRev({ rev: current }, options.expectRev);
  const assignments = entries.map(([column]) => `"${column}" = ?`).join(", ");
  const result = db
    .prepare(
      `UPDATE "${table}" SET ${assignments}, rev = rev + 1 WHERE "${keyColumn}" = ? AND rev = ?`,
    )
    .run(...entries.map(([, value]) => value), key, current);
  if (Number(result.changes) !== 1) {
    const now = readRowRev(db, table, key);
    throw new StateDbError(
      "conflict",
      "The record changed during the update.",
      {
        current_rev: now === null ? null : formatRowRev(now),
      },
    );
  }
  return current + 1;
}

/**
 * Whole-store revision: `MAX(events.seq)`, 0 when there are no events.
 *
 * @param {DatabaseSync} db
 * @returns {number}
 */
export function storeRev(db) {
  const row = /** @type {{ rev: number }} */ (
    db.prepare("SELECT COALESCE(MAX(seq), 0) AS rev FROM events").get()
  );
  return Number(row.rev);
}

/**
 * @param {DatabaseSync} db
 * @param {string} name
 * @returns {unknown}
 */
function pragmaValue(db, name) {
  const row = db.prepare(`PRAGMA ${name}`).get();
  return row ? Object.values(row)[0] : undefined;
}

/**
 * @param {DatabaseSync} db
 */
function applyConnectionPragmas(db) {
  db.exec(
    `PRAGMA foreign_keys = ON; PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`,
  );
}

/**
 * Rolls back when a transaction is still open; a no-op otherwise.
 *
 * @param {DatabaseSync} db
 */
function rollbackQuietly(db) {
  try {
    db.exec("ROLLBACK");
  } catch {
    // No transaction was active: SQLite already rolled it back.
  }
}

/**
 * @typedef {Object} Clock
 * @property {() => number} nowMs
 */

/**
 * @typedef {Object} IdGenerator
 * @property {() => string} next
 */

/**
 * @typedef {Object} StateReader
 * @property {DatabaseSync} db read-only connection
 * @property {true} readOnly
 * @property {boolean} closed
 * @property {() => void} close
 */

/**
 * Context of one SQLite write transaction.
 *
 * @typedef {Object} WriteTransaction
 * @property {DatabaseSync} db the write connection, inside `BEGIN IMMEDIATE`
 * @property {number} nowMs clock time when the transaction began
 * @property {() => string} nextId next ULID from the injected generator
 * @property {(table: string, key: string, updates: Record<string, import("node:sqlite").SQLInputValue>, options?: { expectRev?: string | number | null }) => number} updateRowWithRev
 * @property {(table: string, key: string) => number | null} readRowRev
 * @property {() => number} storeRev
 */

/**
 * Context of one queued write step (a whole command's write steps).
 *
 * @typedef {Object} WriteStep
 * @property {DatabaseSync} db
 * @property {Clock} clock
 * @property {() => string} nextId
 * @property {<T>(fn: (tx: WriteTransaction) => T | Promise<T>) => Promise<T>} transaction
 */

/**
 * @typedef {Object} StateDb
 * @property {string} dbPath
 * @property {boolean} readOnly
 * @property {DatabaseSync} db the main connection; writes go through the queue
 * @property {boolean} closed
 * @property {() => { journal_mode: string, synchronous: number, foreign_keys: number, busy_timeout: number, wal_autocheckpoint: number, user_version: number }} readPragmas
 * @property {() => StateReader} openReader
 * @property {<T>(fn: (step: WriteStep) => T | Promise<T>) => Promise<T>} enqueueWrite
 * @property {<T>(fn: (tx: WriteTransaction) => T | Promise<T>) => Promise<T>} writeTransaction
 * @property {<T>(fn: (tx: WriteTransaction) => T | Promise<T>) => Promise<T>} transaction
 * @property {() => number} storeRev
 * @property {() => Promise<void>} close
 */

/**
 * @typedef {Object} OpenStateDbOptions
 * @property {string} dbPath path of `state.db`, normally `stateDbPath(dataDir)`
 * @property {Clock} [clock] injected clock; defaults to the system clock
 * @property {IdGenerator} [idGenerator] injected ULID generator
 * @property {boolean} [readOnly=false] open a read-only connection (doctor)
 * @property {boolean} [create] create the file and its folder when missing; defaults to `!readOnly`
 */

/**
 * Opens the state database (`spec/data/state.md` section 1). A new, empty
 * database gets `schema.sql`; an existing one must be at FORMAT_VERSION.
 *
 * @param {OpenStateDbOptions} options
 * @returns {StateDb}
 */
export function openStateDb(options) {
  const { dbPath, readOnly = false } = options;
  const create = readOnly ? false : (options.create ?? true);
  const clock = options.clock ?? { nowMs: () => Date.now() };
  const idGenerator = options.idGenerator ?? createUlidGenerator({ clock });

  if (!fs.existsSync(dbPath)) {
    if (!create) {
      throw new StateDbError("not_found", `No state database at ${dbPath}.`, {
        path: dbPath,
      });
    }
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = readOnly
    ? new DatabaseSync(dbPath, { readOnly: true })
    : new DatabaseSync(dbPath);
  try {
    if (readOnly) {
      applyConnectionPragmas(db);
    } else {
      db.exec(
        [
          "PRAGMA journal_mode = WAL;",
          "PRAGMA synchronous = NORMAL;",
          "PRAGMA foreign_keys = ON;",
          `PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`,
          `PRAGMA wal_autocheckpoint = ${WAL_AUTOCHECKPOINT_PAGES};`,
        ].join(" "),
      );
      initialiseSchema(db, clock);
    }
  } catch (err) {
    db.close();
    throw err;
  }

  /** @type {Set<StateReader>} */
  const readers = new Set();
  /** @type {Promise<unknown>} */
  let tail = Promise.resolve();
  let closing = false;
  let closed = false;
  /** @type {Promise<void> | null} */
  let closePromise = null;
  let inTransaction = false;

  /**
   * @template T
   * @param {(tx: WriteTransaction) => T | Promise<T>} fn
   * @returns {Promise<T>}
   */
  async function runTransaction(fn) {
    if (inTransaction) {
      throw new StateDbError("internal", "Write transactions do not nest.");
    }
    inTransaction = true;
    /** @type {WriteTransaction} */
    const tx = {
      db,
      nowMs: clock.nowMs(),
      nextId: () => idGenerator.next(),
      updateRowWithRev: (table, key, updates, opts) =>
        updateRowWithRev(db, table, key, updates, opts),
      readRowRev: (table, key) => readRowRev(db, table, key),
      storeRev: () => storeRev(db),
    };
    try {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn(tx);
        db.exec("COMMIT");
        return result;
      } catch (err) {
        rollbackQuietly(db);
        throw err;
      }
    } finally {
      inTransaction = false;
    }
  }

  /**
   * @template T
   * @param {(step: WriteStep) => T | Promise<T>} fn
   * @returns {Promise<T>}
   */
  function enqueueWrite(fn) {
    if (closing) {
      return Promise.reject(
        new StateDbError("unavailable", "The state database is closed."),
      );
    }
    if (readOnly) {
      return Promise.reject(
        new StateDbError(
          "internal",
          "The state database was opened read-only.",
        ),
      );
    }
    const run = async () => {
      let active = true;
      /** @type {WriteStep} */
      const step = {
        db,
        clock,
        nextId: () => idGenerator.next(),
        transaction: (txFn) => {
          if (!active) {
            return Promise.reject(
              new StateDbError("internal", "The write step has finished."),
            );
          }
          return runTransaction(txFn);
        },
      };
      try {
        return await fn(step);
      } finally {
        active = false;
      }
    };
    const result = tail.then(run);
    tail = result.catch(() => {});
    return result;
  }

  /** @type {StateDb} */
  const state = {
    dbPath,
    readOnly,
    db,
    get closed() {
      return closed;
    },
    readPragmas() {
      return {
        journal_mode: String(pragmaValue(db, "journal_mode")).toLowerCase(),
        synchronous: Number(pragmaValue(db, "synchronous")),
        foreign_keys: Number(pragmaValue(db, "foreign_keys")),
        busy_timeout: Number(pragmaValue(db, "busy_timeout")),
        wal_autocheckpoint: Number(pragmaValue(db, "wal_autocheckpoint")),
        user_version: Number(pragmaValue(db, "user_version")),
      };
    },
    openReader() {
      if (closing) {
        throw new StateDbError("unavailable", "The state database is closed.");
      }
      const readerDb = new DatabaseSync(dbPath, { readOnly: true });
      try {
        applyConnectionPragmas(readerDb);
      } catch (err) {
        readerDb.close();
        throw err;
      }
      let readerClosed = false;
      /** @type {StateReader} */
      const reader = {
        db: readerDb,
        readOnly: true,
        get closed() {
          return readerClosed;
        },
        close() {
          if (readerClosed) return;
          readerClosed = true;
          readers.delete(reader);
          readerDb.close();
        },
      };
      readers.add(reader);
      return reader;
    },
    enqueueWrite,
    writeTransaction: (fn) => enqueueWrite((step) => step.transaction(fn)),
    transaction: (fn) => enqueueWrite((step) => step.transaction(fn)),
    storeRev: () => storeRev(db),
    close() {
      if (closePromise) return closePromise;
      closing = true;
      closePromise = (async () => {
        await tail;
        for (const reader of [...readers]) reader.close();
        if (!readOnly) {
          try {
            db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
          } catch {
            // A busy checkpoint is harmless; SQLite checkpoints on close.
          }
        }
        db.close();
        closed = true;
      })();
      return closePromise;
    },
  };
  return state;
}

/**
 * Applies `schema.sql` to an empty database, or checks that an existing one
 * is at FORMAT_VERSION.
 *
 * @param {DatabaseSync} db
 * @param {Clock} clock
 */
function initialiseSchema(db, clock) {
  const userVersion = Number(pragmaValue(db, "user_version"));
  const tables = Number(
    /** @type {{ n: number }} */ (
      db
        .prepare(
          "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
        )
        .get()
    ).n,
  );
  if (userVersion === 0 && tables === 0) {
    const schemaSql = fs.readFileSync(SCHEMA_SQL_PATH, "utf8");
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(schemaSql);
      db.prepare(
        "INSERT OR IGNORE INTO meta (key, value) VALUES ('created_at', ?)",
      ).run(String(clock.nowMs()));
      db.exec("COMMIT");
    } catch (err) {
      rollbackQuietly(db);
      throw err;
    }
    return;
  }
  if (userVersion !== FORMAT_VERSION) {
    // Migration has already brought the config folder to this server's
    // format, so F = C here (operations.md section 1.2).
    throw new StateDbError(
      "invalid",
      `The state database is at format ${userVersion}; this server uses format ${FORMAT_VERSION}.`,
      {
        format_version: FORMAT_VERSION,
        server_format_version: FORMAT_VERSION,
        user_version: userVersion,
      },
    );
  }
}

// Role lease rows (behaviour `runs-sessions.md` "Role leases"): the one
// place that reads and moves `role_leases`. A lease has no expiry (D9); it
// moves only by takeover, or is freed when its holder ends.

/**
 * @typedef {import("node:sqlite").DatabaseSync} Db
 */

/**
 * The lease key of a coordinator role: `orchestrator` or
 * `job_orchestrator:<job>`; null for any other role.
 * @param {string} role
 * @param {string | null | undefined} job
 * @returns {string | null}
 */
export function leaseKey(role, job) {
  if (role === "orchestrator") return "orchestrator";
  if (role === "job_orchestrator" && job) return `job_orchestrator:${job}`;
  return null;
}

/**
 * The lease row, or null when the lease is free.
 * @param {Db} db
 * @param {string} key
 * @returns {{ role: string, session: string, acquired_at: number, previous: string | null } | null}
 */
export function leaseRow(db, key) {
  const row = /** @type {any} */ (
    db
      .prepare(
        "SELECT role, session, acquired_at, previous FROM role_leases WHERE role = ?",
      )
      .get(key)
  );
  return row ? { ...row } : null;
}

/**
 * The session holding a lease, or null.
 * @param {Db} db
 * @param {string} key
 * @returns {string | null}
 */
export function holderOf(db, key) {
  return leaseRow(db, key)?.session ?? null;
}

/**
 * The live session holding a lease, or null.
 * @param {Db} db
 * @param {string} key
 * @returns {string | null}
 */
export function liveHolder(db, key) {
  const row = /** @type {any} */ (
    db
      .prepare(
        `SELECT l.session FROM role_leases l JOIN sessions s ON s.id = l.session
         WHERE l.role = ? AND s.state = 'live'`,
      )
      .get(key)
  );
  return row ? row.session : null;
}

/**
 * Takes a lease for a session; returns the `lease.changed` event input, or
 * null when the session already holds it.
 * @param {Db} db
 * @param {string} key
 * @param {string} session
 * @param {number} at
 * @param {string} actor
 */
export function takeLease(db, key, session, at, actor) {
  const prev = holderOf(db, key);
  if (prev === session) return null;
  db.prepare(
    `INSERT INTO role_leases (role, session, acquired_at, previous) VALUES (?, ?, ?, ?)
     ON CONFLICT (role) DO UPDATE SET session = excluded.session, acquired_at = excluded.acquired_at,
       previous = excluded.previous, rev = rev + 1`,
  ).run(key, session, at, prev);
  return {
    type: "lease.changed",
    actor,
    data: { role: key, from_session: prev, to_session: session },
  };
}

/**
 * Whether `sender` is the starter of a worker: the session that started it
 * or, when that session was a coordinator, the holder of its role now.
 * @param {Db} db
 * @param {string} sender
 * @param {{ role: string, parent: string | null }} worker
 */
export function isStarter(db, sender, worker) {
  if (worker.role !== "worker" || !worker.parent) return false;
  const parent = /** @type {any} */ (
    db.prepare("SELECT role, job FROM sessions WHERE id = ?").get(worker.parent)
  );
  const key = parent ? leaseKey(parent.role, parent.job) : null;
  return sender === (key ? holderOf(db, key) : worker.parent);
}

/**
 * Whether a session may read a mailbox: its own `session:` box, or a role
 * box while it holds that lease.
 * @param {Db} db
 * @param {string} session
 * @param {string} box
 */
export function canReadBox(db, session, box) {
  if (box === `session:${session}`) return true;
  if (box.startsWith("role:")) return holderOf(db, box.slice(5)) === session;
  return false;
}

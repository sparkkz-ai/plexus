// The item rows shared by `inbox.add` and integration polls (behaviour
// `intake.md` "De-duplication"): insert a new key, update changed fields, or
// leave a repeat alone. Item text is external content: stored as data only.

/**
 * @typedef {import("../../store/state/index.js").WriteTransaction} WriteTransaction
 * @typedef {import("../../events/index.js").EventInput} EventInput
 *
 * @typedef {object} Incoming An item's fields as stored.
 * @property {string} title
 * @property {string} kind "" when none.
 * @property {string | null} url
 * @property {string | null} summary
 * @property {string} body "" when none.
 * @property {string} refs JSON.
 */

/** Fields compared to detect a change. */
const FIELDS = /** @type {const} */ ([
  "title",
  "kind",
  "url",
  "summary",
  "body",
  "refs",
]);

/**
 * Appends one row to an item's event list.
 * @param {WriteTransaction} tx
 * @param {string} item
 * @param {string} type
 * @param {string} actor
 * @param {Record<string, unknown>} [data]
 */
export function itemEvent(tx, item, type, actor, data = {}) {
  tx.db
    .prepare(
      "INSERT INTO intake_events (item_id, at, type, actor, data) VALUES (?, ?, ?, ?, ?)",
    )
    .run(item, tx.nowMs, type, actor, JSON.stringify(data));
}

/**
 * A status change: dismiss, restore or accept.
 * @param {WriteTransaction} tx
 * @param {any} row
 * @param {"new" | "accepted" | "dismissed"} to
 * @param {string} actor
 * @param {{ job?: string, reason?: string }} [extra]
 * @returns {EventInput}
 */
export function setStatus(tx, row, to, actor, extra = {}) {
  /** @type {Record<string, import("node:sqlite").SQLInputValue>} */
  const updates = { status: to, status_at: tx.nowMs };
  if (extra.job) updates.job = extra.job;
  tx.updateRowWithRev("intake_items", row.id, updates);
  const type =
    to === "accepted"
      ? "accepted"
      : to === "dismissed"
        ? "dismissed"
        : "restored";
  itemEvent(tx, row.id, type, actor, {
    ...(extra.job ? { job: extra.job } : {}),
    ...(extra.reason ? { reason: extra.reason } : {}),
  });
  return {
    type: "inbox.status",
    actor,
    job: extra.job ?? null,
    data: {
      item_id: row.id,
      from: row.status,
      to,
      ...(extra.job ? { job: extra.job } : {}),
    },
  };
}

/**
 * Inserts or updates one item, keyed `<source>|<key>`.
 * @param {WriteTransaction} tx
 * @param {object} a
 * @param {string} a.source The scheduler entry id.
 * @param {string | null} a.integration
 * @param {string} a.key The item key, without the source.
 * @param {Incoming} a.incoming
 * @param {string} a.actor
 * @param {string[]} [a.sets] Set names a new item starts in.
 * @param {Record<string, unknown>} [a.data] Kept on the `seen` or `changed`
 *   item event (an integration item's `event`).
 * @returns {{ id: string, change: "seen" | "changed" | null, event: EventInput | null }}
 */
export function upsertItem(tx, a) {
  const key = `${a.source}|${a.key}`;
  const { incoming, actor } = a;
  const row = /** @type {any} */ (
    tx.db.prepare("SELECT * FROM intake_items WHERE key = ?").get(key)
  );
  /** @param {string} id @param {"seen" | "changed"} change */
  const done = (id, change) => {
    itemEvent(tx, id, change, actor, a.data);
    return {
      id,
      change,
      event: {
        type: "inbox.item",
        actor,
        data: { item_id: id, change, title: incoming.title },
      },
    };
  };
  if (!row) {
    const id = tx.nextId();
    const ext = incoming.summary === null ? {} : { summary: incoming.summary };
    tx.db
      .prepare(
        `INSERT INTO intake_items (id, key, source, integration, kind, title, url, body, refs, sets, ext,
           first_seen_at, last_seen_at, changed_at, status_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        key,
        a.source,
        a.integration,
        incoming.kind,
        incoming.title,
        incoming.url,
        incoming.body,
        incoming.refs,
        JSON.stringify(a.sets ?? []),
        JSON.stringify(ext),
        tx.nowMs,
        tx.nowMs,
        tx.nowMs,
        tx.nowMs,
      );
    return done(id, "seen");
  }
  const stored = { ...row, summary: JSON.parse(row.ext).summary ?? null };
  if (FIELDS.every((f) => (stored[f] ?? null) === (incoming[f] ?? null))) {
    return { id: row.id, change: null, event: null };
  }
  const { summary: _s, ...columns } = incoming;
  const ext = { ...JSON.parse(row.ext) };
  if (incoming.summary === null) delete ext.summary;
  else ext.summary = incoming.summary;
  tx.updateRowWithRev("intake_items", row.id, {
    ...columns,
    ext: JSON.stringify(ext),
    last_seen_at: tx.nowMs,
    changed_at: tx.nowMs,
  });
  return done(row.id, "changed");
}

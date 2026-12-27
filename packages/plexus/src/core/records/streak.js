// Failure streaks of scheduler entries, read from `schedule.run` events
// (behaviour `scheduler.md`, "Failure streaks").

/** Exits that count against a streak. */
export const FAILING_EXITS = new Set(["failed", "timeout"]);

/** Consecutive failures of one entry at which a needs-you item appears. */
export const FAILURE_NOTICE_AFTER = 3;

/**
 * The latest `schedule.run` event of an entry. `failures` is the streak the
 * event ended (0 when it was not a failure); `skipped` runs record no event,
 * so they never end a streak.
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {string} id
 * @returns {{ exit: string, failures: number, firstFailedAt: number | null, error: string | null } | null}
 */
export function latestRun(db, id) {
  const row = /** @type {any} */ (
    db
      .prepare(
        "SELECT ts, data FROM events WHERE type = 'schedule.run' AND json_extract(data, '$.entry') = ? ORDER BY seq DESC LIMIT 1",
      )
      .get(id)
  );
  if (!row) return null;
  const data = JSON.parse(String(row.data));
  const failing = FAILING_EXITS.has(data.exit);
  return {
    exit: data.exit,
    failures: failing ? (data.failures ?? 1) : 0,
    firstFailedAt: failing ? (data.first_failed_at ?? row.ts) : null,
    error: failing && typeof data.error === "string" ? data.error : null,
  };
}

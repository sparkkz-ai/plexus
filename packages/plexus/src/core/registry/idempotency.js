// Idempotency classes (API README section 4.6). `keyed` commands find the
// existing entity by its natural key; no separate idempotency record exists.

/**
 * Whether a client may retry the command after a transport error: only
 * `read` commands and those with `idempotent: yes`.
 * @param {{ effect: string, idempotent: string }} entry
 */
export function mayRetry(entry) {
  return entry.effect === "read" || entry.idempotent === "yes";
}

// The approval view's checks and text (ux/inbox-outbox.md section 3): the
// hash check of section 3.3, the mode text of section 3.2 and the buttons of
// section 3.5. No DOM here, so the unit tests run it under Node.

/** Content longer than this is shown in part until "Load all". */
export const LONG_CONTENT = 200000;

/** @typedef {"ask" | "review" | "auto"} Mode */

const STRICTNESS = /** @type {Record<Mode, number>} */ ({
  auto: 0,
  review: 1,
  ask: 2,
});

/**
 * "9f2c41…a07e".
 * @param {string} hex
 */
export function shortHash(hex) {
  return `${hex.slice(0, 6)}…${hex.slice(-4)}`;
}

/**
 * Lower-case hex SHA-256 of the UTF-8 bytes of `text`, with WebCrypto.
 * @param {string} text
 */
export async function sha256Hex(text) {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * Deep equality of two JSON values.
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
export function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) {
    return false;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every(
    (k) =>
      Object.hasOwn(b, k) &&
      deepEqual(
        /** @type {Record<string, unknown>} */ (a)[k],
        /** @type {Record<string, unknown>} */ (b)[k],
      ),
  );
}

/**
 * Checks 1 and 2 of section 3.3: `canonical` hashes to `content_sha256`, and
 * parses to the integration, action, target and content the view shows.
 * `hash` is the value the page computed; Approve sends it.
 * @param {{ integration: string, action: string, target: unknown, content: unknown, canonical: string, content_sha256: string }} a
 * @returns {Promise<{ ok: boolean, hash: string }>}
 */
export async function verifyAction(a) {
  const hash = await sha256Hex(a.canonical);
  if (hash !== a.content_sha256) return { ok: false, hash };
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(a.canonical);
  } catch {
    return { ok: false, hash };
  }
  const shown = {
    integration: a.integration,
    action: a.action,
    target: a.target,
    content: a.content,
  };
  return { ok: deepEqual(parsed, shown), hash };
}

/**
 * A copy of a JSON value with object keys sorted.
 * @param {unknown} v
 * @returns {unknown}
 */
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [
          k,
          sortKeys(/** @type {Record<string, unknown>} */ (v)[k]),
        ]),
    );
  }
  return v;
}

/**
 * The Exact text: a string as it is, a JSON value indented with sorted keys.
 * @param {unknown} content
 */
export function exactText(content) {
  return typeof content === "string"
    ? content
    : (JSON.stringify(sortKeys(content), null, 2) ?? "");
}

/**
 * The stricter of two modes (ask > review > auto).
 * @param {Mode} a
 * @param {Mode} b
 * @returns {Mode}
 */
export function stricter(a, b) {
  return STRICTNESS[a] >= STRICTNESS[b] ? a : b;
}

/**
 * @param {Mode} mode
 * @param {string | null} [reviewer]
 */
export function modeText(mode, reviewer) {
  if (mode === "ask") return "you approve";
  if (mode === "review") {
    return `the reviewer ${reviewer ?? "of this outlet"} approves; you may decide first`;
  }
  return "sent without approval";
}

/**
 * The outlet's current mode for an action, or null when it is not known.
 * @param {{ mode: string, actions?: Record<string, string> } | null | undefined} outlet
 * @param {string} action
 * @returns {Mode | null}
 */
export function currentMode(outlet, action) {
  if (!outlet) return null;
  return /** @type {Mode} */ (outlet.actions?.[action] ?? outlet.mode);
}

const BUTTONS = /** @type {Record<string, string[]>} */ ({
  draft: ["submit", "edit", "discard"],
  submitted: ["approve", "reject", "edit", "discard"],
  sending: [],
  sent: ["open"],
  failed: ["retry", "discard"],
  rejected: ["edit", "discard"],
  discarded: [],
});

/**
 * The buttons of a state (section 3.5).
 * @param {string} state
 * @returns {string[]}
 */
export function buttonsFor(state) {
  return [...(BUTTONS[state] ?? [])];
}

/**
 * The target as [key, text] rows: the `target_schema` properties first, in
 * their order, then any other field.
 * @param {Record<string, unknown>} target
 * @param {{ properties?: Record<string, unknown> } | null | undefined} schema
 * @returns {[string, string][]}
 */
export function targetRows(target, schema) {
  const order = Object.keys(schema?.properties ?? {}).filter((k) =>
    Object.hasOwn(target, k),
  );
  for (const k of Object.keys(target)) if (!order.includes(k)) order.push(k);
  return order.map((k) => {
    const v = target[k];
    return [k, typeof v === "string" ? v : JSON.stringify(v)];
  });
}

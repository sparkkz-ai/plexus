// The pure helpers of the dashboard contributions (ux/contributions.md
// section 3): which `action` entries apply to a card, `$from` pointers into
// the card model, `$ask` prompts and the arguments an action sends. No DOM
// here, so unit tests run without a browser.

const ID_PREFIX = /^(job|inbox|action|reminder):/;

/**
 * @typedef {object} ActionEntry
 * @property {"action"} type
 * @property {string} kind
 * @property {string} label
 * @property {string} command
 * @property {Record<string, unknown>} [params]
 * @property {boolean} [confirm]
 * @property {boolean} [disabled]
 * @property {string} [package]
 *
 * @typedef {{ label: string, multiline: boolean }} Ask
 */

/**
 * Whether a contribution `kind` applies to a card kind: a bare `<type>` is
 * `job:<type>`, and `x` also matches `x/<more>`.
 * @param {string} cardKind
 * @param {string} kind
 */
export function kindMatches(cardKind, kind) {
  const full = kind.includes(":") ? kind : `job:${kind}`;
  return cardKind === full || cardKind.startsWith(`${full}/`);
}

/**
 * Every enabled `action` entry that applies to a card kind, in list order.
 * @param {string} cardKind
 * @param {any[] | undefined} contributions
 * @returns {ActionEntry[]}
 */
export function actionsFor(cardKind, contributions) {
  return (contributions ?? []).filter(
    (c) =>
      c?.type === "action" &&
      c.disabled !== true &&
      kindMatches(cardKind, String(c.kind)),
  );
}

/**
 * The value at a JSON Pointer in the card model; `/id` is the id without its
 * kind prefix. Undefined when nothing is there.
 * @param {any} model
 * @param {string} pointer
 * @returns {unknown}
 */
export function fromValue(model, pointer) {
  if (pointer === "/id") {
    return typeof model?.id === "string"
      ? model.id.replace(ID_PREFIX, "")
      : undefined;
  }
  /** @type {any} */
  let at = model;
  for (const raw of pointer.split("/").slice(1)) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (at === null || typeof at !== "object" || !Object.hasOwn(at, key)) {
      return undefined;
    }
    at = at[key];
  }
  return at ?? undefined;
}

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObject = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * Visits each param value in order: `$from` and `$ask` objects go to
 * `leaf`, other objects are walked, literals are kept.
 * @param {unknown} value
 * @param {(v: Record<string, any>) => unknown} leaf
 * @returns {unknown}
 */
function walk(value, leaf) {
  if (!isObject(value)) return value;
  if ("$from" in value || "$ask" in value) return leaf(value);
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, walk(v, leaf)]),
  );
}

/**
 * True when any `$from` pointer resolves to nothing for this card.
 * @param {Record<string, unknown> | undefined} params
 * @param {any} model
 */
export function missingFrom(params, model) {
  let missing = false;
  walk(params ?? {}, (v) => {
    if ("$from" in v && fromValue(model, String(v.$from)) === undefined) {
      missing = true;
    }
  });
  return missing;
}

/**
 * The `$ask` prompts in order.
 * @param {Record<string, unknown> | undefined} params
 * @returns {Ask[]}
 */
export function askList(params) {
  /** @type {Ask[]} */
  const asks = [];
  walk(params ?? {}, (v) => {
    if ("$ask" in v) {
      asks.push({ label: String(v.$ask), multiline: v.multiline === true });
    }
  });
  return asks;
}

/**
 * The command's arguments: literals as written, `$from` from the card
 * model, and `$ask` from `answers` in the order of `askList`.
 * @param {Record<string, unknown> | undefined} params
 * @param {any} model
 * @param {string[]} answers
 * @returns {Record<string, unknown>}
 */
export function buildArgs(params, model, answers) {
  let next = 0;
  return /** @type {Record<string, unknown>} */ (
    walk(params ?? {}, (v) =>
      "$from" in v ? fromValue(model, String(v.$from)) : answers[next++],
    )
  );
}

// Package card renderers (ux/contributions.md section 2): a registry of
// `cardRenderer` modules by kind, the `ui` argument they get, and a guarded
// call that falls back to the core renderer. `contributions.js` loads the
// modules of installed packages and calls `replaceRenderers` with them.

import { h } from "../dom.js";
import { matchRenderer } from "./model.js";

/**
 * @typedef {object} Ui
 * @property {(tag: string, attrs?: Record<string, unknown>, ...children: any[]) => HTMLElement} h
 * @property {(name: string) => string} token
 * @property {(ref: { id: string, url?: string | null }) => HTMLElement} link
 *
 * @typedef {(model: any, ui: Ui) => unknown} RenderFn
 *
 * @typedef {object} RendererModule
 * @property {RenderFn} [tile]
 * @property {RenderFn} [popup]
 * @property {RenderFn} [chip]
 */

/** @type {Map<string, RendererModule>} */
const modules = new Map();
/** @type {Set<() => void>} */
const listeners = new Set();

/** The `ui` argument: builds nodes, never calls commands. @type {Ui} */
export const ui = Object.freeze({
  /**
   * `h` that refuses `on*` attributes.
   * @param {string} tag
   * @param {Record<string, unknown>} [attrs]
   * @param {...any} children
   */
  h(tag, attrs = {}, ...children) {
    const safe = Object.fromEntries(
      Object.entries(attrs ?? {}).filter(([k]) => !/^on/i.test(k)),
    );
    return h(tag, safe, ...children);
  },
  /** @param {string} name */
  token: (name) => `var(--px-${name})`,
  /** @param {{ id: string, url?: string | null }} ref */
  link(ref) {
    return /^https?:\/\//i.test(String(ref.url ?? ""))
      ? h("a", { href: ref.url, target: "_blank", rel: "noopener" }, ref.id)
      : h("span", {}, ref.id);
  },
});

/**
 * Registers a renderer module for a kind; cards drawn later use it, and the
 * open board draws again.
 * @param {string} kind
 * @param {RendererModule} module
 */
export function registerRenderer(kind, module) {
  modules.set(kind, module);
  for (const listener of listeners) listener();
}

/**
 * Drops the modules of `remove`, then registers `add` in order (a later kind
 * wins), and draws the open board again once.
 * @param {string[]} remove
 * @param {[string, RendererModule][]} add
 */
export function replaceRenderers(remove, add) {
  for (const kind of remove) modules.delete(kind);
  for (const [kind, module] of add) modules.set(kind, module);
  for (const listener of listeners) listener();
}

/**
 * Calls `listener` after each registration; returns the unsubscribe function.
 * @param {() => void} listener
 */
export function onRenderers(listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The module for a card kind, or null.
 * @param {string} kind
 * @returns {RendererModule | null}
 */
export function rendererFor(kind) {
  const match = matchRenderer(kind, [...modules.keys()]);
  return match === null ? null : (modules.get(match) ?? null);
}

/** A renderer call that takes longer than this has failed. */
const LIMIT_MS = 50;

/**
 * Freezes `value` and everything in it.
 * @template T
 * @param {T} value
 * @returns {T}
 */
function deepFreeze(value) {
  if (value !== null && typeof value === "object") {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

/**
 * Calls a renderer function with a frozen copy of the model. A throw, a
 * result that is not a `Node` or a call over 50 ms is logged and returned
 * as an error.
 * @param {RenderFn} fn
 * @param {any} model
 * @returns {{ node: Node } | { error: string }}
 */
export function callRenderer(fn, model) {
  try {
    const copy = deepFreeze(structuredClone(model));
    const start = performance.now();
    const node = fn(copy, ui);
    if (performance.now() - start > LIMIT_MS) {
      throw new Error(`took longer than ${LIMIT_MS} ms`);
    }
    if (!(node instanceof Node)) throw new Error("did not return a Node");
    return { node };
  } catch (err) {
    console.error("Card renderer failed:", err);
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

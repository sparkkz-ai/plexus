// The title of a card that stands for an external object links to it: a raw
// inbox item to its `url`, a job to the `url` of its primary ref (or, with
// no primary ref, of the first ref that has one) from `ref.get` (the ref
// cache or the integration). A job with a primary ref never links to another
// ref: with no URL for the primary the title stays plain text. A click on the link
// opens the page in a new tab only: not the popup, and not a drag.

import { h } from "../dom.js";

/** Refs of one card whose URLs are looked up. */
const MAX_REFS = 4;
const BATCH = 100;

/** @type {Map<string, string | null>} */
const urls = new Map();

/**
 * @param {{ system: string, kind: string, id: string }} ref
 */
const keyOf = (ref) => `${ref.system}:${ref.kind}:${ref.id}`;

/**
 * The refs a job card's title may link to: the primary ref first.
 * @param {any} card A card model or a job.
 * @returns {any[]}
 */
export function linkRefs(card) {
  if (String(card.id ?? "").match(/^(inbox|reminder|action):/)) return [];
  const refs = /** @type {any[]} */ (card.refs ?? []).filter(
    (r) => r?.system && r.kind && r.id,
  );
  return [
    ...refs.filter((r) => r.role === "primary"),
    ...refs.filter((r) => r.role !== "primary"),
  ].slice(0, MAX_REFS);
}

/**
 * The refs a title may link to, in order of preference: just the primary
 * ref when there is one, else all refs.
 * @param {any} card
 * @returns {any[]}
 */
function candidates(card) {
  const refs = linkRefs(card);
  const primary = refs.filter((r) => r.role === "primary");
  return primary.length > 0 ? primary.slice(0, 1) : refs;
}

/**
 * The ref the card's title links to: the primary ref when the job has one,
 * else the first ref with a known URL, else the first ref.
 * @param {any} card A card model or a job.
 * @returns {any | null}
 */
export function linkRef(card) {
  const refs = candidates(card);
  return refs.find((r) => urls.get(keyOf(r))) ?? refs[0] ?? null;
}

/**
 * Only web links are followed.
 * @param {unknown} url
 * @returns {string | null}
 */
export function safeUrl(url) {
  if (typeof url !== "string") return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

/**
 * Remembers the URLs of `ref.get` items.
 * @param {any[]} items
 */
export function rememberUrls(items) {
  for (const item of items) {
    if (item?.ref) urls.set(keyOf(item.ref), safeUrl(item.url));
  }
}

/**
 * The title's content: a link when the URL is known, else the text.
 * @param {string} title
 * @param {any | null} ref
 * @returns {Node}
 */
export function titleContent(title, ref) {
  const url = ref ? urls.get(keyOf(ref)) : null;
  return url ? linkNode(title, url) : document.createTextNode(title);
}

/**
 * A link to `url` that opens a new tab and stays out of the tile's click
 * and drag.
 * @param {string} title
 * @param {string} url
 * @returns {HTMLElement}
 */
export function linkNode(title, url) {
  return h(
    "a",
    {
      class: "px-title-link",
      href: url,
      target: "_blank",
      rel: "noopener noreferrer",
      draggable: "false",
      onclick: (/** @type {Event} */ e) => e.stopPropagation(),
    },
    title,
  );
}

/**
 * A title element that gets its link when the URL is known. Tiles use it so
 * the board draws at once and the links follow.
 * @param {HTMLElement} el The title element, with its text.
 * @param {any} card
 */
export function markLinked(el, card) {
  const title = String(card.title ?? "");
  if (String(card.id ?? "").startsWith("inbox:")) {
    const url = safeUrl(card.url);
    if (url) el.replaceChildren(linkNode(title, url));
    return;
  }
  const refs = candidates(card);
  if (refs.length === 0) return;
  el.setAttribute("data-link", JSON.stringify(refs.map(keyOf)));
  const url = urls.get(keyOf(linkRef(card)));
  el.replaceChildren(url ? linkNode(title, url) : title);
}

/**
 * Fetches the missing URLs of the linked titles under `root`, then gives
 * those titles their link. A failed read leaves plain text.
 * @param {ParentNode} root
 * @param {(refs: any[]) => Promise<any[]>} get `ref.get` items for refs.
 * @returns {Promise<void>}
 */
export async function hydrateLinks(root, get) {
  const els = [...root.querySelectorAll("[data-link]")];
  /** @param {Element} el @returns {string[]} */
  const keysOf = (el) => JSON.parse(String(el.getAttribute("data-link")));
  /** @type {Map<string, any>} */
  const missing = new Map();
  for (const el of els) {
    for (const key of keysOf(el)) {
      if (urls.has(key) || missing.has(key)) continue;
      const [system, kind, ...id] = key.split(":");
      missing.set(key, { system, kind, id: id.join(":"), role: "tracked" });
    }
  }
  const refs = [...missing.values()];
  for (let i = 0; i < refs.length; i += BATCH) {
    try {
      rememberUrls(await get(refs.slice(i, i + BATCH)));
    } catch {
      return;
    }
  }
  for (const key of missing.keys()) if (!urls.has(key)) urls.set(key, null);
  for (const el of els) {
    if (!el.isConnected || el.querySelector("a")) continue;
    const url = keysOf(el)
      .map((k) => urls.get(k))
      .find(Boolean);
    if (url) el.replaceChildren(linkNode(el.textContent ?? "", url));
  }
}

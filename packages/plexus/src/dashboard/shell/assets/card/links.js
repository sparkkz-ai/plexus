// The title of a ticket or review card links to its external object: the
// Jira issue or the GitHub pull request. The URL is the ref's `url` from
// `ref.get` (the ref cache or the integration); with none, the title stays
// plain text. A click on the link opens the page only, not the popup.

import { h } from "../dom.js";

/** The ref a job type's title links to. */
const LINKED = {
  "job:ticket": { system: "jira", kind: "issue" },
  "job:review": { system: "github", kind: "pr" },
};
const BATCH = 100;

/** @type {Map<string, string | null>} */
const urls = new Map();

/**
 * @param {{ system: string, kind: string, id: string }} ref
 */
const keyOf = (ref) => `${ref.system}|${ref.kind}|${ref.id}`;

/**
 * The ref the card's title links to: the primary ref when it has the
 * system and kind the type links to, else the first ref that does.
 * @param {any} card A card model or a job.
 * @returns {any | null}
 */
export function linkRef(card) {
  const type = card.kind ?? `job:${card.type}`;
  const want = /** @type {Record<string, any>} */ (LINKED)[String(type)];
  if (!want) return null;
  const refs = /** @type {any[]} */ (card.refs ?? []).filter(
    (r) => r.system === want.system && r.kind === want.kind,
  );
  return refs.find((r) => r.role === "primary") ?? refs[0] ?? null;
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
  if (!url) return document.createTextNode(title);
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
 * A title element that gets its link when the URL arrives. Tiles use it
 * so the board draws at once and the links follow.
 * @param {HTMLElement} el The title element, with its text.
 * @param {any} card
 */
export function markLinked(el, card) {
  const ref = linkRef(card);
  if (!ref) return;
  el.setAttribute("data-link", keyOf(ref));
  el.replaceChildren(titleContent(String(card.title ?? ""), ref));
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
  /** @type {Map<string, any>} */
  const missing = new Map();
  for (const el of els) {
    const key = String(el.getAttribute("data-link"));
    if (urls.has(key) || missing.has(key)) continue;
    const [system, kind, ...id] = key.split("|");
    missing.set(key, { system, kind, id: id.join("|"), role: "tracked" });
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
    const url = urls.get(String(el.getAttribute("data-link")));
    if (!url) continue;
    const text = el.textContent ?? "";
    const [system, kind, ...id] = String(el.getAttribute("data-link")).split(
      "|",
    );
    el.replaceChildren(titleContent(text, { system, kind, id: id.join("|") }));
  }
}

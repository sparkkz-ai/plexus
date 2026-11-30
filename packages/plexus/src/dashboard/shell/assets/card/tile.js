// The tile's inner content (ux/board.md section 3.1): the core's five rows,
// or a package renderer's node. The board keeps the frame around it: the
// list item, focus, the attention and pending borders, drag and `⋯`.

import { h } from "../dom.js";
import { tileRows } from "./model.js";
import { callRenderer, rendererFor } from "./renderers.js";

/**
 * The core's rows.
 * @param {any} card
 * @param {number} nowMs
 * @returns {HTMLElement[]}
 */
function coreTile(card, nowMs) {
  const rows = tileRows(card, nowMs);
  return [
    rows.attention || rows.pending
      ? h(
          "span",
          { class: "px-tile-flags" },
          rows.attention
            ? h("span", { class: "px-tile-attention" }, `⚑ ${rows.attention}`)
            : null,
          rows.pending
            ? h("span", { class: "px-tile-pending" }, "⧗ Pending")
            : null,
        )
      : null,
    h("span", { class: "px-tile-title" }, rows.title),
    rows.text ? h("span", { class: "px-tile-text" }, rows.text) : null,
    rows.chips.length > 0
      ? h(
          "span",
          { class: "px-tile-chips" },
          rows.chips.map((c) => h("span", { class: "px-chip" }, c)),
        )
      : null,
    h(
      "span",
      { class: "px-tile-foot" },
      h("span", {}, rows.id),
      rows.age ? h("span", {}, rows.age) : null,
      rows.mark ? h("span", { "aria-label": card.outcome }, rows.mark) : null,
    ),
  ].filter((x) => x !== null);
}

/**
 * The tile's content: a package renderer's node for the card's kind, else
 * the core rows; a renderer that fails adds a `⚠` marker to the core rows.
 * @param {any} card
 * @param {number} nowMs
 * @returns {Node[]}
 */
export function tileContent(card, nowMs) {
  const tile = rendererFor(String(card.kind))?.tile;
  if (!tile) return coreTile(card, nowMs);
  const out = callRenderer(tile, card);
  if ("node" in out) return [out.node];
  return [
    ...coreTile(card, nowMs),
    h(
      "span",
      { class: "px-tile-error", title: `Renderer error: ${out.error}` },
      "⚠",
    ),
  ];
}

// The tile's inner content (ux/board.md section 3.1): the core's five rows,
// or a package renderer's node. The board keeps the frame around it: the
// list item, focus, the attention and pending borders, drag and `⋯`.

import { h } from "../dom.js";
import { markLinked } from "./links.js";
import { tileRows } from "./model.js";
import { callRenderer, rendererFor } from "./renderers.js";

/**
 * One chip of row 4: a package's `chip` for a ref whose `ref:<system>/<kind>`
 * has one, else the core chip.
 * @param {any} card
 * @param {string} text
 * @returns {Node}
 */
function chip(card, text) {
  const ref = (card.refs ?? []).find(
    (/** @type {any} */ r) => String(r.id) === text,
  );
  const draw = ref && rendererFor(`ref:${ref.system}/${ref.kind}`)?.chip;
  const core = h("span", { class: "px-chip" }, text);
  if (!draw) return core;
  const out = callRenderer(draw, { ...card, refs: [ref] });
  if ("node" in out) return out.node;
  const both = document.createDocumentFragment();
  both.append(core, errorMarker(out.error));
  return both;
}

/**
 * The `⚠` shown next to core content whose package renderer failed.
 * @param {string} error
 */
function errorMarker(error) {
  return h(
    "span",
    { class: "px-tile-error", title: `Renderer error: ${error}` },
    "⚠",
  );
}

/**
 * The status as a small outlined pill, for a job card.
 * @param {any} card
 * @returns {HTMLElement | null}
 */
function statusPill(card) {
  if (!String(card.id).startsWith("job:") || !card.status) return null;
  return h(
    "span",
    { class: "px-pill", "data-status": String(card.status) },
    String(card.status),
  );
}

/**
 * A one-line `Status` or `Next` row under the title, cut to the tile's width
 * with the whole text as its tooltip.
 * @param {string} name
 * @param {string | null} text
 * @returns {HTMLElement | null}
 */
function progressLine(name, text) {
  if (!text) return null;
  return h(
    "span",
    {
      class: "px-tile-line",
      "data-line": name.toLowerCase(),
      title: `${name}: ${text}`,
    },
    h("b", {}, `${name}: `),
    text,
  );
}

/**
 * The core's rows.
 * @param {any} card
 * @param {number} nowMs
 * @returns {HTMLElement[]}
 */
function coreTile(card, nowMs) {
  const rows = tileRows(card, nowMs);
  const title = h("span", { class: "px-tile-title" }, rows.title);
  markLinked(title, card);
  return [
    rows.attention || rows.pending
      ? h(
          "span",
          { class: "px-tile-flags" },
          rows.attention
            ? h(
                "span",
                { class: "px-tile-attention" },
                `${card.severity === "error" ? "✕" : "⚑"} ${rows.attention}`,
              )
            : null,
          rows.pending
            ? h("span", { class: "px-tile-pending" }, "⧗ Pending")
            : null,
        )
      : null,
    title,
    progressLine("Status", rows.statusLine),
    progressLine("Next", rows.nextLine),
    h(
      "span",
      { class: "px-tile-foot" },
      h("span", { class: "px-tile-id" }, rows.id),
      statusPill(card),
      rows.chips.length > 0
        ? h(
            "span",
            { class: "px-tile-chips" },
            rows.chips.map((c) => chip(card, c)),
          )
        : null,
      rows.age ? h("span", { class: "px-tile-age" }, rows.age) : null,
      rows.mark ? h("span", { "aria-label": card.outcome }, rows.mark) : null,
    ),
    rows.text
      ? h(
          "span",
          { class: card.mono ? "px-tile-text px-tile-mono" : "px-tile-text" },
          rows.text,
        )
      : null,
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
  return [...coreTile(card, nowMs), errorMarker(out.error)];
}

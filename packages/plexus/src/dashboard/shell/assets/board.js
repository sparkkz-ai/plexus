// The shell's minimal Board (ux/README.md sections 6, 11, 12): columns of
// tiles with drag and drop, a Move menu and keyboard moves, shown
// optimistically and put back when `job.move` fails. The board item
// (DB-2) replaces this view with `registerView("board", ...)` and can reuse
// `moves.js`, `keys.js`, `write.js`, `dialog.js` and `announce.js`.

import { announce } from "./announce.js";
import { openDialog } from "./dialog.js";
import { h } from "./dom.js";
import { tileAction } from "./keys.js";
import { MOVABLE, menuMoves, planMove, stepTarget } from "./moves.js";
import { inFlight } from "./write.js";

/**
 * @typedef {import("./moves.js").Column} Column
 * @typedef {import("./moves.js").Target} Target
 * @typedef {import("./api.js").Reply} Reply
 */

const EMPTY_BOARD =
  "No jobs yet. Create one with + in To do, or accept an item from the inbox.";
const NARROW = "(max-width: 639px)";
const STATUS_TEXT = /** @type {Record<string, string>} */ ({
  todo: "To do",
  active: "Active",
  waiting: "Waiting",
  parked: "Parked",
  done: "Done",
});

/** @param {string} cardId */
const slug = (cardId) => cardId.replace(/^job:/, "");
const narrow = () => window.matchMedia(NARROW).matches;
const offline = () => document.documentElement.hasAttribute("data-px-offline");

/** @type {import("./views.js").View} */
export const boardView = {
  title: "Board",
  mount(el, _route, ctx) {
    /** @type {Reply | null} */
    let last = null;
    /** @type {string | null} */
    let current = null;
    /** @type {string | null} */
    let focusId = null;
    /** @type {string | null} */
    let dragging = null;

    const switcher = h("nav", {
      class: "px-switcher",
      "aria-label": "Columns",
    });
    const body = h("div", { class: "px-board-body" });
    const section = h(
      "section",
      { class: "px-board", "data-testid": "board", "aria-label": "Board" },
      switcher,
      body,
    );
    el.append(section);

    /** @returns {Column[]} */
    const columns = () => last?.result?.columns ?? [];

    const move = inFlight(
      async (/** @type {string} */ cardId, /** @type {Target} */ target) => {
        const plan = last && planMove(columns(), cardId, target);
        if (!last || !plan) return;
        const before = last;
        last = { ...last, result: { ...last.result, columns: plan.columns } };
        screen.apply(last);
        const result = await ctx.run("job.move", plan.args, {
          thing: slug(cardId),
        });
        if (result === undefined) {
          last = before;
          screen.apply(before);
          return;
        }
        await ctx.board().catch(() => {});
        announce(
          `Moved ${slug(cardId)} to ${plan.column}, position ${plan.position} of ${plan.total}`,
        );
      },
    );

    /** @param {string} cardId @param {HTMLElement} opener */
    function openMenu(cardId, opener) {
      opener.focus();
      const items = menuMoves(columns(), cardId).map(({ label, target }) =>
        h(
          "button",
          {
            type: "button",
            role: "menuitem",
            "data-px-write": "",
            onclick: async () => {
              if (move.busy()) return;
              for (const b of menu.querySelectorAll("button")) {
                /** @type {HTMLButtonElement} */ (b).disabled = true;
              }
              await move(cardId, target);
              dialog.close();
            },
          },
          label,
        ),
      );
      const menu = h(
        "div",
        { role: "menu", "aria-label": `Move ${slug(cardId)}` },
        items.length > 0 ? items : h("p", {}, "No moves here."),
      );
      const dialog = openDialog({
        title: `Move ${slug(cardId)}`,
        content: [menu],
        className: "px-menu",
      });
    }

    /**
     * Moves focus from a tile by an arrow.
     * @param {string} cardId
     * @param {string} dir
     */
    function focusFrom(cardId, dir) {
      const cols = columns();
      const ci = cols.findIndex((c) => c.cards.some((x) => x.id === cardId));
      if (ci < 0) return;
      const ri = cols[ci].cards.findIndex((x) => x.id === cardId);
      /** @type {string | undefined} */
      let next;
      if (dir === "up") next = cols[ci].cards[ri - 1]?.id;
      if (dir === "down") next = cols[ci].cards[ri + 1]?.id;
      const side = dir === "left" ? -1 : dir === "right" ? 1 : 0;
      for (let i = ci + side; side && i >= 0 && i < cols.length; i += side) {
        const cards = cols[i].cards;
        if (cards.length === 0) continue;
        next = cards[Math.min(ri, cards.length - 1)].id;
        current = cols[i].id;
        break;
      }
      if (!next) return;
      focusId = next;
      if (side) screen.apply(/** @type {Reply} */ (last));
      focusTile(next);
    }

    /** @param {string} cardId */
    function focusTile(cardId) {
      /** @type {HTMLElement | null} */ (
        body.querySelector(`[data-card="${CSS.escape(cardId)}"] .px-tile`)
      )?.focus();
    }

    section.addEventListener("keydown", (e) => {
      const target = /** @type {HTMLElement} */ (e.target);
      if (!target.classList?.contains("px-tile")) return;
      const cardId = target.closest("[data-card]")?.getAttribute("data-card");
      if (!cardId) return;
      const action = tileAction({
        key: e.key,
        altKey: e.altKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        inText: false,
      });
      if (!action || action === "open") return;
      e.preventDefault();
      e.stopPropagation();
      focusId = cardId;
      const [kind, arg] = action.split(":");
      if (kind === "focus") focusFrom(cardId, arg);
      else if (kind === "move") {
        if (offline()) return;
        const to = stepTarget(columns(), cardId, arg);
        if (to) {
          current = to.column;
          void move(cardId, to);
        }
      } else if (action === "menu") {
        const button = target
          .closest("[data-card]")
          ?.querySelector(".px-tile-menu");
        if (button && !offline())
          openMenu(cardId, /** @type {HTMLElement} */ (button));
      } else if (action === "file") {
        void ctx.run("file.open", { path: `jobs/${slug(cardId)}/job.md` });
      }
    });

    /** @param {any} c */
    const tile = (c) => {
      const label = STATUS_TEXT[c.status] ?? c.status;
      const li = h(
        "li",
        {
          "data-card": c.id,
          draggable: narrow() || offline() ? "false" : "true",
          ondragstart: (/** @type {DragEvent} */ e) => {
            if (narrow() || offline()) {
              e.preventDefault();
              return;
            }
            dragging = c.id;
            e.dataTransfer?.setData("text/plain", c.id);
          },
          ondragend: () => {
            dragging = null;
          },
        },
        h(
          "button",
          {
            type: "button",
            class: "px-tile",
            onclick: () => {
              location.hash = `#/card/${encodeURIComponent(c.id).replace(/%3A/gi, ":")}`;
            },
          },
          h("span", { class: "px-tile-title" }, c.title),
          " ",
          h("span", { class: "px-tile-status" }, label),
          c.attention ? " " : null,
          c.attention
            ? h("span", { class: "px-tile-attention" }, c.attention)
            : null,
        ),
        h(
          "button",
          {
            type: "button",
            class: "px-tile-menu",
            "aria-label": `Move ${slug(c.id)}`,
            "data-px-write": "",
            onclick: (/** @type {Event} */ e) =>
              openMenu(c.id, /** @type {HTMLElement} */ (e.currentTarget)),
          },
          "⋯",
        ),
      );
      return li;
    };

    /** @param {Column} col */
    const column = (col) => {
      const list = h(
        "ul",
        {
          "data-column": col.id,
          "aria-label": `${col.title}, ${col.cards.length} ${col.cards.length === 1 ? "card" : "cards"}`,
        },
        col.cards.map(tile),
      );
      return h(
        "section",
        {
          class: "px-column",
          "data-current": col.id === current ? "" : null,
          ondragover: (/** @type {DragEvent} */ e) => {
            if (dragging && MOVABLE.includes(col.id)) e.preventDefault();
          },
          ondrop: (/** @type {DragEvent} */ e) => {
            e.preventDefault();
            const id = dragging;
            dragging = null;
            if (!id) return;
            const over = /** @type {HTMLElement} */ (e.target).closest(
              "[data-card]",
            );
            const others = col.cards.filter((x) => x.id !== id);
            const at = over
              ? others.findIndex((x) => x.id === over.getAttribute("data-card"))
              : -1;
            void move(id, {
              column: col.id,
              index: at >= 0 ? at : others.length,
            });
          },
        },
        h("h2", {}, col.title),
        list,
        col.cards.length === 0
          ? h("p", { class: "px-muted" }, "Nothing here")
          : null,
      );
    };

    function renderSwitcher() {
      switcher.replaceChildren(
        ...columns().map((col) =>
          h(
            "button",
            {
              type: "button",
              "aria-pressed": col.id === current ? "true" : "false",
              onclick: () => {
                current = col.id;
                if (last) screen.apply(last);
              },
            },
            col.title,
          ),
        ),
      );
    }

    const screen = ctx.screen({
      container: body,
      load: ctx.board,
      isEmpty: (r) =>
        (r.columns ?? []).every(
          (/** @type {any} */ c) => (c.cards ?? []).length === 0,
        ),
      emptyText: EMPTY_BOARD,
      render: (r) => {
        /** @type {Column[]} */
        const cols = r.columns ?? [];
        if (!cols.some((c) => c.id === current)) current = cols[0]?.id ?? null;
        queueMicrotask(() => {
          renderSwitcher();
          const active = document.activeElement;
          if (
            focusId &&
            (active === document.body ||
              active === null ||
              section.contains(active))
          ) {
            focusTile(focusId);
          }
        });
        return cols.map(column);
      },
    });
    /** @param {Reply} reply */
    const apply = (reply) => {
      last = reply;
      screen.apply(reply);
    };
    const off = ctx.onBoard(apply);
    const media = window.matchMedia(NARROW);
    const resize = () => {
      if (last) screen.apply(last);
    };
    media.addEventListener("change", resize);
    void screen.refetch();
    return {
      refetch: () => void screen.refetch(),
      unmount: () => {
        off();
        media.removeEventListener("change", resize);
      },
    };
  },
};

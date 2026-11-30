// The Board (ux/board.md section 1; ux/README.md sections 6, 11, 12): the
// Inbox column, the work columns and the status columns with their counts,
// filters kept in the hash, and the New job form. Tiles move by drag and
// drop, a Move menu and keys, shown optimistically and put back when
// `job.move` fails (`moves.js`, `keys.js`, `write.js`, `dialog.js`).

import { announce } from "./announce.js";
import {
  boardArgs,
  boardLabels,
  filterHash,
  inboxCards,
  projectOf,
  readFilters,
  shownColumns,
} from "./board/model.js";
import { openNewJob } from "./board/new-job.js";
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
/** @param {any[]} cols */
const hasCards = (cols) => cols.some((c) => (c.cards ?? []).length > 0);

/** @type {import("./views.js").View} */
export const boardView = {
  title: "Board",
  mount(el, route, ctx) {
    /** @type {Reply | null} */
    let last = null;
    let filters = readFilters(route.query);
    /** @type {any[]} */
    let inbox = [];
    /** @type {string[]} */
    let labels = [];
    /** @type {string[]} */
    let types = [];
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
    const bar = h("div", { class: "px-filters", role: "search" });
    const section = h(
      "section",
      { class: "px-board", "data-testid": "board", "aria-label": "Board" },
      bar,
      switcher,
      body,
    );
    el.append(section);

    /** @returns {Column[]} */
    const columns = () => shownColumns(last?.result?.columns ?? [], filters);
    const serverFiltered = () => Object.keys(boardArgs(filters)).length > 0;

    /**
     * A `board.show` reply with the Inbox column in front.
     * @param {Reply} reply
     * @returns {Reply}
     */
    const withInbox = (reply) => ({
      ...reply,
      result: {
        ...reply.result,
        columns: [
          { id: "inbox", title: "Inbox", kind: "inbox", cards: inbox },
          ...(reply.result?.columns ?? []),
        ],
      },
    });

    async function loadInbox() {
      const [items, reminders] = await Promise.all([
        ctx.api
          .read("inbox.list", { status: ["new"], limit: 500 })
          .then((r) => r.result.items)
          .catch(() => []),
        ctx.api
          .read("reminder.list", { limit: 500 })
          .then((r) => r.result.items)
          .catch(() => []),
      ]);
      inbox = inboxCards(items, reminders, Date.now());
    }

    async function load() {
      const [reply] = await Promise.all([
        serverFiltered()
          ? ctx.api.read("board.show", boardArgs(filters))
          : ctx.board(),
        loadInbox(),
      ]);
      last = withInbox(reply);
      return last;
    }

    /**
     * Applies a change of filters: the hash, then the board.
     * @param {Partial<import("./board/model.js").Filters>} change
     */
    function setFilters(change) {
      const server = JSON.stringify(boardArgs(filters));
      filters = { ...filters, ...change };
      ctx.replaceHash(filterHash(filters));
      drawBar();
      if (JSON.stringify(boardArgs(filters)) !== server) {
        void screen.refetch();
      } else if (last) {
        screen.apply(last);
      }
    }

    /**
     * @param {string} name
     * @param {string} any
     * @param {string[]} values
     * @param {string} value
     * @param {(v: string) => void} change
     */
    const select = (name, any, values, value, change) =>
      h(
        "select",
        {
          "aria-label": name,
          onchange: (/** @type {Event} */ e) =>
            change(/** @type {HTMLSelectElement} */ (e.target).value),
        },
        h("option", { value: "" }, any),
        [...new Set([...values, ...(value ? [value] : [])])].map((v) =>
          h("option", { value: v, selected: v === value }, v),
        ),
      );

    /**
     * @param {string} text
     * @param {boolean} on
     * @param {() => void} toggle
     */
    const toggleButton = (text, on, toggle) =>
      h(
        "button",
        {
          type: "button",
          class: "px-toggle",
          "aria-pressed": on ? "true" : "false",
          onclick: toggle,
        },
        text,
      );

    const text = /** @type {HTMLInputElement} */ (
      h("input", {
        type: "search",
        "aria-label": "Filter",
        placeholder: "Filter",
        "data-px-filter": "",
        value: filters.q,
        oninput: () => setFilters({ q: text.value }),
        onkeydown: (/** @type {KeyboardEvent} */ e) => {
          if (e.key !== "Escape" || text.value === "") return;
          e.stopPropagation();
          text.value = "";
          setFilters({ q: "" });
        },
      })
    );

    function drawBar() {
      bar.replaceChildren(
        text,
        select("Label", "Any label", labels, filters.label, (v) =>
          setFilters({ label: v }),
        ),
        select("Type", "Any type", types, filters.type, (v) =>
          setFilters({ type: v }),
        ),
        toggleButton("⚑ Needs you", filters.needs, () =>
          setFilters({ needs: !filters.needs }),
        ),
        toggleButton("⧗ Pending", filters.pending, () =>
          setFilters({ pending: !filters.pending }),
        ),
      );
    }
    drawBar();
    ctx.api
      .read("jobType.list")
      .then((r) => {
        types = r.result.types.map((/** @type {any} */ t) => t.name);
        drawBar();
      })
      .catch(() => {});

    /** @param {Reply} reply */
    function seenLabels(reply) {
      const next = boardLabels(reply.result?.columns ?? []);
      if (JSON.stringify(next) === JSON.stringify(labels)) return;
      labels = next;
      drawBar();
    }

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
      const job = String(c.id).startsWith("job:");
      const project = projectOf(c.labels ?? []);
      const type = String(c.kind).startsWith("job:")
        ? String(c.kind).slice(4)
        : null;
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
          project || (type && type !== "task")
            ? h(
                "span",
                { class: "px-tile-chips" },
                project ? h("span", { class: "px-chip" }, project) : null,
                type && type !== "task"
                  ? h("span", { class: "px-chip" }, type)
                  : null,
              )
            : null,
        ),
        !job
          ? null
          : h(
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
      const count = col.cards.length;
      const list = h(
        "ul",
        {
          "aria-label": `${col.title}, ${col.cards.length} ${col.cards.length === 1 ? "card" : "cards"}`,
        },
        col.cards.map(tile),
      );
      return h(
        "section",
        {
          class: "px-column",
          "data-column": col.id,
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
        h(
          "header",
          { class: "px-column-head" },
          h(
            "h2",
            {},
            col.title,
            " ",
            h("span", { class: "px-count" }, String(count)),
          ),
          col.id === "todo"
            ? h(
                "button",
                {
                  type: "button",
                  class: "px-new-job",
                  "aria-label": "New job",
                  title: "New job",
                  "data-px-write": "",
                  onclick: () => openNewJob(ctx),
                },
                "+",
              )
            : null,
        ),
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
      load,
      isEmpty: (r) =>
        !serverFiltered() &&
        !filters.needs &&
        !filters.pending &&
        !hasCards(r.columns ?? []),
      emptyText: EMPTY_BOARD,
      render: (r) => {
        /** @type {Column[]} */
        const cols = shownColumns(r.columns ?? [], filters);
        if (!cols.some((c) => c.id === current)) {
          current =
            (cols.find((c) => c.cards.length > 0) ?? cols[0])?.id ?? null;
        }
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
      seenLabels(reply);
      if (serverFiltered()) {
        void screen.refetch();
        return;
      }
      last = withInbox(reply);
      screen.apply(last);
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
      events(events) {
        if (
          events.some(
            (e) =>
              e.type.startsWith("inbox.") || e.type.startsWith("reminder."),
          )
        ) {
          void loadInbox().then(() => {
            if (last) {
              const cols = last.result.columns.slice(1);
              screen.apply(
                withInbox({
                  ...last,
                  result: { ...last.result, columns: cols },
                }),
              );
            }
          });
        }
      },
      unmount: () => {
        off();
        media.removeEventListener("change", resize);
      },
    };
  },
};

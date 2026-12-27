// The Board (ux/board.md section 1; ux/README.md sections 6, 11, 12): the
// Inbox column, the work columns and the status columns with their counts,
// filters kept in the hash, and the New job form. Tiles move by drag and
// drop, a Move menu and keys, shown optimistically and put back when
// `job.move` fails (`moves.js`, `keys.js`, `write.js`, `dialog.js`).

import { announce } from "./announce.js";
import { attentionControls, readQuestions } from "./attention.js";
import { askOutcome, askWaiting } from "./board/ask.js";
import { boardMenu, dropHint, dropReason, planDrop } from "./board/drops.js";
import { focusButtons, focusMenuItems, readHost } from "./board/focus.js";
import { labelEditor } from "./board/labels.js";
import { closeMenu, showMenu } from "./board/menu.js";
import {
  ATTENTION_ROW,
  attentionCards,
  attentionRoute,
  attentionSeverity,
  attentionState,
  boardArgs,
  boardLabels,
  boardProjects,
  filterHash,
  focusTargets,
  groupColumns,
  inboxCards,
  integrationHealth,
  layoutColumns,
  orchestratedJobs,
  outboxFooter,
  readFilters,
  shownColumns,
} from "./board/model.js";
import { openNewJob } from "./board/new-job.js";
import { openQuestion } from "./board/question.js";
import { openStartRun } from "./board/start-run.js";
import { noteIncoming, triageRow } from "./board/triage.js";
import { hydrateLinks } from "./card/links.js";
import { onRenderers } from "./card/renderers.js";
import { tileContent } from "./card/tile.js";
import { actionButtons } from "./contributions.js";
import { openDialog } from "./dialog.js";
import { h } from "./dom.js";
import { acceptForm } from "./inbox.js";
import { tileAction } from "./keys.js";
import { stepTarget } from "./moves.js";
import { liveModes, modeTag, runModes } from "./run-mode.js";
import { showToast } from "./toasts.js";
import { inFlight } from "./write.js";

/**
 * @typedef {import("./moves.js").Column} Column
 * @typedef {import("./moves.js").Target} Target
 * @typedef {import("./api.js").Reply} Reply
 * @typedef {import("./board/drops.js").WorkColumn} WorkColumn
 */

const EMPTY_BOARD =
  "No jobs yet. Create one with + in To do, or accept an item from the inbox.";
const NARROW = "(max-width: 639px)";
const COLLAPSED_KEY = "px.board.rows";

/**
 * The rows the user opened or closed in this browser: row id to collapsed.
 * @returns {Record<string, boolean>}
 */
function rowChoices() {
  try {
    const stored = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "null");
    if (stored && typeof stored === "object" && !Array.isArray(stored)) {
      return stored;
    }
  } catch {
    // The page works without localStorage.
  }
  return {};
}

/**
 * @param {string} id
 * @param {boolean} collapsed
 */
function storeRowChoice(id, collapsed) {
  try {
    localStorage.setItem(
      COLLAPSED_KEY,
      JSON.stringify({ ...rowChoices(), [id]: collapsed }),
    );
  } catch {
    // The page works without localStorage.
  }
}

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
    /** @type {WorkColumn[]} */
    let work = [];
    /** @type {Reply | null} */
    let held = null;
    /** @type {{ id: string, text: string, ok: boolean, error?: string }[]} */
    let health = [];
    /** @type {Set<string>} */
    let orchestrated = new Set();
    /** @type {Map<string, "interactive" | "yolo">} */
    let modeByJob = new Map();
    /** `outbox.list` rows of the actions that are open, for tile fields and the footer. */
    /** @type {any[]} */
    let actions = [];
    /** The message of a failed `outbox.list`, shown in the Outbox footer. */
    /** @type {string | null} */
    let actionsError = null;
    /** @type {Map<string, any>} */
    let questions = new Map();
    /** Projects whose in-flight data says something needs the user. */
    /** @type {Map<string, boolean>} */
    let projectNeeds = new Map();
    /** Live sessions, for Go to session. */
    /** @type {any[]} */
    let liveSessions = [];
    /** The host that opens sessions. */
    let host = { name: "the agent host", focus: "none" };
    /**
     * The sessions of a job the user can open.
     * @param {string} job
     */
    const focusFor = (job) => focusTargets(liveSessions, job);
    /** The For your attention row: open, and the item keys of the last draw. */
    let attention = {
      open: false,
      /** @type {Set<string> | null} */
      seen: /** @type {Set<string> | null} */ (null),
    };
    /** Open the row and scroll to it after the next draw (`#/board?attention=1`). */
    let focusRow = route.query.attention === "1";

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
    const columns = () => shownColumns(last?.result?.layout ?? [], filters);
    const serverFiltered = () => Object.keys(boardArgs(filters)).length > 0;

    /**
     * A `board.show` reply with the For your attention row first and the
     * Inbox column at the top of the first row, whether or not it had them.
     * @param {Reply} reply
     * @returns {Reply}
     */
    const withInbox = (reply) => ({
      ...reply,
      result: {
        ...reply.result,
        layout: layoutColumns(
          reply.result,
          inbox,
          attentionCards(reply.result?.needs_you ?? [], {
            actions,
            messages: questions,
            nowIso: new Date().toISOString(),
          }),
          actionsError
            ? { sending: 0, error: actionsError }
            : outboxFooter(actions),
          projectNeeds,
        ),
      },
    });

    /**
     * Reads the in-flight data of each open project on the board for its
     * needs-you marker (D22). True when it changed from the last read.
     * @param {Reply} reply
     */
    async function loadProjectNeeds(reply) {
      const ids = boardProjects(reply.result?.columns ?? []);
      const next = new Map(
        await Promise.all(
          ids.map(async (id) => {
            const job = await ctx.api
              .read("job.show", { id })
              .then((r) => r.result)
              .catch(() => null);
            const flight = job?.in_flight;
            return /** @type {[string, boolean]} */ ([
              id,
              Boolean(
                flight?.jobs?.some((/** @type {any} */ j) => j.needs_you) ||
                  flight?.watched?.some((/** @type {any} */ w) => w.blocked),
              ),
            ]);
          }),
        ),
      );
      const changed =
        JSON.stringify([...next]) !== JSON.stringify([...projectNeeds]);
      projectNeeds = next;
      return changed;
    }

    /**
     * The action rows the tiles and the footer use. A failure is kept and
     * shown in the Outbox footer; the tiles come from `needs_you` and stay.
     */
    async function loadActions() {
      try {
        const r = await ctx.api.read("outbox.list", {
          state: ["submitted", "sending", "failed"],
          limit: 500,
        });
        actions = r.result.items;
        actionsError = null;
      } catch (err) {
        actions = [];
        actionsError = err instanceof Error ? err.message : String(err);
      }
      // The asker and job of a question tile; the tile reads without them.
      questions = await readQuestions(ctx.api).catch(() => new Map());
    }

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

    async function loadWork() {
      work = await ctx.api
        .read("config.show", { key: "board.columns" })
        .then((r) => r.result.values["board.columns"]?.value ?? [])
        .catch(() => []);
    }

    async function loadHealth() {
      const [plugins, schedules, sessions, runs, focus] = await Promise.all([
        ctx.api
          .read("plugin.list")
          .then((r) => r.result.plugins)
          .catch(() => []),
        ctx.api
          .read("schedule.list")
          .then((r) => r.result.schedules)
          .catch(() => []),
        ctx.api
          .read("session.list", { state: ["live"], limit: 200 })
          .then((r) => r.result.items)
          .catch(() => []),
        ctx.api
          .read("run.list", { status: ["running"], limit: 200 })
          .then((r) => r.result.items)
          .catch(() => []),
        readHost(ctx.api),
      ]);
      liveSessions = sessions;
      host = focus;
      health = integrationHealth(plugins, schedules);
      orchestrated = orchestratedJobs(sessions);
      modeByJob = liveModes(sessions, runModes(runs));
    }

    async function load() {
      const [reply] = await Promise.all([
        serverFiltered()
          ? ctx.api.read("board.show", boardArgs(filters))
          : ctx.board(),
        loadInbox(),
        loadActions(),
        loadWork(),
        loadHealth(),
      ]);
      await loadProjectNeeds(reply);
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

    /** Loads the inbox and the board again after a triage button. */
    const afterTriage = async () => {
      await loadInbox();
      await ctx.board().catch(() => {});
    };

    /** @type {Map<string, ReturnType<typeof inFlight>>} */
    const moving = new Map();
    /**
     * Drops a card on a column (board.md section 1.4): asks what the column
     * needs, shows the move at once, and puts it back if `job.move` fails.
     * The in-flight rule is per card, so another card can move meanwhile.
     * @param {string} cardId
     * @param {Target} target
     */
    const move = (cardId, target) => {
      let guarded = moving.get(cardId);
      if (!guarded) {
        guarded = inFlight(moveCard);
        moving.set(cardId, guarded);
      }
      return guarded(cardId, target);
    };
    /** @param {string} cardId */
    const moveBusy = (cardId) => moving.get(cardId)?.busy() ?? false;

    const moveCard = async (
      /** @type {string} */ cardId,
      /** @type {Target} */ target,
    ) => {
      const plan = last && planDrop(columns(), work, cardId, target);
      if (!last || !plan || "refused" in plan) return;
      if ("accept" in plan) {
        const card = columns()
          .flatMap((c) => c.cards)
          .find((c) => c.id === cardId);
        const { item, status, labels, type, project } = plan.accept;
        acceptForm(
          ctx,
          { id: item, title: card?.title ?? "" },
          {
            labels,
            type,
            done: async (result) => {
              if (project) {
                await ctx.run(
                  "job.setFields",
                  { id: result.job.id, project },
                  { thing: result.job.id },
                );
              }
              if (status !== "todo") {
                await ctx.run(
                  "job.move",
                  { id: result.job.id, status },
                  { thing: result.job.id },
                );
              }
              await loadInbox();
              await ctx.board().catch(() => {});
            },
          },
        );
        return;
      }
      const id = slug(cardId);
      const args = { ...plan.args };
      if (plan.prompt === "waiting") {
        const waitingOn = await askWaiting();
        if (waitingOn === null) return;
        args.waiting_on = waitingOn;
      } else if (plan.prompt === "done") {
        const outcome = await askOutcome(id);
        if (outcome === null) return;
        args.outcome = outcome;
      }
      const before = last;
      last = { ...last, result: { ...last.result, layout: plan.columns } };
      screen.apply(last);
      /** @param {boolean} changed A command already ran: read the board. */
      const putBack = (changed) => {
        last = before;
        screen.apply(before);
        if (changed) void ctx.board().catch(() => {});
      };
      // Into a project: set it first, so a refusal leaves the card alone.
      if (plan.project && "set" in plan.project) {
        const set = await ctx.run(
          "job.setFields",
          { id, project: plan.project.set },
          { thing: id },
        );
        if (set === undefined) return putBack(false);
      }
      const result =
        Object.keys(args).length > 1
          ? await ctx.run("job.move", args, { thing: id })
          : {};
      if (result === undefined) return putBack(plan.project !== null);
      if (plan.project && "clear" in plan.project) {
        const cleared = await ctx.run(
          "job.setFields",
          { id, project: null },
          { thing: id },
        );
        if (cleared === undefined) return putBack(true);
      }
      // Not awaited, so the next move need not wait for the board.
      void ctx
        .board()
        .catch(() => {})
        .then(() => {
          const landed = columns().find((c) =>
            c.cards.some((x) => x.id === cardId),
          );
          if (landed && landed.id !== target.column) {
            showToast(`${id} is in ${landed.title}`);
          }
          announce(
            `Moved ${id} to ${plan.column}, position ${plan.position} of ${plan.total}`,
          );
        });
    };

    /**
     * The labels dialog of a job: the label editor on its current `job.show`.
     * @param {string} cardId
     */
    async function openLabels(cardId) {
      const content = h("div", {});
      const dialog = openDialog({
        title: `Labels of ${slug(cardId)}`,
        content: [content],
        className: "px-labels-dialog",
      });
      const draw = async () => {
        const job = await ctx.api
          .read("job.show", { id: slug(cardId) })
          .then((r) => r.result);
        content.replaceChildren(
          labelEditor(job, ctx, () => {
            void draw().catch(() => {});
            void ctx.board().catch(() => {});
          }),
        );
      };
      try {
        await draw();
      } catch {
        dialog.close();
        showToast(`Could not read ${slug(cardId)}`, { error: true });
      }
    }

    /**
     * Puts a reference to a card in the chat box and focuses it: the card
     * menu's "Chat about this" and a project row's chat button.
     * @param {string} cardId
     * @param {string} [title]
     */
    function chatAboutCard(cardId, title) {
      ctx.chatAbout(`About ${cardId} (${title ?? ""}): `);
    }

    /**
     * A click on a bar's blank part toggles its row; links and buttons keep
     * their own action.
     * @param {HTMLElement} toggle
     * @returns {(event: MouseEvent) => void}
     */
    const barToggle = (toggle) => (event) => {
      const target = /** @type {Element} */ (event.target);
      if (target.closest("a, button")) return;
      toggle.click();
    };

    /**
     * The card menu, under `⋯` or at the pointer (right-click).
     * @param {string} cardId
     * @param {{ x: number, y: number }} at
     */
    function openMenu(cardId, at) {
      const moves = boardMenu(columns(), work, cardId);
      const model = columns()
        .flatMap((c) => c.cards)
        .find((c) => c.id === cardId);
      /** @param {typeof moves} list */
      const entries = (list) =>
        list.map(({ label, target }) => ({
          label,
          run: () => {
            if (!moveBusy(cardId)) void move(cardId, target);
          },
        }));
      const extra = actionButtons(model, {
        role: "menuitem",
        after: () => closeMenu(),
      });
      /** @type {import("./board/menu.js").MenuItem[]} */
      const moveItems = [
        ...entries(moves.filter((m) => m.group === "column")),
        ...(moves.some((m) => m.group === "column") &&
        moves.some((m) => m.group === "order")
          ? /** @type {const} */ (["-"])
          : []),
        ...entries(moves.filter((m) => m.group === "order")),
      ];
      /** @type {import("./board/menu.js").MenuItem[][]} */
      const groups = [
        moveItems.length > 0 ? [{ label: "Move…", submenu: moveItems }] : [],
        [
          {
            label: "Start interactive run…",
            run: () => openStartRun(ctx, slug(cardId), "interactive"),
          },
          {
            label: "Start yolo session…",
            run: () => openStartRun(ctx, slug(cardId), "yolo"),
          },
        ],
        [
          {
            label: "Ask a question…",
            run: () => openQuestion(ctx, slug(cardId), model?.title),
          },
          { label: "Labels…", run: () => void openLabels(cardId) },
          {
            label: "Chat about this",
            write: false,
            run: () => chatAboutCard(cardId, model?.title),
          },
        ],
        focusMenuItems(ctx, host, focusFor(slug(cardId)), slug(cardId)),
        extra.map((node) => ({ node })),
      ];
      showMenu({
        x: at.x,
        y: at.y,
        label: `Actions for ${slug(cardId)}`,
        returnFocus: () =>
          body.querySelector(
            `[data-card="${CSS.escape(cardId)}"] .px-tile-menu`,
          ),
        items: groups
          .filter((g) => g.length > 0)
          .flatMap((g, i) => (i === 0 ? g : ["-", ...g])),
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
        const to = stepTarget(
          columns(),
          cardId,
          arg,
          (c) => !dropReason(columns(), work, cardId, c.id),
        );
        if (to) {
          current = to.column;
          void move(cardId, to);
        }
      } else if (action === "menu") {
        const button = target
          .closest("[data-card]")
          ?.querySelector(".px-tile-menu");
        if (button && !offline()) openMenuAt(cardId, button);
      } else if (action === "file") {
        void ctx.run("file.open", { path: `jobs/${slug(cardId)}/job.md` });
      }
    });

    /**
     * Opens the card menu under a `⋯` button.
     * @param {string} cardId
     * @param {Element} button
     */
    function openMenuAt(cardId, button) {
      const box = button.getBoundingClientRect();
      openMenu(cardId, { x: box.left, y: box.bottom + 2 });
    }

    /**
     * @param {any} c
     * @param {Column & { row?: string }} col The column that shows it.
     */
    const tile = (c, col) => {
      const job = String(c.id).startsWith("job:");
      const li = h(
        "li",
        {
          "data-card": c.id,
          "data-status": job ? (c.status ?? null) : null,
          "data-orchestrated": orchestrated.has(slug(String(c.id))) ? "" : null,
          "data-mode": job ? (modeByJob.get(slug(String(c.id))) ?? null) : null,
          "data-pending": c.pending ? "" : null,
          "data-attention": c.attention ? "" : null,
          "data-severity": c.severity ?? null,
          "data-testid": c.item ? `attention-${c.item.kind}` : null,
          draggable:
            narrow() || offline() || !/^(job|inbox):/.test(c.id)
              ? "false"
              : "true",
          oncontextmenu: (/** @type {MouseEvent} */ e) => {
            if (!job || offline() || e.shiftKey) return;
            e.preventDefault();
            openMenu(c.id, { x: e.clientX, y: e.clientY });
          },
          ondragstart: (/** @type {DragEvent} */ e) => {
            if (narrow() || offline()) {
              e.preventDefault();
              return;
            }
            dragging = c.id;
            e.dataTransfer?.setData("text/plain", c.id);
            markDrops(c.id);
          },
          ondragend: () => {
            dragging = null;
            markDrops(null);
            release();
          },
        },
        h(
          "button",
          {
            type: "button",
            class: "px-tile",
            onclick: () => {
              location.hash = c.item
                ? attentionRoute(c.item)
                : String(c.id).startsWith("action:")
                  ? `#/approvals/${encodeURIComponent(c.id).replace(/%3A/gi, ":")}`
                  : `#/card/${encodeURIComponent(c.id).replace(/%3A/gi, ":")}`;
            },
          },
          ...tileContent(c, Date.now()),
        ),
        job && modeByJob.has(slug(String(c.id)))
          ? h(
              "span",
              { class: "px-tile-mode", "data-testid": "mode-tag" },
              modeTag(String(modeByJob.get(slug(String(c.id))))),
            )
          : null,
        !job
          ? null
          : h(
              "button",
              {
                type: "button",
                class: "px-tile-ask",
                "aria-label": `Ask about ${slug(c.id)}`,
                title: "Ask a question about this",
                "data-px-write": "",
                onclick: () => openQuestion(ctx, slug(c.id), c.title),
              },
              "?",
            ),
        !job
          ? null
          : h(
              "button",
              {
                type: "button",
                class: "px-tile-menu",
                "aria-label": `Actions for ${slug(c.id)}`,
                "aria-haspopup": "menu",
                title: "Actions (or right-click the card)",
                "data-px-write": "",
                onclick: (/** @type {Event} */ e) =>
                  openMenuAt(c.id, /** @type {Element} */ (e.currentTarget)),
              },
              "⋯",
            ),
        triageRow(ctx, c, col, afterTriage),
        c.item
          ? h(
              "div",
              { class: "px-tile-actions" },
              attentionControls(
                c.item,
                ctx,
                () => void ctx.board().catch(() => {}),
              ),
            )
          : null,
      );
      return li;
    };

    /**
     * While a card is dragged, marks each column as taking it or not, with
     * the reason as its tooltip; null clears the marks.
     * @param {string | null} cardId
     */
    function markDrops(cardId) {
      for (const el of body.querySelectorAll("[data-column]")) {
        const id = String(el.getAttribute("data-column"));
        const reason = cardId && dropReason(columns(), work, cardId, id);
        const tip =
          reason || (cardId && dropHint(columns(), work, cardId, id)) || null;
        el.toggleAttribute("title", Boolean(tip));
        if (tip) el.setAttribute("title", tip);
        if (cardId) el.setAttribute("data-drop", reason ? "no" : "ok");
        else el.removeAttribute("data-drop");
      }
    }

    /** @param {Column} col */
    const column = (col) => {
      const count = col.cards.length;
      const list = h(
        "ul",
        {
          "aria-label": `${col.title}, ${col.cards.length} ${col.cards.length === 1 ? "card" : "cards"}`,
        },
        col.cards.map((c) => tile(c, col)),
      );
      return h(
        "section",
        {
          class: col.kind === "inbox" ? "px-column px-triage" : "px-column",
          style: `flex-grow: ${Math.min(Math.max(count, 1), 3)}`,
          "data-column": col.id,
          "data-current": col.id === current ? "" : null,
          ondragover: (/** @type {DragEvent} */ e) => {
            if (dragging && !dropReason(columns(), work, dragging, col.id))
              e.preventDefault();
          },
          ondrop: (/** @type {DragEvent} */ e) => {
            e.preventDefault();
            const id = dragging;
            dragging = null;
            markDrops(null);
            if (!id) return;
            const over = /** @type {HTMLElement} */ (e.target).closest(
              "[data-card]",
            );
            release();
            const cards = columns().find((x) => x.id === col.id)?.cards ?? [];
            const others = cards.filter((x) => x.id !== id);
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
          col.newJob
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
          ? h(
              "p",
              { class: "px-muted" },
              col.id === "outbox" ? "Nothing waiting" : "Nothing here",
            )
          : null,
        /** @type {any} */ (col).footer
          ? attentionFooter(/** @type {any} */ (col).footer)
          : null,
      );
    };

    /** @param {{ sending: number, error?: string }} f */
    const attentionFooter = (f) =>
      f.error
        ? h(
            "p",
            {
              class: "px-attention-foot px-attention-error",
              role: "alert",
              "data-testid": "outbox-footer",
            },
            `Could not read the outbox actions: ${f.error}`,
          )
        : h(
            "p",
            { class: "px-attention-foot", "data-testid": "outbox-footer" },
            `◌ ${f.sending} sending · `,
            h("a", { href: "#/outbox" }, "Outbox history"),
          );

    /** @param {{ id: string, title: string, collapsed: boolean, columns: Column[], cards: number, project?: any }} g
     * @param {number} index */
    const group = (g, index) => {
      if (g.id === ATTENTION_ROW) return attentionGroup(g);
      if (g.project) return projectGroup(g);
      const inner = h(
        "div",
        { class: "px-group-body", id: `px-group-${g.id}` },
        g.columns
          .filter((c) => c.kind !== "inbox" || c.cards.length > 0)
          .map(column),
      );
      const open = !(rowChoices()[g.id] ?? g.collapsed);
      inner.hidden = !open;
      const toggle = h(
        "button",
        {
          type: "button",
          class: "px-group-toggle",
          "aria-expanded": String(open),
          "aria-controls": inner.id,
          onclick: () => {
            const now = inner.hidden;
            inner.hidden = !now;
            toggle.setAttribute("aria-expanded", String(now));
            storeRowChoice(g.id, !now);
          },
        },
        h("span", { class: "px-chevron", "aria-hidden": "true" }),
        h("span", { class: "px-group-title" }, g.title),
        h(
          "span",
          { class: "px-group-count" },
          `${g.cards} ${g.cards === 1 ? "card" : "cards"}`,
        ),
      );
      return h(
        "section",
        { class: "px-group", "data-group": g.id, "aria-label": g.title },
        h(
          "header",
          { class: "px-group-head", onclick: barToggle(toggle) },
          toggle,
          index === 0 && health.length > 0
            ? h(
                "span",
                {
                  class: "px-health",
                  role: "status",
                  "aria-label": "Integrations",
                },
                health.map((x) =>
                  h(
                    "span",
                    {
                      "data-ok": x.ok ? "" : null,
                      "data-integration": x.id,
                      title: x.error ?? null,
                    },
                    x.error ? `${x.text}: ${x.error}` : x.text,
                  ),
                ),
              )
            : null,
        ),
        inner,
      );
    };

    /** @type {Set<string>} Projects whose Refresh is running. */
    const refreshing = new Set();

    /**
     * A project's row (board.md section 1.2): a bar with the toggle, the
     * title (opens the project card), its top line, the card count, the
     * needs-you marker and Refresh, and the Active, Waiting and To do
     * sections under it.
     * @param {{ id: string, title: string, collapsed: boolean, columns: Column[], cards: number, project?: { id: string, topLine: string, needsYou: boolean } }} g
     */
    function projectGroup(g) {
      const { id, topLine, needsYou } = /** @type {any} */ (g.project);
      const inner = h(
        "div",
        { class: "px-group-body", id: `px-group-${g.id}` },
        g.columns.map(column),
      );
      const open = !(rowChoices()[g.id] ?? false);
      inner.hidden = !open;
      const toggle = h(
        "button",
        {
          type: "button",
          class: "px-group-toggle",
          "aria-expanded": String(open),
          "aria-controls": inner.id,
          "aria-label": `${g.title}, project row`,
          onclick: () => {
            const now = inner.hidden;
            inner.hidden = !now;
            toggle.setAttribute("aria-expanded", String(now));
            storeRowChoice(g.id, !now);
          },
        },
        h("span", { class: "px-chevron", "aria-hidden": "true" }),
      );
      const refresh = /** @type {HTMLButtonElement} */ (
        h(
          "button",
          {
            type: "button",
            class: "px-project-refresh",
            "data-px-write": "",
            "data-testid": "project-refresh",
            title: "Refresh the tracker items and ask the orchestrator",
            onclick: async () => {
              if (refreshing.has(id)) return;
              refreshing.add(id);
              refresh.disabled = true;
              refresh.textContent = "Refreshing…";
              const out = await ctx.run(
                "project.refresh",
                { job: id },
                { thing: id },
              );
              refreshing.delete(id);
              refresh.disabled = false;
              refresh.textContent = "Refresh";
              if (out === undefined || !last) return;
              showToast(`Refreshed ${g.title}`);
              if (await loadProjectNeeds(last)) {
                last = withInbox(last);
                screen.apply(last);
              }
            },
          },
          "Refresh",
        )
      );
      return h(
        "section",
        {
          class: "px-group px-project-row",
          "data-group": g.id,
          "data-project": id,
          "aria-label": g.title,
        },
        h(
          "header",
          {
            class: "px-group-head px-project-bar",
            onclick: barToggle(toggle),
          },
          toggle,
          h(
            "a",
            {
              class: "px-group-title px-project-title",
              href: `#/card/job:${id}`,
            },
            g.title,
          ),
          topLine ? h("span", { class: "px-project-line" }, topLine) : null,
          h(
            "span",
            { class: "px-group-count" },
            `${g.cards} ${g.cards === 1 ? "card" : "cards"}`,
          ),
          // Open questions are in the project's popup, not on its bar.
          ...focusButtons(
            ctx,
            host,
            focusFor(id).filter((t) => !t.question),
            id,
          ),
          needsYou
            ? h(
                "span",
                { class: "px-project-needs", "data-testid": "project-needs" },
                "⚑ Needs you",
              )
            : null,
          h(
            "button",
            {
              type: "button",
              class: "px-project-ask",
              "aria-label": `Ask about ${g.title}`,
              title: "Ask a question about this project",
              "data-px-write": "",
              onclick: () => openQuestion(ctx, id, g.title),
            },
            "Ask",
          ),
          h(
            "button",
            {
              type: "button",
              class: "px-project-chat",
              "data-testid": "project-chat",
              title: `Chat about ${g.title}`,
              "aria-label": `Chat about ${g.title}`,
              onclick: () => chatAboutCard(`job:${id}`, g.title),
            },
            "Chat",
          ),
          refresh,
        ),
        inner,
      );
    }

    /**
     * The For your attention row (board.md section 1.2): a bar that is the
     * only part shown while the row is collapsed, filled when anything
     * waits, and the Outbox and Needs you sections under it.
     * @param {{ id: string, title: string, columns: Column[], cards: number }} g
     */
    function attentionGroup(g) {
      const state = attentionSeverity(g.columns.flatMap((c) => c.cards));
      const inner = h(
        "div",
        { class: "px-group-body", id: `px-group-${g.id}` },
        g.cards > 0 ? g.columns.map(column) : [],
      );
      inner.hidden = !attention.open;
      const toggle = h(
        "button",
        {
          type: "button",
          class: "px-group-toggle",
          "aria-expanded": String(attention.open),
          "aria-controls": inner.id,
          onclick: () => {
            if (g.cards === 0) return;
            attention = { ...attention, open: inner.hidden };
            inner.hidden = !attention.open;
            toggle.setAttribute("aria-expanded", String(attention.open));
          },
        },
        h("span", { class: "px-chevron", "aria-hidden": "true" }),
        h("span", { class: "px-group-title" }, "⚑ For your attention"),
        g.cards > 0
          ? h("span", { class: "px-group-count" }, String(g.cards))
          : h("span", { class: "px-group-count" }, "· Nothing needs you"),
      );
      return h(
        "section",
        {
          class: "px-group px-attention",
          "data-group": g.id,
          "aria-label": "For your attention",
        },
        h(
          "header",
          {
            class: "px-group-head px-attention-bar",
            "data-state": state,
            "data-testid": "attention-bar",
            onclick: barToggle(toggle),
          },
          toggle,
          h(
            "a",
            { class: "px-group-link", href: "#/outbox" },
            "Outbox history",
          ),
        ),
        inner,
      );
    }

    /** @returns {Column[]} The columns the phone switcher lists. */
    const switchable = () =>
      columns().filter(
        (c) =>
          c.kind !== "attention" ||
          columns().some((x) => x.kind === "attention" && x.cards.length > 0),
      );

    function renderSwitcher() {
      switcher.replaceChildren(
        ...switchable().map((col) =>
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
      // The For your attention row is drawn even on an empty board.
      render: (r) => {
        /** @type {Column[]} */
        const cols = shownColumns(r.layout ?? [], filters);
        noteIncoming(r.layout ?? []);
        const keys = cols
          .filter((c) => c.kind === "attention")
          .flatMap((c) =>
            c.cards.map((/** @type {any} */ card) => String(card.key)),
          );
        attention = attentionState(attention, keys);
        if (focusRow) {
          focusRow = false;
          attention = { ...attention, open: keys.length > 0 };
          ctx.replaceHash("#/board");
          queueMicrotask(() =>
            body
              .querySelector('[data-group="attention"]')
              ?.scrollIntoView?.({ block: "start" }),
          );
        }
        if (!cols.some((c) => c.id === current)) {
          current =
            (
              cols.find((c) => c.cards.length > 0) ??
              cols.find((c) => c.kind !== "attention") ??
              cols[0]
            )?.id ?? null;
        }
        queueMicrotask(() => {
          void hydrateLinks(body, async (refs) => {
            const reply = await ctx.api.read("ref.get", { refs });
            return reply.result?.items ?? [];
          });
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
        const groups = groupColumns(cols);
        const empty =
          !serverFiltered() &&
          !filters.needs &&
          !filters.pending &&
          !hasCards(cols.filter((c) => c.kind !== "attention"));
        if (empty) {
          return [
            ...groups
              .filter((g) => g.id === ATTENTION_ROW)
              .map((g) => group(g, 0)),
            h("p", { class: "px-empty" }, EMPTY_BOARD),
          ];
        }
        // The health strip belongs to the first row after the attention row.
        return groups.map((g, i) =>
          group(g, g.id === ATTENTION_ROW ? i : i - 1),
        );
      },
    });
    /** @param {Reply} reply */
    const apply = (reply) => {
      // Redrawing would remove the dragged tile and end the drag.
      if (dragging) {
        held = reply;
        return;
      }
      seenLabels(reply);
      if (serverFiltered()) {
        void screen.refetch();
        return;
      }
      last = withInbox(reply);
      screen.apply(last);
      void loadProjectNeeds(reply).then((changed) => {
        if (changed && last && !dragging) {
          last = withInbox(reply);
          screen.apply(last);
        }
      });
    };
    /** Applies a board that came in during a drag. */
    function release() {
      const reply = held;
      held = null;
      if (reply) apply(reply);
    }
    const off = ctx.onBoard(apply);
    const media = window.matchMedia(NARROW);
    const resize = () => {
      if (last) screen.apply(last);
    };
    media.addEventListener("change", resize);
    const offRenderers = onRenderers(resize);
    void screen.refetch();
    return {
      refetch: () => void screen.refetch(),
      events(events) {
        if (
          events.some(
            (e) =>
              e.type.startsWith("session.") ||
              e.type.startsWith("run.") ||
              e.type === "schedule.run" ||
              e.type === "plugin.state",
          )
        ) {
          void loadHealth().then(() => {
            if (last && !dragging) screen.apply(last);
          });
        }
        if (
          events.some(
            (e) => e.type === "action.state" || e.type.startsWith("message."),
          )
        ) {
          void loadActions().then(() => {
            if (last && !dragging) screen.apply(withInbox(last));
          });
        }
        if (
          events.some(
            (e) =>
              e.type.startsWith("inbox.") || e.type.startsWith("reminder."),
          )
        ) {
          void loadInbox().then(() => {
            if (last) {
              if (dragging) held = held ?? last;
              else screen.apply(withInbox(last));
            }
          });
        }
      },
      unmount: () => {
        off();
        offRenderers();
        media.removeEventListener("change", resize);
      },
    };
  },
};

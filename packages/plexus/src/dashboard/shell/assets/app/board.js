// src/board/board.tsx
import {
  useEffect as useEffect2,
  useLayoutEffect as useLayoutEffect2,
  useRef as useRef3,
  useState as useState2,
  useSyncExternalStore
} from "./react.js";
import { createRoot } from "./react.js";
import {
  openLabel as openLabel2,
  openSession as openSession2
} from "/assets/board/focus.js";
import {
  ATTENTION_ROW,
  attentionSeverity,
  ENDS_ROW,
  groupColumns
} from "/assets/board/model.js";
import { openNewJob } from "/assets/board/new-job.js";
import { openAsk as openAsk3 } from "/assets/card/ask.js";
import { onRenderers } from "/assets/card/renderers.js";
import { tileAction } from "/assets/keys.js";
import { stepTarget } from "/assets/moves.js";
import { createResize } from "/assets/resize.js";

// src/board/card.tsx
import { useMemo } from "./react.js";
import { attentionControls } from "/assets/attention.js";
import {
  openLabel,
  openSession
} from "/assets/board/focus.js";
import { showMenu as showMenu2 } from "/assets/board/menu.js";
import { attentionRoute } from "/assets/board/model.js";
import {
  INCOMING_ROW,
  triageRow
} from "/assets/board/triage.js";
import { openAsk as openAsk2 } from "/assets/card/ask.js";
import { tileRows } from "/assets/card/model.js";
import {
  cardRef,
  moreTitle
} from "/assets/card/refs.js";
import {
  callRenderer,
  rendererFor
} from "/assets/card/renderers.js";
import { modeTag } from "/assets/run-mode.js";

// src/board/card-menu.ts
import { boardMenu } from "/assets/board/drops.js";
import { focusMenuItems } from "/assets/board/focus.js";
import { labelEditor } from "/assets/board/labels.js";
import {
  closeMenu,
  showMenu
} from "/assets/board/menu.js";
import { openStartRun } from "/assets/board/start-run.js";
import { openAsk } from "/assets/card/ask.js";
import { actionButtons } from "/assets/contributions.js";
import { openDialog } from "/assets/dialog.js";
import { h } from "/assets/dom.js";
import { showToast as showToast2 } from "/assets/toasts.js";

// src/board/store.ts
import { announce } from "/assets/announce.js";
import { ApiError } from "/assets/api.js";
import { readQuestions } from "/assets/attention.js";
import { askWaiting } from "/assets/board/ask.js";
import {
  dropHint,
  dropReason,
  planDrop,
  undoMove
} from "/assets/board/drops.js";
import { readHost } from "/assets/board/focus.js";
import {
  attentionCards,
  attentionState,
  boardArgs,
  boardLabels,
  boardProjects,
  dismissedCards,
  filterHash,
  focusTargets,
  inboxCards,
  integrationHealth,
  layoutColumns,
  orchestratedJobs,
  outboxFooter,
  readFilters,
  shownColumns
} from "/assets/board/model.js";
import { noteIncoming } from "/assets/board/triage.js";
import { loadUrls } from "/assets/card/links.js";
import { acceptForm } from "/assets/inbox.js";
import {
  liveModes,
  runModes
} from "/assets/run-mode.js";
import { showToast } from "/assets/toasts.js";
var NARROW = "(max-width: 639px)";
var ROWS_KEY = "px.board.rows";
var LOADING_AFTER_MS = 150;
function rowChoices() {
  try {
    const stored = JSON.parse(localStorage.getItem(ROWS_KEY) ?? "null");
    if (stored && typeof stored === "object" && !Array.isArray(stored)) {
      return stored;
    }
  } catch {
  }
  return {};
}
var slug = (cardId) => cardId.replace(/^job:/, "");
var offline = () => document.documentElement.hasAttribute("data-px-offline");
var nothing = () => {
};
var BoardStore = class {
  ctx;
  /** `wait` draws nothing: a quick answer needs no "Loading". */
  phase = "wait";
  error = null;
  filters;
  types = [];
  labels = [];
  projects = [];
  health = [];
  orchestrated = /* @__PURE__ */ new Set();
  modes = /* @__PURE__ */ new Map();
  /** Jobs with a run that is going. */
  running = /* @__PURE__ */ new Set();
  host = { name: "the agent host", focus: "none" };
  attention = { open: false, seen: null };
  /** The column a phone shows. */
  current = null;
  /** The card that keeps the focus when it moves. */
  focus = null;
  /** Bring the For your attention row into view once it is drawn. */
  reveal;
  dragging = null;
  /** Which columns take the dragged card, and why not. */
  drops = null;
  #reply = null;
  #layout = [];
  #rows = rowChoices();
  #inbox = [];
  #dismissed = [];
  // biome-ignore lint/suspicious/noExplicitAny: `outbox.list` rows
  #actions = [];
  #actionsError = null;
  // biome-ignore lint/suspicious/noExplicitAny: `mail.read` rows
  #questions = /* @__PURE__ */ new Map();
  #needs = /* @__PURE__ */ new Map();
  #sessions = [];
  #work = [];
  #moving = /* @__PURE__ */ new Set();
  /** A change came in during a drag: drawing it could end the drag. */
  #held = false;
  #seq = 0;
  #version = 0;
  #listeners = /* @__PURE__ */ new Set();
  constructor(ctx, query) {
    this.ctx = ctx;
    this.filters = readFilters(query);
    this.reveal = query.attention === "1";
    ctx.api.read("jobType.list").then((r) => {
      this.types = r.result.types.map((t) => t.name);
      this.changed();
    }).catch(nothing);
  }
  subscribe = (listener) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  version = () => this.#version;
  changed() {
    this.#version++;
    for (const listener of this.#listeners) listener();
  }
  get columns() {
    return shownColumns(this.#layout, this.filters);
  }
  get filtered() {
    const { needs, pending } = this.filters;
    return this.#serverFiltered || needs || pending;
  }
  get #serverFiltered() {
    return Object.keys(boardArgs(this.filters)).length > 0;
  }
  // ---- Loading
  /** Loads everything the board shows. */
  async load() {
    const mine = ++this.#seq;
    const timer = setTimeout(() => {
      if (mine !== this.#seq || this.#reply) return;
      this.phase = "loading";
      this.changed();
    }, LOADING_AFTER_MS);
    try {
      const [reply] = await Promise.all([
        this.#serverFiltered ? this.ctx.api.read("board.show", boardArgs(this.filters)) : this.ctx.board(),
        this.#loadInbox(),
        this.#loadActions(),
        this.#loadWork(),
        this.#loadHealth()
      ]);
      await this.#loadNeeds(reply);
      if (mine === this.#seq) this.#show(reply);
    } catch (err) {
      if (mine === this.#seq) this.#fail(err);
    } finally {
      clearTimeout(timer);
    }
  }
  /** Try again, after an error. */
  retry() {
    this.phase = "wait";
    this.changed();
    void this.load();
  }
  /** A new `board.show` result from anywhere on the page. */
  onBoard = (reply) => {
    this.labels = boardLabels(reply.result?.columns ?? []);
    this.projects = boardProjects(reply.result?.columns ?? []);
    if (this.#serverFiltered) {
      void this.load();
      return;
    }
    this.#show(reply);
    void this.#loadNeeds(reply).then((changed) => changed && this.#relayout());
  };
  /** What happened on the server since the last look. */
  onEvents(events) {
    const some = (test) => events.some((e) => test(e.type));
    const again = () => this.#relayout();
    if (some((t) => /^(session\.|run\.|schedule\.run$|plugin\.state$)/.test(t))) {
      void this.#loadHealth().then(again);
    }
    if (some((t) => t === "action.state" || t.startsWith("message."))) {
      void this.#loadActions().then(again);
    }
    if (some((t) => /^(inbox|reminder)\./.test(t))) {
      void this.#loadInbox().then(again);
    }
  }
  #show(reply) {
    if (this.#reply && reply.rev < this.#reply.rev) return;
    this.#reply = reply;
    this.phase = "ready";
    this.error = null;
    this.#relayout();
  }
  #fail(err) {
    if (err instanceof this.ctx.api.NetworkError) return;
    if (err instanceof ApiError && err.status === 401) return;
    this.phase = "error";
    this.error = err instanceof ApiError ? { message: err.message, code: err.code } : { message: String(err) };
    this.changed();
  }
  /** Lays the cards out again from what was last read. */
  #relayout() {
    if (!this.#reply) return;
    if (this.dragging) {
      this.#held = true;
      return;
    }
    const { result } = this.#reply;
    this.#layout = layoutColumns(
      result,
      this.#inbox,
      attentionCards(result?.needs_you ?? [], {
        actions: this.#actions,
        messages: this.#questions,
        nowIso: (/* @__PURE__ */ new Date()).toISOString()
      }),
      this.#actionsError ? { sending: 0, error: this.#actionsError } : outboxFooter(this.#actions),
      this.#needs,
      this.#dismissed
    );
    noteIncoming(this.#layout);
    const waiting = this.#layout.filter((c) => c.kind === "attention").flatMap((c) => c.cards.map((card) => String(card.key)));
    this.attention = attentionState(this.attention, waiting);
    if (this.reveal) this.attention.open = waiting.length > 0;
    const cols = this.columns.filter((c) => !c.id.startsWith("end:"));
    if (!cols.some((c) => c.id === this.current)) {
      this.current = (cols.find((c) => c.cards.length > 0) ?? cols.find((c) => c.kind !== "attention") ?? cols[0])?.id ?? null;
    }
    this.changed();
    void this.#loadLinks();
  }
  async #loadLinks() {
    const cards2 = this.#layout.flatMap((c) => c.cards);
    const found = await loadUrls(cards2, async (refs) => {
      const reply = await this.ctx.api.read("ref.get", { refs });
      return reply.result?.items ?? [];
    });
    if (found) this.changed();
  }
  /** One read whose failure counts as an empty list. */
  // biome-ignore lint/suspicious/noExplicitAny: each command has its own rows
  async #list(name, args, field = "items") {
    return this.ctx.api.read(name, args).then((r) => r.result[field]).catch(() => []);
  }
  async #loadInbox() {
    const [items, dismissed, reminders] = await Promise.all([
      this.#list("inbox.list", { status: ["new"], limit: 500 }),
      this.#list("inbox.list", { status: ["dismissed"], limit: 500 }),
      this.#list("reminder.list", { limit: 500 })
    ]);
    this.#inbox = inboxCards(items, reminders, Date.now());
    this.#dismissed = dismissedCards(dismissed, Date.now());
  }
  /** A failure shows in the Outbox section; its cards do not need this. */
  async #loadActions() {
    try {
      const r = await this.ctx.api.read("outbox.list", {
        state: ["submitted", "sending", "failed"],
        limit: 500
      });
      this.#actions = r.result.items;
      this.#actionsError = null;
    } catch (err) {
      this.#actions = [];
      this.#actionsError = err instanceof Error ? err.message : String(err);
    }
    this.#questions = await readQuestions(this.ctx.api).catch(() => /* @__PURE__ */ new Map());
  }
  async #loadWork() {
    this.#work = await this.ctx.api.read("config.show", { key: "board.columns" }).then((r) => r.result.values["board.columns"]?.value ?? []).catch(() => []);
  }
  async #loadHealth() {
    const [plugins, schedules, sessions, runs, host] = await Promise.all([
      this.#list("plugin.list", {}, "plugins"),
      this.#list("schedule.list", {}, "schedules"),
      this.#list("session.list", { state: ["live"], limit: 200 }),
      this.#list("run.list", { status: ["running"], limit: 200 }),
      readHost(this.ctx.api)
    ]);
    this.#sessions = sessions;
    this.host = host;
    this.health = integrationHealth(plugins, schedules);
    this.orchestrated = orchestratedJobs(sessions);
    this.modes = liveModes(sessions, runModes(runs));
    this.running = new Set(runs.map((r) => r.job));
  }
  /** Which open projects need the user. True when that changed. */
  async #loadNeeds(reply) {
    const next = new Map(
      await Promise.all(
        boardProjects(reply.result?.columns ?? []).map(
          async (id) => {
            const flight = await this.ctx.api.read("job.show", { id }).then((r) => r.result.in_flight).catch(() => null);
            const blocked = flight?.jobs?.some((j) => j.needs_you) || flight?.watched?.some((w) => w.blocked);
            return [id, Boolean(blocked)];
          }
        )
      )
    );
    const changed = JSON.stringify([...next]) !== JSON.stringify([...this.#needs]);
    this.#needs = next;
    return changed;
  }
  // ---- What is open
  isOpen(row) {
    return !(this.#rows[row.id] ?? row.collapsed);
  }
  toggle(row) {
    this.#rows = { ...rowChoices(), [row.id]: this.isOpen(row) };
    try {
      localStorage.setItem(ROWS_KEY, JSON.stringify(this.#rows));
    } catch {
    }
    this.changed();
  }
  toggleAttention() {
    this.attention = { ...this.attention, open: !this.attention.open };
    this.changed();
  }
  setFilters(change) {
    const server = JSON.stringify(boardArgs(this.filters));
    this.filters = { ...this.filters, ...change };
    this.ctx.replaceHash(filterHash(this.filters));
    if (JSON.stringify(boardArgs(this.filters)) !== server) void this.load();
    this.changed();
  }
  /** The sessions of a job the user can open. */
  sessionsOf(job) {
    return focusTargets(this.#sessions, job);
  }
  // ---- Moving
  refusal(cardId, column) {
    return dropReason(this.columns, this.#work, cardId, column);
  }
  /** The columns and the rules a card menu is made from. */
  get places() {
    return { columns: this.columns, work: this.#work };
  }
  startDrag(cardId) {
    this.dragging = cardId;
    setTimeout(() => {
      if (this.dragging !== cardId) return;
      const { columns } = this;
      this.drops = new Map(
        columns.map((c) => {
          const no = this.refusal(cardId, c.id);
          const tip = no ?? dropHint(columns, this.#work, cardId, c.id);
          return [c.id, { ok: !no, tip }];
        })
      );
      this.changed();
    });
  }
  endDrag() {
    this.dragging = null;
    this.drops = null;
    if (this.#held) {
      this.#held = false;
      this.#relayout();
    } else {
      this.changed();
    }
  }
  /** Drops the dragged card on a column, before the card it is over. */
  drop(column, over) {
    const id = this.dragging;
    this.endDrag();
    if (!id) return;
    const others = column.cards.filter((c) => c.id !== id);
    const at = over ? others.findIndex((c) => c.id === over) : -1;
    void this.move(id, {
      column: column.id,
      index: at >= 0 ? at : others.length
    });
  }
  /** Reads the inbox and the board again. */
  refresh = async () => {
    await this.#loadInbox();
    await this.ctx.board().catch(nothing);
  };
  /** Moves a card; the same card does not move twice at once. */
  async move(cardId, target) {
    if (this.#moving.has(cardId)) return;
    this.#moving.add(cardId);
    try {
      await this.#move(cardId, target);
    } finally {
      this.#moving.delete(cardId);
    }
  }
  async #move(cardId, target) {
    const { columns, ctx } = this;
    const plan = planDrop(columns, this.#work, cardId, target);
    const card = columns.flatMap((c) => c.cards).find((c) => c.id === cardId);
    if (!plan || !card || "refused" in plan) return;
    if ("dismiss" in plan) return this.#dismiss(plan.dismiss, card.title);
    if ("accept" in plan) return this.#accept(plan.accept, card.title);
    const id = slug(cardId);
    const args = { ...plan.args };
    if (plan.prompt === "waiting") {
      const on = await askWaiting();
      if (on === null) return;
      args.waiting_on = on;
    }
    this.#layout = plan.columns;
    this.changed();
    if (!await this.#send(args, plan.project)) {
      this.#relayout();
      return;
    }
    void ctx.board().catch(nothing).then(() => this.#moved(columns, plan, card, target.column));
    announce(
      `Moved ${id} to ${plan.column}, position ${plan.position} of ${plan.total}`
    );
  }
  /** Says where a card went, with a way back. A new order needs no word. */
  #moved(before, plan, card, wanted) {
    const landed = this.columns.find(
      (c) => c.cards.some((x) => x.id === card.id)
    );
    const was = before.find((c) => c.cards.some((x) => x.id === card.id));
    if (!landed || landed.id === was?.id) return;
    const place = landed.id.startsWith("end:") ? landed.title : `${landed.rowTitle}, ${landed.title}`;
    const undo = undoMove(before, plan, card);
    showToast(
      landed.id === wanted ? `Moved to ${place}` : `${slug(card.id)} is in ${place}`,
      {
        action: {
          label: "Undo",
          run: async () => {
            const { project } = undo;
            const { before: next, after: prev, ...args } = undo.args;
            await readBoard(this.ctx);
            const near = this.columns.flatMap((c) => c.cards).find((c) => c.id === `job:${next ?? prev}`);
            const beside = near?.status === card.status;
            await this.#send(
              beside ? undo.args : args,
              project === void 0 ? null : project === null ? { clear: true } : { set: project }
            );
            await readBoard(this.ctx);
          }
        }
      }
    );
  }
  /** Runs a move's commands. False when one failed; it says so itself. */
  async #send(args, project) {
    const { id } = args;
    const setProject = (value) => this.ctx.run("job.setFields", { id, project: value }, { thing: id });
    const failed = (partly) => {
      if (partly) void this.ctx.board().catch(nothing);
      return false;
    };
    if (project && "set" in project) {
      if (await setProject(project.set) === void 0) return failed(false);
    }
    if (Object.keys(args).length > 1) {
      const out = await this.ctx.run("job.move", args, { thing: id });
      if (out === void 0) return failed(project !== null);
    }
    if (project && "clear" in project) {
      if (await setProject(null) === void 0) return failed(true);
    }
    return true;
  }
  /** Puts a finished or parked job back in To do, or an item in To triage. */
  async bringBack(card) {
    if (card.id.startsWith("inbox:")) {
      const id2 = card.id.slice("inbox:".length);
      if (await this.ctx.run("inbox.restore", { id: id2 }) === void 0) return;
      await this.refresh();
      showToast(
        this.#inbox.some((c) => c.id === card.id) ? `${card.title} is in To triage` : `${card.title} is no longer dismissed, but your searches do not find it now, so it is not on the board`
      );
      return;
    }
    const id = slug(card.id);
    const out = await this.ctx.run(
      "job.move",
      { id, status: "todo" },
      { thing: id }
    );
    if (out === void 0) return;
    await readBoard(this.ctx);
    showToast(`${card.title} is in To do`);
  }
  async #dismiss(id, title) {
    if (await this.ctx.run("inbox.dismiss", { id }) === void 0) return;
    await this.refresh();
    showToast(`Dismissed: ${title}`, {
      action: {
        label: "Undo",
        run: async () => {
          await this.ctx.run("inbox.restore", { id });
          await this.refresh();
        }
      }
    });
  }
  /** The form that makes a job of an inbox item, then puts it in its place. */
  #accept(to, title) {
    acceptForm(
      this.ctx,
      { id: to.item, title },
      {
        labels: to.labels,
        type: to.type,
        done: async (result) => {
          const { id } = result.job;
          if (to.project) {
            await this.ctx.run(
              "job.setFields",
              { id, project: to.project },
              { thing: id }
            );
          }
          if (to.status !== "todo") {
            await this.ctx.run(
              "job.move",
              { id, status: to.status },
              { thing: id }
            );
          }
          await this.refresh();
        }
      }
    );
  }
  /** Asks a project's orchestrator and trackers for news. */
  async refreshProject(id, title) {
    const out = await this.ctx.run(
      "project.refresh",
      { job: id },
      { thing: id }
    );
    if (out === void 0 || !this.#reply) return;
    showToast(`Refreshed ${title}`);
    if (await this.#loadNeeds(this.#reply)) this.#relayout();
  }
};
var readBoard = (ctx) => ctx.board().catch(nothing);

// src/board/card-menu.ts
async function openLabels(store, id) {
  const { ctx } = store;
  const content = h("div", {});
  const dialog = openDialog({
    title: `Labels of ${id}`,
    content: [content],
    className: "px-labels-dialog"
  });
  const draw = async () => {
    const job = (await ctx.api.read("job.show", { id })).result;
    content.replaceChildren(
      labelEditor(job, ctx, () => {
        void draw().catch(() => {
        });
        void ctx.board().catch(() => {
        });
      })
    );
  };
  try {
    await draw();
  } catch {
    dialog.close();
    showToast2(`Could not read ${id}`, { error: true });
  }
}
function openCardMenu(store, card, at) {
  const { ctx } = store;
  const id = slug(card.id);
  const { columns, work } = store.places;
  const { rows, order } = boardMenu(columns, work, card.id);
  const place = (item) => {
    const { label, target } = item;
    if (!target) return { label, note: "here" };
    return { label, run: () => void store.move(card.id, target) };
  };
  const groups = [
    rows.map((row) => ({ label: row.title, submenu: row.items.map(place) })),
    order.length > 0 ? [{ label: "Order in this list", submenu: order.map(place) }] : [],
    [
      {
        label: "Ask a question\u2026",
        run: () => openAsk(id)
      },
      ...focusMenuItems(ctx, store.host, store.sessionsOf(id), id),
      {
        label: "Start interactive run\u2026",
        run: () => openStartRun(ctx, id, "interactive")
      },
      {
        label: "Start yolo session\u2026",
        run: () => openStartRun(ctx, id, "yolo")
      }
    ],
    [
      { label: "Labels\u2026", run: () => void openLabels(store, id) },
      {
        label: "Chat about this",
        write: false,
        run: () => ctx.chatAbout(`About ${card.id} (${card.title}): `)
      }
    ],
    actionButtons(card, { role: "menuitem", after: () => closeMenu() }).map(
      (node) => ({ node })
    )
  ];
  showMenu({
    ...at,
    label: `Actions for ${id}`,
    returnFocus: () => document.querySelector(
      `[data-card="${CSS.escape(card.id)}"] .px-tile-menu`
    ),
    items: groups.filter((g) => g.length > 0).flatMap((g, i) => i === 0 ? g : ["-", ...g])
  });
}

// src/board/parts.tsx
import { useLayoutEffect, useRef } from "./react.js";
import { PATHS } from "/assets/icons.js";
import { jsx } from "./react.js";
var Icon = ({ name, size = 22 }) => /* @__PURE__ */ jsx(
  "svg",
  {
    className: "px-icon",
    viewBox: "0 0 24 24",
    width: size,
    height: size,
    strokeWidth: name === "more" ? 4.5 : void 0,
    "aria-hidden": "true",
    children: /* @__PURE__ */ jsx("path", { d: PATHS[name] })
  }
);
var IconButton = (props) => /* @__PURE__ */ jsx(
  "button",
  {
    type: "button",
    className: `px-icon-button ${props.className ?? ""}`,
    "aria-label": props.label,
    "aria-haspopup": props.menu ? "menu" : void 0,
    "aria-busy": props.busy || void 0,
    disabled: props.busy,
    title: props.title ?? props.label,
    "data-px-write": props.write ? "" : void 0,
    "data-testid": props.testId,
    onClick: props.onClick,
    children: /* @__PURE__ */ jsx(Icon, { name: props.icon })
  }
);
function Slot(props) {
  const box = useRef(null);
  const { make, of, className } = props;
  useLayoutEffect(() => {
    const made = make();
    box.current?.replaceChildren(...Array.isArray(made) ? made : [made]);
  }, [of]);
  return /* @__PURE__ */ jsx("div", { ref: box, className: className ?? "px-slot" });
}

// src/board/card.tsx
import { Fragment, jsx as jsx2, jsxs } from "./react.js";
var encode = (id) => encodeURIComponent(id).replace(/%3A/gi, ":");
var still = () => window.matchMedia(NARROW).matches || offline();
function routeOf(card) {
  if (card.item) return attentionRoute(card.item);
  const page = card.id.startsWith("action:") ? "approvals" : "card";
  return `#/${page}/${encode(card.id)}`;
}
function stateOf(card, column, store) {
  if (card.attention) {
    const tone = card.severity === "error" ? "error" : "wait";
    return { text: card.attention, tone };
  }
  if (card.pending) return { text: "Waiting for an answer", tone: "quiet" };
  if (card.status === "waiting") {
    return { text: `Waiting on ${card.waiting_on ?? "someone"}`, tone: "wait" };
  }
  if (store.running.has(slug(card.id))) return { text: "Working", tone: "run" };
  if (card.status === "active") return { text: "Active", tone: "run" };
  if (card.id.startsWith("reminder:")) return { text: "Due", tone: "wait" };
  const isNew = column.kind === "inbox" || column.row === INCOMING_ROW;
  return { text: isNew ? "New" : "Not started", tone: "quiet" };
}
var Failed = ({ error }) => /* @__PURE__ */ jsx2("span", { className: "px-tile-error", title: `Renderer error: ${error}`, children: "\u26A0" });
function RefPill({ card }) {
  const { icon, text, title, url, ref, more } = cardRef(card);
  const draw = ref && rendererFor(`ref:${ref.system}/${ref.kind}`)?.chip;
  const content = contentOf(card);
  const out = useMemo(
    () => draw ? callRenderer(draw, { ...card, refs: [ref] }) : null,
    [draw, content]
  );
  const inside = /* @__PURE__ */ jsxs(Fragment, { children: [
    /* @__PURE__ */ jsx2(Icon, { name: icon, size: 16 }),
    /* @__PURE__ */ jsx2("span", { children: text })
  ] });
  return /* @__PURE__ */ jsxs(Fragment, { children: [
    out && "node" in out ? /* @__PURE__ */ jsx2(Slot, { make: () => out.node, of: out }) : url ? /* @__PURE__ */ jsx2(
      "a",
      {
        className: "px-ref",
        href: url,
        title,
        target: "_blank",
        rel: "noopener noreferrer",
        draggable: false,
        children: inside
      }
    ) : /* @__PURE__ */ jsx2(
      "span",
      {
        className: "px-ref",
        title,
        "data-plain": ref ? void 0 : "",
        children: inside
      }
    ),
    out && "error" in out && /* @__PURE__ */ jsx2(Failed, { error: out.error }),
    more.length > 0 && /* @__PURE__ */ jsxs("span", { title: moreTitle(more), children: [
      "+",
      more.length
    ] })
  ] });
}
function CoreTile(props) {
  const { card, column, store, extra } = props;
  const rows = tileRows(card, Date.now());
  const state = stateOf(card, column, store);
  const id = slug(card.id);
  const mode = card.id.startsWith("job:") ? store.modes.get(id) : void 0;
  const line = (name, text, label = "") => text && /* @__PURE__ */ jsxs("span", { className: "px-tile-line", "data-line": name, title: text, children: [
    label,
    text
  ] });
  return /* @__PURE__ */ jsxs(Fragment, { children: [
    /* @__PURE__ */ jsxs("span", { className: "px-tile-top", children: [
      state.text === "Working" && /* @__PURE__ */ jsxs("span", { className: "px-working", "aria-hidden": "true", children: [
        /* @__PURE__ */ jsx2("i", {}),
        /* @__PURE__ */ jsx2("i", {}),
        /* @__PURE__ */ jsx2("i", {})
      ] }),
      /* @__PURE__ */ jsx2(
        "span",
        {
          className: card.attention ? "px-tile-attention" : "px-tile-state",
          "data-tone": state.tone,
          children: state.text
        }
      ),
      store.orchestrated.has(id) && /* @__PURE__ */ jsx2("span", { className: "px-tag", "data-testid": "orchestrator-tag", children: "Job orchestrator" }),
      mode && /* @__PURE__ */ jsx2("span", { className: "px-tag", "data-mode": mode, "data-testid": "mode-tag", children: modeTag(mode) }),
      /* @__PURE__ */ jsx2("span", { className: "px-tile-age", children: rows.age }),
      extra
    ] }),
    /* @__PURE__ */ jsx2("span", { className: "px-tile-title", children: card.title }),
    line("status", rows.statusLine),
    line("next", rows.nextLine, "Next: "),
    rows.text && card.status !== "waiting" && /* @__PURE__ */ jsx2(
      "span",
      {
        className: card.mono ? "px-tile-text px-tile-mono" : "px-tile-text",
        title: rows.text,
        children: rows.text
      }
    )
  ] });
}
var contentOf = (card) => JSON.stringify(card);
function Tile(props) {
  const { card } = props;
  const draw = rendererFor(String(card.kind))?.tile;
  const content = contentOf(card);
  const own = useMemo(
    () => draw ? callRenderer(draw, card) : null,
    [draw, content]
  );
  if (own && "node" in own) return /* @__PURE__ */ jsx2(Slot, { make: () => own.node, of: own });
  return /* @__PURE__ */ jsx2(CoreTile, { ...props, extra: own && /* @__PURE__ */ jsx2(Failed, { error: own.error }) });
}
function OpenButton({ store, job }) {
  const targets = store.sessionsOf(job);
  if (targets.length === 0) return null;
  const go = (t) => void openSession(store.ctx, t.id, `${t.label} of ${job}`);
  const label = openLabel(store.host);
  return /* @__PURE__ */ jsx2(
    IconButton,
    {
      icon: "session",
      label: `${label}: ${job}`,
      title: label,
      onClick: (e) => {
        if (targets.length === 1) return go(targets[0]);
        const button = e.currentTarget;
        const box = button.getBoundingClientRect();
        showMenu2({
          x: box.left,
          y: box.bottom + 2,
          label: `Sessions of ${job}`,
          returnFocus: () => button,
          items: targets.map((t) => ({
            label: t.label,
            write: false,
            run: () => go(t)
          }))
        });
      }
    }
  );
}
function CardView(props) {
  const { card, column, store, onKey } = props;
  const { ctx } = store;
  const job = card.id.startsWith("job:");
  const id = slug(card.id);
  const content = contentOf(card);
  const buttons = card.item || triageRowOf(props) !== null;
  const open = () => {
    location.hash = routeOf(card);
  };
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the tile inside is the button
    /* @__PURE__ */ jsxs(
      "li",
      {
        "data-card": card.id,
        "data-status": job ? card.status : void 0,
        "data-orchestrated": store.orchestrated.has(id) ? "" : void 0,
        "data-mode": job ? store.modes.get(id) : void 0,
        "data-pending": card.pending ? "" : void 0,
        "data-attention": card.attention ? "" : void 0,
        "data-severity": card.severity,
        "data-held": store.drops && store.dragging === card.id ? "" : void 0,
        "data-testid": card.item ? `attention-${card.item.kind}` : void 0,
        draggable: !still() && /^(job|inbox):/.test(card.id),
        onClick: (e) => {
          const on = e.target;
          if (!on.closest("a, button, input, select, textarea, label")) open();
        },
        onContextMenu: (e) => {
          if (!job || offline() || e.shiftKey) return;
          e.preventDefault();
          openCardMenu(store, card, { x: e.clientX, y: e.clientY });
        },
        onDragStart: (e) => {
          if (still()) return e.preventDefault();
          e.dataTransfer.setData("text/plain", card.id);
          store.startDrag(card.id);
        },
        onDragEnd: () => store.endDrag(),
        children: [
          /* @__PURE__ */ jsx2(
            "button",
            {
              type: "button",
              className: "px-tile",
              onKeyDown: (e) => onKey(e, card.id),
              onClick: open,
              children: /* @__PURE__ */ jsx2(Tile, { card, column, store })
            }
          ),
          buttons && /* @__PURE__ */ jsx2(
            Slot,
            {
              of: content,
              make: () => card.item ? attentionControls(
                card.item,
                ctx,
                () => void ctx.board().catch(() => {
                })
              ) : triageRowOf(props) ?? [],
              className: card.item ? "px-tile-actions" : void 0
            }
          ),
          (!card.item || card.refs.length > 0) && /* @__PURE__ */ jsxs("div", { className: "px-tile-foot", children: [
            /* @__PURE__ */ jsx2("span", { className: "px-tile-refs", children: /* @__PURE__ */ jsx2(RefPill, { card }) }),
            job && /* @__PURE__ */ jsxs(Fragment, { children: [
              /* @__PURE__ */ jsx2(
                IconButton,
                {
                  icon: "ask",
                  label: `Ask about ${id}`,
                  title: "Ask a question about this",
                  className: "px-tile-ask",
                  write: true,
                  onClick: () => openAsk2(id)
                }
              ),
              /* @__PURE__ */ jsx2(OpenButton, { store, job: id }),
              /* @__PURE__ */ jsx2(
                IconButton,
                {
                  icon: "more",
                  label: `Actions for ${id}`,
                  title: "Actions (or right-click the card)",
                  className: "px-tile-menu",
                  write: true,
                  menu: true,
                  onClick: (e) => {
                    const box = e.currentTarget.getBoundingClientRect();
                    openCardMenu(store, card, { x: box.left, y: box.bottom + 2 });
                  }
                }
              )
            ] })
          ] })
        ]
      }
    )
  );
}
var triageRowOf = (props) => triageRow(props.store.ctx, props.card, props.column, props.store.refresh);
function EndedCard({ card, store }) {
  return /* @__PURE__ */ jsxs("li", { "data-card": card.id, children: [
    /* @__PURE__ */ jsx2("a", { className: "px-ended-title", href: routeOf(card), children: card.title }),
    /* @__PURE__ */ jsx2(RefPill, { card }),
    /* @__PURE__ */ jsx2("span", { className: "px-tile-age", children: tileRows(card, Date.now()).age }),
    /* @__PURE__ */ jsx2(
      "button",
      {
        type: "button",
        "data-px-write": "",
        onClick: () => void store.bringBack(card),
        children: "Bring back"
      }
    )
  ] });
}

// src/board/filters.tsx
import { useEffect, useRef as useRef2, useState } from "./react.js";
import { createPortal } from "./react.js";
import { jsx as jsx3, jsxs as jsxs2 } from "./react.js";
function Choice(props) {
  const { label, any, values, value, onChange } = props;
  const all = [...new Set(value ? [...values, value] : values)];
  return /* @__PURE__ */ jsxs2("label", { children: [
    label,
    /* @__PURE__ */ jsxs2("select", { value, onChange: (e) => onChange(e.target.value), children: [
      /* @__PURE__ */ jsx3("option", { value: "", children: any }),
      all.map((v) => /* @__PURE__ */ jsx3("option", { children: v }, v))
    ] })
  ] });
}
function Filters({ store }) {
  const [open, setOpen] = useState(false);
  const box = useRef2(null);
  const button = useRef2(null);
  const { filters } = store;
  const on = Object.values(filters).filter(Boolean).length;
  useEffect(() => {
    if (!open) return;
    box.current?.querySelector("input")?.focus();
    const outside = (e) => {
      if (!box.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);
  const slot = document.getElementById("px-board-tools");
  if (!slot) return null;
  return createPortal(
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape anywhere in it closes it
    /* @__PURE__ */ jsxs2(
      "div",
      {
        ref: box,
        className: "px-filter",
        onKeyDown: (e) => {
          if (e.key !== "Escape" || !open) return;
          e.stopPropagation();
          setOpen(false);
          button.current?.focus();
        },
        children: [
          /* @__PURE__ */ jsx3(
            "button",
            {
              ref: button,
              type: "button",
              className: "px-icon-button",
              "aria-label": on > 0 ? `Filter cards, ${on} on` : "Filter cards",
              "aria-expanded": open,
              title: "Filter cards",
              "data-px-filter": "",
              "data-on": on > 0 ? "" : void 0,
              onClick: () => setOpen(!open),
              children: /* @__PURE__ */ jsx3(Icon, { name: "filter" })
            }
          ),
          open && /* @__PURE__ */ jsxs2("search", { className: "px-filter-panel", "aria-label": "Filter cards", children: [
            /* @__PURE__ */ jsxs2("label", { children: [
              "Text",
              /* @__PURE__ */ jsx3(
                "input",
                {
                  type: "search",
                  value: filters.q,
                  onChange: (e) => store.setFilters({ q: e.target.value })
                }
              )
            ] }),
            /* @__PURE__ */ jsx3(
              Choice,
              {
                label: "Project",
                any: "Any project",
                values: store.projects,
                value: filters.project,
                onChange: (project) => store.setFilters({ project })
              }
            ),
            /* @__PURE__ */ jsx3(
              Choice,
              {
                label: "Label",
                any: "Any label",
                values: store.labels,
                value: filters.label,
                onChange: (label) => store.setFilters({ label })
              }
            ),
            /* @__PURE__ */ jsx3(
              Choice,
              {
                label: "Type",
                any: "Any type",
                values: store.types,
                value: filters.type,
                onChange: (type) => store.setFilters({ type })
              }
            ),
            /* @__PURE__ */ jsxs2("label", { className: "px-filter-check", children: [
              /* @__PURE__ */ jsx3(
                "input",
                {
                  type: "checkbox",
                  checked: filters.needs,
                  onChange: (e) => store.setFilters({ needs: e.target.checked })
                }
              ),
              "Needs you"
            ] }),
            /* @__PURE__ */ jsxs2("label", { className: "px-filter-check", children: [
              /* @__PURE__ */ jsx3(
                "input",
                {
                  type: "checkbox",
                  checked: filters.pending,
                  onChange: (e) => store.setFilters({ pending: e.target.checked })
                }
              ),
              "Waiting for an answer"
            ] }),
            /* @__PURE__ */ jsx3(
              "button",
              {
                type: "button",
                disabled: on === 0,
                onClick: () => store.setFilters({
                  q: "",
                  label: "",
                  project: "",
                  type: "",
                  needs: false,
                  pending: false
                }),
                children: "Show everything"
              }
            )
          ] })
        ]
      }
    ),
    slot
  );
}

// src/board/board.tsx
import { Fragment as Fragment2, jsx as jsx4, jsxs as jsxs3 } from "./react.js";
var cards = (n) => `${n} ${n === 1 ? "card" : "cards"}`;
function useDrop(store, column) {
  const [over, setOver] = useState2(false);
  const mark = store.drops?.get(column.id);
  return {
    "data-column": column.id,
    "data-drop": mark ? mark.ok ? "ok" : "no" : void 0,
    "data-over": over && mark?.ok ? "" : void 0,
    title: mark?.tip ?? void 0,
    onDragOver: (e) => {
      const { dragging } = store;
      if (!dragging || store.refusal(dragging, column.id)) return;
      e.preventDefault();
      setOver(true);
    },
    onDragLeave: (e) => {
      if (!e.currentTarget.contains(e.relatedTarget)) setOver(false);
    },
    onDrop: (e) => {
      e.preventDefault();
      setOver(false);
      const card = e.target.closest("[data-card]");
      store.drop(column, card?.getAttribute("data-card") ?? null);
    }
  };
}
function Section(props) {
  const { column, store, onKey } = props;
  const n = column.cards.length;
  return /* @__PURE__ */ jsxs3(
    "section",
    {
      ...useDrop(store, column),
      className: column.kind === "inbox" ? "px-column px-triage" : "px-column",
      style: { flexGrow: Math.min(Math.max(n, 1), 3) },
      "data-current": column.id === store.current ? "" : void 0,
      children: [
        /* @__PURE__ */ jsxs3("header", { className: "px-column-head", children: [
          /* @__PURE__ */ jsxs3("h2", { children: [
            column.title,
            " ",
            /* @__PURE__ */ jsx4("span", { className: "px-count", children: n })
          ] }),
          column.newJob && /* @__PURE__ */ jsx4(
            IconButton,
            {
              icon: "add",
              label: "New job",
              className: "px-new-job",
              write: true,
              onClick: () => openNewJob(store.ctx)
            }
          )
        ] }),
        /* @__PURE__ */ jsx4("ul", { role: "list", "aria-label": `${column.title}, ${cards(n)}`, children: column.cards.map((card) => /* @__PURE__ */ jsx4(
          CardView,
          {
            card,
            column,
            store,
            onKey
          },
          card.id
        )) }),
        n === 0 && /* @__PURE__ */ jsx4("p", { className: "px-muted", children: column.kind === "attention" ? "Nothing waiting" : "Nothing here" }),
        column.footer && /* @__PURE__ */ jsx4(OutboxFoot, { ...column.footer })
      ]
    }
  );
}
var OutboxFoot = (props) => {
  const { sending, error } = props;
  if (!error && sending === 0) return null;
  return /* @__PURE__ */ jsx4(
    "p",
    {
      className: error ? "px-attention-foot px-attention-error" : "px-attention-foot",
      role: error ? "alert" : void 0,
      "data-testid": "outbox-footer",
      children: error ? `Could not read the outbox actions: ${error}` : `${sending} sending`
    }
  );
};
function ClosedSection(props) {
  const { column, store } = props;
  const n = column.cards.length;
  return /* @__PURE__ */ jsxs3(
    "span",
    {
      ...useDrop(store, column),
      className: n > 0 ? "px-column-closed px-filled" : "px-column-closed",
      children: [
        column.title,
        " ",
        /* @__PURE__ */ jsx4("span", { className: "px-count", children: n })
      ]
    }
  );
}
function RowFrame(props) {
  const { row, store, onKey, open, onToggle, title, children } = props;
  const id = `px-group-${row.id}`;
  const shown = row.columns.filter(
    (c) => c.kind !== "inbox" || c.cards.length > 0
  );
  const pills = !open && row.id !== ATTENTION_ROW;
  return /* @__PURE__ */ jsxs3(
    "section",
    {
      className: `px-group ${props.className ?? ""}`,
      "data-group": row.id,
      "data-project": row.project?.id,
      "aria-label": row.title,
      children: [
        /* @__PURE__ */ jsxs3(
          "header",
          {
            ...props.bar,
            className: "px-group-head",
            onClick: (e) => {
              if (!e.target.closest("a, button")) onToggle();
            },
            children: [
              /* @__PURE__ */ jsxs3(
                "button",
                {
                  type: "button",
                  className: "px-group-toggle",
                  "aria-expanded": open,
                  "aria-controls": open ? id : void 0,
                  "aria-label": props.label,
                  onClick: onToggle,
                  children: [
                    /* @__PURE__ */ jsx4(Icon, { name: open ? "open" : "closed", size: 20 }),
                    !title && /* @__PURE__ */ jsx4("span", { className: "px-group-title", children: row.title }),
                    !title && !pills && /* @__PURE__ */ jsx4("span", { className: "px-group-count", children: props.count ?? cards(row.cards) })
                  ]
                }
              ),
              title,
              pills && /* @__PURE__ */ jsx4("div", { className: "px-group-closed", children: shown.map((c) => /* @__PURE__ */ jsx4(ClosedSection, { column: c, store }, c.id)) }),
              children
            ]
          }
        ),
        open && /* @__PURE__ */ jsx4("div", { className: "px-group-body", id, children: shown.map((c) => /* @__PURE__ */ jsx4(Section, { column: c, store, onKey }, c.id)) })
      ]
    }
  );
}
function AttentionRow({ row, store, onKey }) {
  const waiting = row.cards > 0;
  const state = attentionSeverity(row.columns.flatMap((c) => c.cards));
  return /* @__PURE__ */ jsx4(
    RowFrame,
    {
      row,
      store,
      onKey,
      open: waiting && store.attention.open,
      onToggle: () => waiting && store.toggleAttention(),
      className: "px-attention",
      bar: { "data-state": state, "data-testid": "attention-bar" },
      count: waiting ? String(row.cards) : "Nothing needs you",
      children: /* @__PURE__ */ jsx4("a", { className: "px-group-link", href: "#/outbox", children: "Outbox history" })
    }
  );
}
var Health = ({ store }) => store.health.length > 0 && /* @__PURE__ */ jsx4("span", { className: "px-health", role: "status", "aria-label": "Integrations", children: store.health.map((x) => /* @__PURE__ */ jsx4(
  "span",
  {
    "data-integration": x.id,
    "data-ok": x.ok ? "" : void 0,
    title: x.error,
    children: x.error ? `${x.text}: ${x.error}` : x.text
  },
  x.id
)) });
function PlainRow(props) {
  const { row, store, onKey, narrow, first } = props;
  return /* @__PURE__ */ jsx4(
    RowFrame,
    {
      row,
      store,
      onKey,
      open: narrow || store.isOpen(row),
      onToggle: () => store.toggle(row),
      children: first && /* @__PURE__ */ jsx4(Health, { store })
    }
  );
}
function ProjectRow({ row, store, onKey, narrow }) {
  const { ctx, host } = store;
  const [busy, setBusy] = useState2(false);
  const open = narrow || store.isOpen(row);
  const { id, topLine, needsYou } = row.project;
  const sessions = store.sessionsOf(id).filter((t) => !t.question);
  return /* @__PURE__ */ jsxs3(
    RowFrame,
    {
      row,
      store,
      onKey,
      open,
      onToggle: () => store.toggle(row),
      className: "px-project-row",
      label: `${row.title}, project row`,
      title: /* @__PURE__ */ jsx4(
        "a",
        {
          className: "px-group-title px-project-title",
          href: `#/card/job:${id}`,
          children: row.title
        }
      ),
      children: [
        open && /* @__PURE__ */ jsx4("span", { className: "px-group-count", children: cards(row.cards) }),
        needsYou && /* @__PURE__ */ jsx4("span", { className: "px-project-needs", "data-testid": "project-needs", children: "Needs you" }),
        /* @__PURE__ */ jsx4("span", { className: "px-project-line", title: topLine, children: topLine }),
        sessions.map((t) => /* @__PURE__ */ jsx4(
          IconButton,
          {
            icon: "session",
            testId: "go-to-session",
            label: sessions.length === 1 ? openLabel2(host) : `Open ${t.label.toLowerCase()}`,
            title: `${openLabel2(host)}: ${t.label} of ${id}`,
            onClick: () => void openSession2(ctx, t.id, `${t.label} of ${id}`)
          },
          t.id
        )),
        /* @__PURE__ */ jsx4(
          IconButton,
          {
            icon: "ask",
            label: `Ask about ${row.title}`,
            title: "Ask a question about this project",
            className: "px-project-ask",
            write: true,
            onClick: () => openAsk3(id)
          }
        ),
        /* @__PURE__ */ jsx4(
          IconButton,
          {
            icon: "chat",
            label: `Chat about ${row.title}`,
            testId: "project-chat",
            onClick: () => ctx.chatAbout(`About job:${id} (${row.title}): `)
          }
        ),
        /* @__PURE__ */ jsx4(
          IconButton,
          {
            icon: "sync",
            label: busy ? `Refreshing ${row.title}` : `Refresh ${row.title}`,
            title: "Refresh the tracker items and ask the orchestrator",
            testId: "project-refresh",
            className: "px-refresh",
            write: true,
            busy,
            onClick: async () => {
              setBusy(true);
              await store.refreshProject(id, row.title);
              setBusy(false);
            }
          }
        )
      ]
    }
  );
}
var END_ICONS = {
  "end:completed": "complete",
  "end:cancelled": "cancel",
  "end:dismissed": "dismiss",
  "end:parked": "park"
};
function End(props) {
  const { column, store, open, onOpen } = props;
  return /* @__PURE__ */ jsxs3(
    "button",
    {
      type: "button",
      ...useDrop(store, column),
      className: "px-end",
      "aria-expanded": open,
      onClick: onOpen,
      children: [
        /* @__PURE__ */ jsx4(Icon, { name: END_ICONS[column.id], size: 24 }),
        /* @__PURE__ */ jsx4("span", { children: column.title }),
        /* @__PURE__ */ jsx4("span", { className: "px-count", children: column.cards.length })
      ]
    }
  );
}
var endedBorder = () => {
  const border = createResize({
    panel: () => border.closest(".px-ended") ?? border,
    side: "height",
    label: "List height",
    className: "px-ended-resize",
    key: "px.ended.height",
    property: "--px-ended-set",
    min: 120,
    max: 2e3,
    usual: Math.round(window.innerHeight * 0.4)
  });
  return border;
};
function Ends({ columns, store }) {
  const [open, setOpen] = useState2(null);
  const shown = columns.find((c) => c.id === open);
  useEffect2(() => {
    if (!open) return;
    const keys = (e) => {
      if (e.key === "Escape") setOpen(null);
    };
    document.addEventListener("keydown", keys);
    return () => document.removeEventListener("keydown", keys);
  }, [open]);
  return /* @__PURE__ */ jsxs3("div", { className: "px-ends", "data-dragging": store.drops ? "" : void 0, children: [
    shown && /* @__PURE__ */ jsxs3("section", { className: "px-ended", "aria-label": shown.title, children: [
      /* @__PURE__ */ jsx4(Slot, { of: "border", make: endedBorder }),
      /* @__PURE__ */ jsxs3("div", { className: "px-ended-list", children: [
        shown.cards.length === 0 && /* @__PURE__ */ jsx4("p", { className: "px-muted", children: "Nothing here yet." }),
        /* @__PURE__ */ jsx4("ul", { children: shown.cards.map((card) => /* @__PURE__ */ jsx4(EndedCard, { card, store }, card.id)) })
      ] }, shown.id)
    ] }),
    /* @__PURE__ */ jsx4("div", { className: "px-ends-bar", children: columns.map((c) => /* @__PURE__ */ jsx4(
      End,
      {
        column: c,
        store,
        open: c.id === open,
        onOpen: () => setOpen(c.id === open ? null : c.id)
      },
      c.id
    )) })
  ] });
}
function Switcher({ store }) {
  const all = store.columns.filter((c) => c.row !== ENDS_ROW);
  const waits = all.some((c) => c.kind === "attention" && c.cards.length > 0);
  return /* @__PURE__ */ jsx4("nav", { className: "px-switcher", "aria-label": "Columns", children: all.filter((c) => c.kind !== "attention" || waits).map((c) => /* @__PURE__ */ jsx4(
    "button",
    {
      type: "button",
      "aria-pressed": c.id === store.current,
      onClick: () => {
        store.current = c.id;
        store.changed();
      },
      children: c.title
    },
    c.id
  )) });
}
var tileOf = (box, cardId) => box?.querySelector(
  `[data-card="${CSS.escape(cardId)}"] .px-tile`
);
function onCardKey(store, e, cardId) {
  const { key, altKey, ctrlKey, metaKey } = e;
  const action = tileAction({ key, altKey, ctrlKey, metaKey, inText: false });
  if (!action || action === "open") return;
  e.preventDefault();
  e.stopPropagation();
  store.focus = cardId;
  const columns = store.columns.filter((c) => c.row !== ENDS_ROW);
  const [kind, arg] = action.split(":");
  if (kind === "focus") {
    const at = columns.findIndex((c) => c.cards.some((x) => x.id === cardId));
    if (at < 0) return;
    const index = columns[at].cards.findIndex((x) => x.id === cardId);
    let next;
    if (arg === "up") next = columns[at].cards[index - 1]?.id;
    if (arg === "down") next = columns[at].cards[index + 1]?.id;
    const side = arg === "left" ? -1 : arg === "right" ? 1 : 0;
    const open = (c) => c.cards.length > 0 && tileOf(document.querySelector(".px-board"), c.cards[0].id);
    for (let i = at + side; side && columns[i]; i += side) {
      if (!open(columns[i])) continue;
      const list = columns[i].cards;
      next = list[Math.min(index, list.length - 1)].id;
      store.current = columns[i].id;
      break;
    }
    if (next) store.focus = next;
    store.changed();
  } else if (kind === "move") {
    if (offline()) return;
    const to = stepTarget(
      columns,
      cardId,
      arg,
      (c) => !store.refusal(cardId, c.id)
    );
    if (!to) return;
    store.current = to.column;
    void store.move(cardId, to);
  } else if (action === "menu") {
    const card = e.currentTarget.closest("[data-card]");
    card?.querySelector(".px-tile-menu")?.click();
  } else if (action === "file") {
    void store.ctx.run("file.open", { path: `jobs/${slug(cardId)}/job.md` });
  }
}
function useNarrow() {
  const query = window.matchMedia(NARROW);
  return useSyncExternalStore(
    (listener) => {
      query.addEventListener("change", listener);
      return () => query.removeEventListener("change", listener);
    },
    () => query.matches
  );
}
function Rows({ store }) {
  const narrow = useNarrow();
  const rows = groupColumns(store.columns);
  const onKey = (e, cardId) => onCardKey(store, e, cardId);
  const ends = rows.find((r) => r.id === ENDS_ROW);
  const work = rows.filter((r) => r.id !== ENDS_ROW && r.id !== ATTENTION_ROW);
  const empty = !store.filtered && [...work, ends].every((r) => !r || r.cards === 0);
  const rest = { store, onKey, narrow };
  return /* @__PURE__ */ jsxs3(Fragment2, { children: [
    rows.filter((r) => r.id === ATTENTION_ROW).map((row) => /* @__PURE__ */ jsx4(AttentionRow, { row, ...rest }, row.id)),
    empty && /* @__PURE__ */ jsx4("p", { className: "px-empty", children: "No jobs yet. Create one with + in To do, or accept an item from the inbox." }),
    work.map(
      (row, i) => row.project ? /* @__PURE__ */ jsx4(ProjectRow, { row, ...rest }, row.id) : /* @__PURE__ */ jsx4(PlainRow, { row, first: i === 0, ...rest }, row.id)
    ),
    ends && /* @__PURE__ */ jsx4(Ends, { columns: ends.columns, store })
  ] });
}
function Board({ store }) {
  useSyncExternalStore(store.subscribe, store.version);
  const box = useRef3(null);
  useLayoutEffect2(() => {
    if (!store.focus) return;
    const now = document.activeElement;
    if (now && now !== document.body && !box.current?.contains(now)) return;
    if (now?.closest(`[data-card="${CSS.escape(store.focus)}"]`)) return;
    tileOf(box.current, store.focus)?.focus();
  });
  useEffect2(() => {
    if (!store.reveal || store.phase !== "ready") return;
    store.reveal = false;
    store.ctx.replaceHash("#/board");
    box.current?.querySelector('[data-group="attention"]')?.scrollIntoView?.({ block: "start" });
  });
  const { phase, error } = store;
  return /* @__PURE__ */ jsxs3(
    "section",
    {
      ref: box,
      className: "px-board",
      "data-testid": "board",
      "aria-label": "Board",
      onFocus: (e) => {
        const card = e.target.closest("[data-card]");
        if (card) store.focus = card.getAttribute("data-card");
      },
      children: [
        /* @__PURE__ */ jsx4(Filters, { store }),
        phase === "ready" && /* @__PURE__ */ jsx4(Switcher, { store }),
        /* @__PURE__ */ jsxs3("div", { className: "px-board-body", "data-state": phase, children: [
          phase === "loading" && /* @__PURE__ */ jsxs3(Fragment2, { children: [
            /* @__PURE__ */ jsx4("span", { className: "px-sr", children: "Loading" }),
            /* @__PURE__ */ jsx4("div", { className: "px-skeleton", "aria-hidden": "true" }),
            /* @__PURE__ */ jsx4("div", { className: "px-skeleton", "aria-hidden": "true" }),
            /* @__PURE__ */ jsx4("div", { className: "px-skeleton", "aria-hidden": "true" })
          ] }),
          phase === "error" && /* @__PURE__ */ jsxs3(Fragment2, { children: [
            /* @__PURE__ */ jsx4("p", { className: "px-error-message", children: error?.message }),
            error?.code && /* @__PURE__ */ jsx4("p", { className: "px-error-code", children: /* @__PURE__ */ jsx4("code", { children: error.code }) }),
            /* @__PURE__ */ jsx4("button", { type: "button", onClick: () => store.retry(), children: "Try again" })
          ] }),
          phase === "ready" && /* @__PURE__ */ jsx4(Rows, { store })
        ] })
      ]
    }
  );
}
function mount(el, query, ctx) {
  const store = new BoardStore(ctx, query);
  const root = createRoot(el);
  root.render(/* @__PURE__ */ jsx4(Board, { store }));
  const stopBoard = ctx.onBoard(store.onBoard);
  const stopRenderers = onRenderers(() => store.changed());
  void store.load();
  return {
    refetch: () => void store.load(),
    events: store.onEvents.bind(store),
    unmount: () => {
      stopBoard();
      stopRenderers();
      root.unmount();
    }
  };
}
export {
  mount
};

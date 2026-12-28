// The board's data and what the user does to it: loads it, moves cards at
// once and puts them back when a command fails. The components only draw it.

import { announce } from "../../../plexus/src/dashboard/shell/assets/announce.js";
import { ApiError } from "../../../plexus/src/dashboard/shell/assets/api.js";
import { readQuestions } from "../../../plexus/src/dashboard/shell/assets/attention.js";
import { askWaiting } from "../../../plexus/src/dashboard/shell/assets/board/ask.js";
import {
  dropHint,
  dropReason,
  type Move,
  planDrop,
  undoMove,
} from "../../../plexus/src/dashboard/shell/assets/board/drops.js";
import { readHost } from "../../../plexus/src/dashboard/shell/assets/board/focus.js";
import {
  attentionCards,
  attentionState,
  boardArgs,
  boardLabels,
  boardProjects,
  dismissedCards,
  type Filters,
  filterHash,
  focusTargets,
  inboxCards,
  integrationHealth,
  layoutColumns,
  orchestratedJobs,
  outboxFooter,
  readFilters,
  shownColumns,
} from "../../../plexus/src/dashboard/shell/assets/board/model.js";
import { noteIncoming } from "../../../plexus/src/dashboard/shell/assets/board/triage.js";
import { loadUrls } from "../../../plexus/src/dashboard/shell/assets/card/links.js";
import { acceptForm } from "../../../plexus/src/dashboard/shell/assets/inbox.js";
import {
  liveModes,
  runModes,
} from "../../../plexus/src/dashboard/shell/assets/run-mode.js";
import { showToast } from "../../../plexus/src/dashboard/shell/assets/toasts.js";
import type { ViewContext } from "../types.ts";

/** A card model; packages add fields of their own. */
export type Card = {
  id: string;
  title: string;
  kind: string;
  status: string | null;
  outcome: string | null;
  waiting_on: string | null;
  labels: string[];
  refs: { system: string; kind: string; id: string; role?: string }[];
  attention: string | null;
  pending: boolean;
  updated: string;
  project?: string;
  severity?: string;
  /** The needs-you item of a card in the For your attention row. */
  // biome-ignore lint/suspicious/noExplicitAny: the shell's own item type
  item?: any;
  key?: string;
  mono?: boolean;
};

export type Column = {
  id: string;
  title: string;
  kind?: string;
  row: string;
  rowTitle: string;
  rowCollapsed: boolean;
  newJob?: boolean;
  footer?: { sending: number; error?: string | null };
  cards: Card[];
};

type Reply = Awaited<ReturnType<ViewContext["board"]>>;
type Event = { type: string };
type Session = {
  id: string;
  role: string;
  state: string;
  job: string | null;
  run: string | null;
  name?: string;
};

export const NARROW = "(max-width: 639px)";
const ROWS_KEY = "px.board.rows";
const LOADING_AFTER_MS = 150;

/** The rows the user opened or closed in this browser: id to collapsed. */
function rowChoices(): Record<string, boolean> {
  try {
    const stored = JSON.parse(localStorage.getItem(ROWS_KEY) ?? "null");
    if (stored && typeof stored === "object" && !Array.isArray(stored)) {
      return stored;
    }
  } catch {
    // The page works without localStorage.
  }
  return {};
}

export const slug = (cardId: string) => cardId.replace(/^job:/, "");
export const offline = () =>
  document.documentElement.hasAttribute("data-px-offline");
const nothing = () => {};

export class BoardStore {
  readonly ctx: ViewContext;
  /** `wait` draws nothing: a quick answer needs no "Loading". */
  phase: "wait" | "loading" | "ready" | "error" = "wait";
  error: { message: string; code?: string } | null = null;
  filters: Filters;
  types: string[] = [];
  labels: string[] = [];
  projects: string[] = [];
  health: ReturnType<typeof integrationHealth> = [];
  orchestrated = new Set<string>();
  modes = new Map<string, "interactive" | "yolo">();
  /** Jobs with a run that is going. */
  running = new Set<string>();
  host = { name: "the agent host", focus: "none" };
  attention = { open: false, seen: null as Set<string> | null };
  /** The column a phone shows. */
  current: string | null = null;
  /** The card that keeps the focus when it moves. */
  focus: string | null = null;
  /** Bring the For your attention row into view once it is drawn. */
  reveal: boolean;
  dragging: string | null = null;
  /** Which columns take the dragged card, and why not. */
  drops: Map<string, { ok: boolean; tip: string | null }> | null = null;

  #reply: Reply | null = null;
  #layout: Column[] = [];
  #rows = rowChoices();
  #inbox: ReturnType<typeof inboxCards> = [];
  #dismissed: ReturnType<typeof dismissedCards> = [];
  // biome-ignore lint/suspicious/noExplicitAny: `outbox.list` rows
  #actions: any[] = [];
  #actionsError: string | null = null;
  // biome-ignore lint/suspicious/noExplicitAny: `mail.read` rows
  #questions = new Map<string, any>();
  #needs = new Map<string, boolean>();
  #sessions: Session[] = [];
  #work: Parameters<typeof planDrop>[1] = [];
  #moving = new Set<string>();
  /** A change came in during a drag: drawing it could end the drag. */
  #held = false;
  #seq = 0;
  #version = 0;
  #listeners = new Set<() => void>();

  constructor(ctx: ViewContext, query: Record<string, string>) {
    this.ctx = ctx;
    this.filters = readFilters(query);
    this.reveal = query.attention === "1";
    ctx.api
      .read("jobType.list")
      .then((r) => {
        this.types = r.result.types.map((t: { name: string }) => t.name);
        this.changed();
      })
      .catch(nothing);
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  version = () => this.#version;
  changed() {
    this.#version++;
    for (const listener of this.#listeners) listener();
  }

  get columns(): Column[] {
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
        this.#serverFiltered
          ? this.ctx.api.read("board.show", boardArgs(this.filters))
          : this.ctx.board(),
        this.#loadInbox(),
        this.#loadActions(),
        this.#loadWork(),
        this.#loadHealth(),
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
  onBoard = (reply: Reply) => {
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
  onEvents(events: Event[]) {
    const some = (test: (type: string) => boolean) =>
      events.some((e) => test(e.type));
    const again = () => this.#relayout();
    if (
      some((t) => /^(session\.|run\.|schedule\.run$|plugin\.state$)/.test(t))
    ) {
      void this.#loadHealth().then(again);
    }
    if (some((t) => t === "action.state" || t.startsWith("message."))) {
      void this.#loadActions().then(again);
    }
    if (some((t) => /^(inbox|reminder)\./.test(t))) {
      void this.#loadInbox().then(again);
    }
  }

  #show(reply: Reply) {
    if (this.#reply && reply.rev < this.#reply.rev) return;
    this.#reply = reply;
    this.phase = "ready";
    this.error = null;
    this.#relayout();
  }

  #fail(err: unknown) {
    if (err instanceof this.ctx.api.NetworkError) return;
    if (err instanceof ApiError && err.status === 401) return;
    this.phase = "error";
    this.error =
      err instanceof ApiError
        ? { message: err.message, code: err.code }
        : { message: String(err) };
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
        nowIso: new Date().toISOString(),
      }),
      this.#actionsError
        ? { sending: 0, error: this.#actionsError }
        : outboxFooter(this.#actions),
      this.#needs,
      this.#dismissed,
    ) as Column[];
    noteIncoming(this.#layout);
    const waiting = this.#layout
      .filter((c) => c.kind === "attention")
      .flatMap((c) => c.cards.map((card) => String(card.key)));
    this.attention = attentionState(this.attention, waiting);
    if (this.reveal) this.attention.open = waiting.length > 0;
    const cols = this.columns.filter((c) => !c.id.startsWith("end:"));
    if (!cols.some((c) => c.id === this.current)) {
      this.current =
        (
          cols.find((c) => c.cards.length > 0) ??
          cols.find((c) => c.kind !== "attention") ??
          cols[0]
        )?.id ?? null;
    }
    this.changed();
    void this.#loadLinks();
  }

  async #loadLinks() {
    const cards = this.#layout.flatMap((c) => c.cards);
    const found = await loadUrls(cards, async (refs) => {
      const reply = await this.ctx.api.read("ref.get", { refs });
      return reply.result?.items ?? [];
    });
    if (found) this.changed();
  }

  /** One read whose failure counts as an empty list. */
  // biome-ignore lint/suspicious/noExplicitAny: each command has its own rows
  async #list(
    name: string,
    args: Record<string, unknown>,
    field = "items",
  ): Promise<any[]> {
    return this.ctx.api
      .read(name, args)
      .then((r) => r.result[field])
      .catch(() => []);
  }

  async #loadInbox() {
    const [items, dismissed, reminders] = await Promise.all([
      this.#list("inbox.list", { status: ["new"], limit: 500 }),
      this.#list("inbox.list", { status: ["dismissed"], limit: 500 }),
      this.#list("reminder.list", { limit: 500 }),
    ]);
    this.#inbox = inboxCards(items, reminders, Date.now());
    this.#dismissed = dismissedCards(dismissed, Date.now());
  }

  /** A failure shows in the Outbox section; its cards do not need this. */
  async #loadActions() {
    try {
      const r = await this.ctx.api.read("outbox.list", {
        state: ["submitted", "sending", "failed"],
        limit: 500,
      });
      this.#actions = r.result.items;
      this.#actionsError = null;
    } catch (err) {
      this.#actions = [];
      this.#actionsError = err instanceof Error ? err.message : String(err);
    }
    this.#questions = await readQuestions(this.ctx.api).catch(() => new Map());
  }

  async #loadWork() {
    this.#work = await this.ctx.api
      .read("config.show", { key: "board.columns" })
      .then((r) => r.result.values["board.columns"]?.value ?? [])
      .catch(() => []);
  }

  async #loadHealth() {
    const [plugins, schedules, sessions, runs, host] = await Promise.all([
      this.#list("plugin.list", {}, "plugins"),
      this.#list("schedule.list", {}, "schedules"),
      this.#list("session.list", { state: ["live"], limit: 200 }),
      this.#list("run.list", { status: ["running"], limit: 200 }),
      readHost(this.ctx.api),
    ]);
    this.#sessions = sessions;
    this.host = host;
    this.health = integrationHealth(plugins, schedules);
    this.orchestrated = orchestratedJobs(sessions);
    this.modes = liveModes(sessions, runModes(runs));
    this.running = new Set(runs.map((r) => r.job));
  }

  /** Which open projects need the user. True when that changed. */
  async #loadNeeds(reply: Reply) {
    const next = new Map<string, boolean>(
      await Promise.all(
        boardProjects(reply.result?.columns ?? []).map(
          async (id): Promise<[string, boolean]> => {
            const flight = await this.ctx.api
              .read("job.show", { id })
              .then((r) => r.result.in_flight)
              .catch(() => null);
            const blocked =
              flight?.jobs?.some((j: { needs_you: boolean }) => j.needs_you) ||
              flight?.watched?.some((w: { blocked: boolean }) => w.blocked);
            return [id, Boolean(blocked)];
          },
        ),
      ),
    );
    const changed =
      JSON.stringify([...next]) !== JSON.stringify([...this.#needs]);
    this.#needs = next;
    return changed;
  }

  // ---- What is open

  isOpen(row: { id: string; collapsed: boolean }) {
    return !(this.#rows[row.id] ?? row.collapsed);
  }

  toggle(row: { id: string; collapsed: boolean }) {
    this.#rows = { ...rowChoices(), [row.id]: this.isOpen(row) };
    try {
      localStorage.setItem(ROWS_KEY, JSON.stringify(this.#rows));
    } catch {
      // The page works without localStorage.
    }
    this.changed();
  }

  toggleAttention() {
    this.attention = { ...this.attention, open: !this.attention.open };
    this.changed();
  }

  setFilters(change: Partial<Filters>) {
    const server = JSON.stringify(boardArgs(this.filters));
    this.filters = { ...this.filters, ...change };
    this.ctx.replaceHash(filterHash(this.filters));
    if (JSON.stringify(boardArgs(this.filters)) !== server) void this.load();
    this.changed();
  }

  /** The sessions of a job the user can open. */
  sessionsOf(job: string) {
    return focusTargets(this.#sessions, job);
  }

  // ---- Moving

  refusal(cardId: string, column: string) {
    return dropReason(this.columns, this.#work, cardId, column);
  }

  /** The columns and the rules a card menu is made from. */
  get places() {
    return { columns: this.columns, work: this.#work };
  }

  startDrag(cardId: string) {
    this.dragging = cardId;
    // Drawing now would change the page under the drag before it has begun.
    setTimeout(() => {
      if (this.dragging !== cardId) return;
      const { columns } = this;
      this.drops = new Map(
        columns.map((c) => {
          const no = this.refusal(cardId, c.id);
          const tip = no ?? dropHint(columns, this.#work, cardId, c.id);
          return [c.id, { ok: !no, tip }];
        }),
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
  drop(column: Column, over: string | null) {
    const id = this.dragging;
    this.endDrag();
    if (!id) return;
    const others = column.cards.filter((c) => c.id !== id);
    const at = over ? others.findIndex((c) => c.id === over) : -1;
    void this.move(id, {
      column: column.id,
      index: at >= 0 ? at : others.length,
    });
  }

  /** Reads the inbox and the board again. */
  refresh = async () => {
    await this.#loadInbox();
    await this.ctx.board().catch(nothing);
  };

  /** Moves a card; the same card does not move twice at once. */
  async move(cardId: string, target: { column: string; index: number }) {
    if (this.#moving.has(cardId)) return;
    this.#moving.add(cardId);
    try {
      await this.#move(cardId, target);
    } finally {
      this.#moving.delete(cardId);
    }
  }

  async #move(cardId: string, target: { column: string; index: number }) {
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
    this.#layout = plan.columns as Column[];
    this.changed();
    if (!(await this.#send(args as { id: string }, plan.project))) {
      this.#relayout();
      return;
    }
    // Not awaited, so the next move need not wait for the board.
    void ctx
      .board()
      .catch(nothing)
      .then(() => this.#moved(columns, plan, card, target.column));
    announce(
      `Moved ${id} to ${plan.column}, position ${plan.position} of ${plan.total}`,
    );
  }

  /** Says where a card went, with a way back. A new order needs no word. */
  #moved(before: Column[], plan: Move, card: Card, wanted: string) {
    const landed = this.columns.find((c) =>
      c.cards.some((x) => x.id === card.id),
    );
    const was = before.find((c) => c.cards.some((x) => x.id === card.id));
    if (!landed || landed.id === was?.id) return;
    const place = landed.id.startsWith("end:")
      ? landed.title
      : `${landed.rowTitle}, ${landed.title}`;
    const undo = undoMove(before, plan, card);
    showToast(
      landed.id === wanted
        ? `Moved to ${place}`
        : `${slug(card.id)} is in ${place}`,
      {
        action: {
          label: "Undo",
          run: async () => {
            const { project } = undo;
            const { before: next, after: prev, ...args } = undo.args;
            // Its old neighbour may have moved since, or be moving now.
            await readBoard(this.ctx);
            const near = this.columns
              .flatMap((c) => c.cards)
              .find((c) => c.id === `job:${next ?? prev}`);
            const beside = near?.status === card.status;
            await this.#send(
              (beside ? undo.args : args) as { id: string },
              project === undefined
                ? null
                : project === null
                  ? { clear: true }
                  : { set: project },
            );
            await readBoard(this.ctx);
          },
        },
      },
    );
  }

  /** Runs a move's commands. False when one failed; it says so itself. */
  async #send(args: { id: string }, project: Move["project"]) {
    const { id } = args;
    const setProject = (value: string | null) =>
      this.ctx.run("job.setFields", { id, project: value }, { thing: id });
    const failed = (partly: boolean) => {
      if (partly) void this.ctx.board().catch(nothing);
      return false;
    };
    // Into a project: set it first, so a refusal leaves the card alone.
    if (project && "set" in project) {
      if ((await setProject(project.set)) === undefined) return failed(false);
    }
    if (Object.keys(args).length > 1) {
      const out = await this.ctx.run("job.move", args, { thing: id });
      if (out === undefined) return failed(project !== null);
    }
    if (project && "clear" in project) {
      if ((await setProject(null)) === undefined) return failed(true);
    }
    return true;
  }

  /** Puts a finished or parked job back in To do, or an item in To triage. */
  async bringBack(card: Card) {
    if (card.id.startsWith("inbox:")) {
      const id = card.id.slice("inbox:".length);
      if ((await this.ctx.run("inbox.restore", { id })) === undefined) return;
      await this.refresh();
      showToast(
        this.#inbox.some((c) => c.id === card.id)
          ? `${card.title} is in To triage`
          : `${card.title} is no longer dismissed, but your searches do not find it now, so it is not on the board`,
      );
      return;
    }
    const id = slug(card.id);
    const out = await this.ctx.run(
      "job.move",
      { id, status: "todo" },
      { thing: id },
    );
    if (out === undefined) return;
    await readBoard(this.ctx);
    showToast(`${card.title} is in To do`);
  }

  async #dismiss(id: string, title: string) {
    if ((await this.ctx.run("inbox.dismiss", { id })) === undefined) return;
    await this.refresh();
    showToast(`Dismissed: ${title}`, {
      action: {
        label: "Undo",
        run: async () => {
          await this.ctx.run("inbox.restore", { id });
          await this.refresh();
        },
      },
    });
  }

  /** The form that makes a job of an inbox item, then puts it in its place. */
  #accept(
    to: {
      item: string;
      status: string;
      labels: string[];
      type?: string;
      project?: string;
    },
    title: string,
  ) {
    acceptForm(
      this.ctx,
      { id: to.item, title },
      {
        labels: to.labels,
        type: to.type,
        done: async (result: { job: { id: string } }) => {
          const { id } = result.job;
          if (to.project) {
            await this.ctx.run(
              "job.setFields",
              { id, project: to.project },
              { thing: id },
            );
          }
          if (to.status !== "todo") {
            await this.ctx.run(
              "job.move",
              { id, status: to.status },
              { thing: id },
            );
          }
          await this.refresh();
        },
      },
    );
  }

  /** Asks a project's orchestrator and trackers for news. */
  async refreshProject(id: string, title: string) {
    const out = await this.ctx.run(
      "project.refresh",
      { job: id },
      { thing: id },
    );
    if (out === undefined || !this.#reply) return;
    showToast(`Refreshed ${title}`);
    if (await this.#loadNeeds(this.#reply)) this.#relayout();
  }
}

const readBoard = (ctx: ViewContext) => ctx.board().catch(nothing);

// The Sessions screen's data: the lists it is worked out from, and the briefs
// and reports its lines come from, read once each.

import { ApiError } from "../../../plexus/src/dashboard/shell/assets/api.js";
import { readQuestions } from "../../../plexus/src/dashboard/shell/assets/attention.js";
import { readHost } from "../../../plexus/src/dashboard/shell/assets/board/focus.js";
import { disabledHosts } from "../../../plexus/src/dashboard/shell/assets/sessions-data.js";
import type { ViewContext } from "../types.ts";
import {
  type Data,
  firstLine,
  type GroupId,
  type JobCard,
  type Row,
  type Run,
  sessionRows,
} from "./model.ts";

const LOADING_AFTER_MS = 150;
const REFETCH_ON = /^(session|run|lease|message|plugin)\./;
const OPEN_KEY = "px.sessions.groups";
/** Finished runs shown at first, and added by Show older. */
export const PAGE = 10;

type FullRun = Run & {
  brief: string;
  report: { result: string; body: string } | null;
};

function storedGroups(): Partial<Record<GroupId, boolean>> {
  try {
    const stored = JSON.parse(localStorage.getItem(OPEN_KEY) ?? "null");
    if (stored && typeof stored === "object") return stored;
  } catch {
    // The page works without localStorage.
  }
  return {};
}

export class SessionsStore {
  readonly ctx: ViewContext;
  /** Only this job's sessions. */
  job: string | null;
  phase: "wait" | "loading" | "ready" | "error" = "wait";
  error: { message: string; code?: string } | null = null;
  data: Data | null = null;
  rows: Record<GroupId, Row[]> = { need: [], work: [], ask: [], done: [] };
  disabled: string[] = [];
  host = { name: "the agent host", focus: "none" };
  shown = PAGE;
  #groups = storedGroups();
  #full = new Map<string, FullRun | null>();
  #questions = new Map<string, string>();
  #seq = 0;
  #version = 0;
  #listeners = new Set<() => void>();

  constructor(ctx: ViewContext, query: Record<string, string>) {
    this.ctx = ctx;
    this.job = query.job || null;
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

  isOpen = (id: GroupId) => this.#groups[id] ?? id !== "done";
  toggle(id: GroupId) {
    this.#groups = { ...this.#groups, [id]: !this.isOpen(id) };
    try {
      localStorage.setItem(OPEN_KEY, JSON.stringify(this.#groups));
    } catch {
      // Remembered until the page is reloaded.
    }
    this.changed();
    void this.#readLines();
  }

  showOlder() {
    this.shown += PAGE;
    this.changed();
    void this.#readLines();
  }

  showAllJobs() {
    this.job = null;
    this.ctx.replaceHash("#/sessions");
    void this.load();
  }

  async load() {
    const mine = ++this.#seq;
    const timer = setTimeout(() => {
      if (mine !== this.#seq || this.data) return;
      this.phase = "loading";
      this.changed();
    }, LOADING_AFTER_MS);
    const { api } = this.ctx;
    const job = this.job ? { job: this.job } : {};
    try {
      const [sessions, leases, runs, board, messages, plugins, config, host] =
        await Promise.all([
          api.read("session.list", {
            ...job,
            state: ["starting", "live", "lost", "superseded"],
            limit: 200,
          }),
          api.read("session.list", { lease: true }),
          api.read("run.list", { ...job, limit: 200 }),
          this.ctx.board(),
          readQuestions(api).catch(() => new Map()),
          api.read("plugin.list").catch(() => null),
          api
            .read("config.show", { key: "delivery.overdue_after" })
            .catch(() => null),
          readHost(api),
        ]);
      if (mine !== this.#seq) return;
      const overdue = config?.result.values["delivery.overdue_after"]?.value;
      this.data = {
        sessions: sessions.result.items,
        leases: leases.result.items,
        runs: runs.result.items,
        cards: cardsOf(board.result),
        needs: board.result.needs_you ?? [],
        messages,
        overdueAfter: typeof overdue === "string" ? overdue : "15m",
      };
      this.disabled = plugins ? disabledHosts(plugins.result.plugins) : [];
      this.host = host;
      this.phase = "ready";
      this.error = null;
      this.#arrange();
      void this.#readLines();
    } catch (err) {
      if (mine === this.#seq) this.#fail(err);
    } finally {
      clearTimeout(timer);
    }
  }

  retry() {
    this.phase = "wait";
    this.changed();
    void this.load();
  }

  onEvents(events: { type: string }[]) {
    if (events.some((e) => REFETCH_ON.test(e.type))) void this.load();
  }

  /** A new board: its cards name the jobs and say how they are going. */
  onBoard = (reply: Awaited<ReturnType<ViewContext["board"]>>) => {
    if (!this.data) return;
    this.data.cards = cardsOf(reply.result);
    this.data.needs = reply.result.needs_you ?? [];
    this.#arrange();
  };

  #arrange() {
    if (this.data) this.rows = sessionRows(this.data);
    this.changed();
  }

  #fail(err: unknown) {
    // The page says when the server cannot be reached, or signs in again.
    if (err instanceof this.ctx.api.NetworkError) return;
    if (err instanceof ApiError && err.status === 401) return;
    this.phase = "error";
    this.error =
      err instanceof ApiError
        ? { message: err.message, code: err.code }
        : { message: String(err) };
    this.changed();
  }

  // ---- Briefs, reports and questions

  #key = (r: Run) => `${r.job}/${r.run}/${r.status}`;

  /** The run with its brief and report. */
  async readRun(r: Run): Promise<FullRun | null> {
    const key = this.#key(r);
    if (!this.#full.has(key)) {
      this.#full.set(key, null);
      const run = await this.ctx.api
        .read("run.show", { job: r.job, run: r.run })
        .then((reply) => reply.result as FullRun)
        .catch(() => null);
      if (run) this.#full.set(key, run);
      else this.#full.delete(key);
      return run;
    }
    return this.#full.get(key) ?? null;
  }

  async #readQuestions(job: string) {
    const reply = await this.ctx.api
      .read("job.conversation", { id: job })
      .catch(() => null);
    for (const item of reply?.result.items ?? []) {
      if (!item.question && item.session) {
        this.#questions.set(item.session, firstLine(item.body));
      }
    }
  }

  /** Reads what the lines of the rows in sight need and do not have yet. */
  async #readLines() {
    const { need, work, ask, done } = this.rows;
    const runs = [
      ...[...need, ...work].filter((r) => r.kind === "worker"),
      ...(this.isOpen("done") ? done.slice(0, this.shown) : []),
    ].flatMap((r) => (r.run && !this.#full.has(this.#key(r.run)) ? r.run : []));
    const jobs = new Set(
      ask.flatMap((r) =>
        r.job && r.session && !this.#questions.has(r.session.id) ? r.job : [],
      ),
    );
    if (runs.length + jobs.size === 0) return;
    await Promise.all([
      ...runs.map((r) => this.readRun(r)),
      ...[...jobs].map((job) => this.#readQuestions(job)),
    ]);
    this.changed();
  }

  /** What the agent is doing, was asked, or found. */
  line(row: Row): string {
    const full = row.run ? this.#full.get(this.#key(row.run)) : null;
    if (row.session?.state === "superseded") {
      return `Replaced. It keeps running until you close it in ${this.host.name}.`;
    }
    if (full?.report) return firstLine(full.report.body);
    if (row.run?.status === "abandoned") return "Ended without a report.";
    if (row.kind === "ask") {
      const question = this.#questions.get(row.session?.id ?? "");
      return question ? `“${question}”` : "";
    }
    if (row.session?.state === "starting") return "Starting…";
    if (row.session?.state === "lost") {
      return `${this.host.name} no longer has this session.`;
    }
    const goal = row.kind === "worker" ? this.brief(row) : "";
    // The card says how the job is now, not how an ended run went.
    if (row.run?.ended) return goal;
    return goal || this.status(row);
  }

  /** How the job is going, from its card. */
  status(row: Row): string {
    const { status_line, next_line, waiting_on } = row.card ?? {};
    const status = [status_line, next_line && `Next: ${next_line}`]
      .filter(Boolean)
      .join(" ");
    return status || (waiting_on ? `Waiting on ${waiting_on}` : "");
  }

  brief(row: Row): string {
    const full = row.run ? this.#full.get(this.#key(row.run)) : null;
    return full ? firstLine(full.brief, "Goal") : "";
  }
}

/** Every job card on the board, by job. */
function cardsOf(board: {
  columns?: { cards: JobCard[] }[];
}): Map<string, JobCard> {
  return new Map(
    (board.columns ?? [])
      .flatMap((c) => c.cards)
      .filter((c) => c.id.startsWith("job:"))
      .map((c) => [c.id.slice("job:".length), c]),
  );
}

// src/sessions/sessions.tsx
import { useState, useSyncExternalStore } from "./react.js";
import { createRoot } from "./react.js";
import { replyTo } from "/assets/attention.js";
import {
  openLabel,
  openSession
} from "/assets/board/focus.js";
import { cardRef } from "/assets/card/refs.js";
import { renderMarkdown } from "/assets/chat/markdown.js";
import { createReplaceOrchestrator } from "/assets/chat/replace-orchestrator.js";
import { createStartOrchestrator } from "/assets/chat/start-orchestrator.js";
import { openDialog } from "/assets/dialog.js";
import { h, shortId } from "/assets/dom.js";
import { mailboxControls } from "/assets/mailbox.js";
import {
  canRelease,
  overdueText as overdueText2
} from "/assets/sessions-data.js";
import { showToast } from "/assets/toasts.js";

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
function Slot(props) {
  const box = useRef(null);
  const { make, of, className } = props;
  useLayoutEffect(() => {
    const made = make();
    box.current?.replaceChildren(...Array.isArray(made) ? made : [made]);
  }, [of]);
  return /* @__PURE__ */ jsx("div", { ref: box, className: className ?? "px-slot" });
}

// src/sessions/model.ts
import { overdueText } from "/assets/sessions-data.js";
var GROUPS = [
  { id: "need", title: "Needs you" },
  { id: "work", title: "Working" },
  { id: "ask", title: "Open questions" },
  { id: "done", title: "Finished" }
];
var ENDED_RUNS = /* @__PURE__ */ new Set(["done", "partial", "failed", "abandoned"]);
var isOpen = (s) => s.state === "live" || s.state === "starting";
var newest = (a, b) => Date.parse(b.at) - Date.parse(a.at);
var plain = (line) => line.replace(/^\s*(?:[-*+]|\d+\.|>)\s+/, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/(\*\*|__|`)/g, "").trim();
function firstLine(text, heading) {
  const lines = text.split(/\r?\n/);
  const at = heading ? lines.findIndex(
    (l) => new RegExp(`^#+\\s+${heading}\\s*$`, "i").test(l.trim())
  ) : -1;
  const out = [];
  for (const line of lines.slice(at + 1)) {
    const done = !line.trim() || /^\s*(#|```|---|\|)/.test(line);
    if (done && out.length > 0) break;
    if (!done) out.push(plain(line));
  }
  return out.join(" ").slice(0, 300);
}
function orchestratorOf(data) {
  const live = data.leases.find(
    (s) => s.lease === "orchestrator" && s.state === "live"
  );
  const starting = data.sessions.find(
    (s) => s.role === "orchestrator" && s.state === "starting"
  );
  return { live: live ?? null, starting: live ? null : starting ?? null };
}
function overdueBox(s, needs) {
  if (!s.delivery_overdue) return null;
  const own = `session:${s.id}`;
  const boxes = s.lease ? [own, `role:${s.lease}`] : [own];
  return needs.find(
    (n) => n.kind === "failed_delivery" && n.id && boxes.includes(n.id)
  )?.id ?? own;
}
function askers(data) {
  const out = /* @__PURE__ */ new Map();
  for (const need of data.needs) {
    if (need.kind !== "question" && need.kind !== "permission") continue;
    const m = need.id ? data.messages.get(need.id) : void 0;
    if (!m) continue;
    const about = m.data?.about?.session;
    const from = m.from.startsWith("session:") ? m.from.slice(8) : null;
    const session = need.kind === "permission" ? about ?? from : from;
    if (!session) continue;
    const text = m.subject || firstLine(m.body) || need.text;
    out.set(
      session,
      need.kind === "question" ? { why: `Asks you: ${text}`, question: m } : { why: "Needs your permission", question: null }
    );
  }
  return out;
}
function kindOf(s, run) {
  if (s.role === "job_orchestrator") return "job";
  if (s.role === "orchestrator") return "orch";
  if (s.role === "quick") return "ask";
  if (s.role === "poll") return "poll";
  return run && run.mode !== "standard" ? "mine" : "worker";
}
function sessionRows(data) {
  const out = { need: [], work: [], ask: [], done: [] };
  const runs = new Map(data.runs.map((r) => [`${r.job}/${r.run}`, r]));
  const sessions = new Map(data.sessions.map((s) => [s.id, s]));
  const asking = askers(data);
  const orchestrator = orchestratorOf(data);
  const base = (job, fallback) => {
    const card = job ? data.cards.get(job) ?? null : null;
    return { job, card, title: card?.title ?? job ?? fallback };
  };
  for (const s of data.sessions) {
    if (s.id === (orchestrator.live ?? orchestrator.starting)?.id) continue;
    const run = runs.get(`${s.job}/${s.run}`) ?? null;
    if (run && ENDED_RUNS.has(run.status)) continue;
    const row = {
      key: s.id,
      kind: kindOf(s, run),
      ...base(s.job, s.name),
      session: s,
      run,
      why: null,
      question: null,
      overdue: isOpen(s) ? overdueBox(s, data.needs) : null,
      kid: false,
      at: s.started
    };
    if (s.state === "superseded") {
      out.done.push(row);
    } else if (s.state === "lost") {
      if (s.role === "orchestrator" || s.done_at) continue;
      row.why = s.role === "worker" ? "Stopped without a report" : "Stopped";
      out.need.push(row);
    } else if (isOpen(s)) {
      const ask = asking.get(s.id);
      if (ask) Object.assign(row, ask);
      else if (row.overdue) row.why = overdueText(data.overdueAfter);
      out[row.why ? "need" : s.role === "quick" ? "ask" : "work"].push(row);
    }
  }
  for (const run of data.runs) {
    if (!ENDED_RUNS.has(run.status)) continue;
    const session = run.session ? sessions.get(run.session) ?? null : null;
    out.done.push({
      key: `${run.job}/${run.run}`,
      kind: run.mode === "standard" ? "worker" : "mine",
      ...base(run.job, run.job),
      session: session && isOpen(session) ? session : null,
      run,
      why: null,
      question: null,
      overdue: null,
      kid: false,
      at: run.ended ?? run.created
    });
  }
  for (const rows of Object.values(out)) rows.sort(newest);
  out.work = underTheirs(out.work);
  return out;
}
function underTheirs(rows) {
  const heads = rows.filter((r) => r.kind === "job");
  const headOf = (r) => r.kind === "job" ? void 0 : heads.find((h2) => h2.session?.id === r.session?.parent) ?? heads.find((h2) => h2.job !== null && h2.job === r.job);
  return rows.filter((r) => !headOf(r)).flatMap((r) => [
    r,
    ...rows.filter((k) => headOf(k) === r).map((k) => Object.assign(k, { kid: true }))
  ]);
}
var plural = (n, unit) => `${n} ${unit}${n === 1 ? "" : "s"}`;
function ageText(iso, nowMs) {
  const min = Math.max(0, Math.floor((nowMs - Date.parse(iso)) / 6e4));
  if (min < 1) return "now";
  if (min < 60) return `${min}m`;
  const hours = Math.floor(min / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}
function spanText(ms) {
  const min = Math.max(0, Math.round(ms / 6e4));
  if (min < 1) return "less than a minute";
  if (min < 60) return `${min} min`;
  const hours = Math.floor(min / 60);
  return hours < 24 ? plural(hours, "hour") : plural(Math.floor(hours / 24), "day");
}

// src/sessions/store.ts
import { ApiError } from "/assets/api.js";
import { readQuestions } from "/assets/attention.js";
import { readHost } from "/assets/board/focus.js";
import { disabledHosts } from "/assets/sessions-data.js";
var LOADING_AFTER_MS = 150;
var REFETCH_ON = /^(session|run|lease|message|plugin)\./;
var OPEN_KEY = "px.sessions.groups";
var PAGE = 10;
function storedGroups() {
  try {
    const stored = JSON.parse(localStorage.getItem(OPEN_KEY) ?? "null");
    if (stored && typeof stored === "object") return stored;
  } catch {
  }
  return {};
}
var SessionsStore = class {
  ctx;
  /** Only this job's sessions. */
  job;
  phase = "wait";
  error = null;
  data = null;
  rows = { need: [], work: [], ask: [], done: [] };
  disabled = [];
  host = { name: "the agent host", focus: "none" };
  shown = PAGE;
  #groups = storedGroups();
  #full = /* @__PURE__ */ new Map();
  #questions = /* @__PURE__ */ new Map();
  #seq = 0;
  #version = 0;
  #listeners = /* @__PURE__ */ new Set();
  constructor(ctx, query) {
    this.ctx = ctx;
    this.job = query.job || null;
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
  isOpen = (id) => this.#groups[id] ?? id !== "done";
  toggle(id) {
    this.#groups = { ...this.#groups, [id]: !this.isOpen(id) };
    try {
      localStorage.setItem(OPEN_KEY, JSON.stringify(this.#groups));
    } catch {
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
      const [sessions, leases, runs, board, messages, plugins, config, host] = await Promise.all([
        api.read("session.list", {
          ...job,
          state: ["starting", "live", "lost", "superseded"],
          limit: 200
        }),
        api.read("session.list", { lease: true }),
        api.read("run.list", { ...job, limit: 200 }),
        this.ctx.board(),
        readQuestions(api).catch(() => /* @__PURE__ */ new Map()),
        api.read("plugin.list").catch(() => null),
        api.read("config.show", { key: "delivery.overdue_after" }).catch(() => null),
        readHost(api)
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
        overdueAfter: typeof overdue === "string" ? overdue : "15m"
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
  onEvents(events) {
    if (events.some((e) => REFETCH_ON.test(e.type))) void this.load();
  }
  /** A new board: its cards name the jobs and say how they are going. */
  onBoard = (reply) => {
    if (!this.data) return;
    this.data.cards = cardsOf(reply.result);
    this.data.needs = reply.result.needs_you ?? [];
    this.#arrange();
  };
  #arrange() {
    if (this.data) this.rows = sessionRows(this.data);
    this.changed();
  }
  #fail(err) {
    if (err instanceof this.ctx.api.NetworkError) return;
    if (err instanceof ApiError && err.status === 401) return;
    this.phase = "error";
    this.error = err instanceof ApiError ? { message: err.message, code: err.code } : { message: String(err) };
    this.changed();
  }
  // ---- Briefs, reports and questions
  #key = (r) => `${r.job}/${r.run}/${r.status}`;
  /** The run with its brief and report. */
  async readRun(r) {
    const key = this.#key(r);
    if (!this.#full.has(key)) {
      this.#full.set(key, null);
      const run = await this.ctx.api.read("run.show", { job: r.job, run: r.run }).then((reply) => reply.result).catch(() => null);
      if (run) this.#full.set(key, run);
      else this.#full.delete(key);
      return run;
    }
    return this.#full.get(key) ?? null;
  }
  async #readQuestions(job) {
    const reply = await this.ctx.api.read("job.conversation", { id: job }).catch(() => null);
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
      ...this.isOpen("done") ? done.slice(0, this.shown) : []
    ].flatMap((r) => r.run && !this.#full.has(this.#key(r.run)) ? r.run : []);
    const jobs = new Set(
      ask.flatMap(
        (r) => r.job && r.session && !this.#questions.has(r.session.id) ? r.job : []
      )
    );
    if (runs.length + jobs.size === 0) return;
    await Promise.all([
      ...runs.map((r) => this.readRun(r)),
      ...[...jobs].map((job) => this.#readQuestions(job))
    ]);
    this.changed();
  }
  /** What the agent is doing, was asked, or found. */
  line(row) {
    const full = row.run ? this.#full.get(this.#key(row.run)) : null;
    if (row.session?.state === "superseded") {
      return `Replaced. It keeps running until you close it in ${this.host.name}.`;
    }
    if (full?.report) return firstLine(full.report.body);
    if (row.run?.status === "abandoned") return "Ended without a report.";
    if (row.kind === "ask") {
      const question = this.#questions.get(row.session?.id ?? "");
      return question ? `\u201C${question}\u201D` : "";
    }
    if (row.session?.state === "starting") return "Starting\u2026";
    if (row.session?.state === "lost") {
      return `${this.host.name} no longer has this session.`;
    }
    const goal = row.kind === "worker" ? this.brief(row) : "";
    if (row.run?.ended) return goal;
    return goal || this.status(row);
  }
  /** How the job is going, from its card. */
  status(row) {
    const { status_line, next_line, waiting_on } = row.card ?? {};
    const status = [status_line, next_line && `Next: ${next_line}`].filter(Boolean).join(" ");
    return status || (waiting_on ? `Waiting on ${waiting_on}` : "");
  }
  brief(row) {
    const full = row.run ? this.#full.get(this.#key(row.run)) : null;
    return full ? firstLine(full.brief, "Goal") : "";
  }
};
function cardsOf(board) {
  return new Map(
    (board.columns ?? []).flatMap((c) => c.cards).filter((c) => c.id.startsWith("job:")).map((c) => [c.id.slice("job:".length), c])
  );
}

// src/sessions/sessions.tsx
import { Fragment, jsx as jsx2, jsxs } from "./react.js";
var KINDS = {
  job: { icon: "hub", name: "Job orchestrator" },
  orch: { icon: "hub", name: "Orchestrator" },
  worker: { icon: "session", name: "Worker" },
  mine: { icon: "session", name: "Worker, with you" },
  ask: { icon: "ask", name: "Question" },
  poll: { icon: "sync", name: "Incoming check" }
};
var RESULTS = {
  done: { icon: "complete", name: "Completed" },
  partial: { icon: "partial", name: "Partial" },
  failed: { icon: "cancel", name: "Failed" },
  abandoned: { icon: "cancel", name: "Abandoned" }
};
var Overdue = ({ store, box }) => /* @__PURE__ */ jsx2(
  Slot,
  {
    className: "ps-mail",
    of: box,
    make: () => mailboxControls(store.ctx, box, () => void store.load())
  }
);
function Orchestrator({ store }) {
  const { data, ctx, host } = store;
  const [made] = useState(() => ({
    start: createStartOrchestrator({ api: ctx.api }),
    replace: createReplaceOrchestrator({ api: ctx.api, label: "Replace" })
  }));
  if (!data) return null;
  const { live, starting } = orchestratorOf(data);
  made.replace.update(live?.id ?? null);
  if (!live) {
    const lost = data.leases.some((s) => s.lease === "orchestrator");
    return /* @__PURE__ */ jsxs(
      "section",
      {
        className: "ps-orch",
        "data-off": starting ? void 0 : "",
        "aria-label": "Orchestrator",
        children: [
          /* @__PURE__ */ jsx2("span", { className: "ps-hub", children: /* @__PURE__ */ jsx2(Icon, { name: "hub" }) }),
          /* @__PURE__ */ jsxs("div", { className: "ps-orch-text", children: [
            /* @__PURE__ */ jsx2("h2", { children: starting ? "The orchestrator is starting" : lost ? "The orchestrator has stopped" : "No orchestrator is running" }),
            /* @__PURE__ */ jsx2("p", { children: "New items wait in To triage, and finished work is not picked up." })
          ] }),
          !starting && /* @__PURE__ */ jsx2(Slot, { of: "start", make: () => made.start.el })
        ]
      }
    );
  }
  const box = overdueBox(live, data.needs);
  const unread = live.unacked === 0 ? "Has read all its messages." : `${live.unacked} unread ${live.unacked === 1 ? "message" : "messages"}.`;
  return /* @__PURE__ */ jsxs("section", { className: "ps-orch", "aria-label": "Orchestrator", children: [
    /* @__PURE__ */ jsx2("span", { className: "ps-hub", children: /* @__PURE__ */ jsx2(Icon, { name: "hub" }) }),
    /* @__PURE__ */ jsxs("div", { className: "ps-orch-text", children: [
      /* @__PURE__ */ jsx2("h2", { children: "Orchestrator" }),
      /* @__PURE__ */ jsxs("p", { children: [
        "Running for ",
        spanText(Date.now() - Date.parse(live.started)),
        ".",
        " ",
        unread
      ] }),
      box && /* @__PURE__ */ jsxs("div", { className: "ps-overdue", children: [
        overdueText2(data.overdueAfter),
        " ",
        /* @__PURE__ */ jsx2(Overdue, { store, box })
      ] })
    ] }),
    /* @__PURE__ */ jsx2(Slot, { className: "ps-replace", of: "replace", make: () => made.replace.el }),
    /* @__PURE__ */ jsxs(
      "button",
      {
        type: "button",
        className: "ps-button ps-main",
        onClick: () => void openSession(ctx, live.id, "The orchestrator"),
        children: [
          /* @__PURE__ */ jsx2(Icon, { name: "view", size: 16 }),
          openLabel(host)
        ]
      }
    )
  ] });
}
async function end(store, rows) {
  let ended = 0;
  for (const { session } of rows) {
    if (!session) continue;
    const done = await store.ctx.run(
      "session.release",
      { session: session.id, children: "keep" },
      { thing: "The session" }
    );
    if (done !== void 0) ended++;
  }
  await store.load();
  return ended;
}
var endedText = (n) => n === 1 ? "Question ended. Its answer stays on the card." : `${n} questions ended. Their answers stay on the cards.`;
function Details({ row, store }) {
  const [sure, setSure] = useState(false);
  const { ctx } = store;
  const { session, run, card, question } = row;
  const ref = card ? cardRef(card) : null;
  const above = row.why ?? store.line(row);
  const text = [
    store.line(row),
    store.brief(row),
    run?.ended ? "" : store.status(row)
  ].filter((t, i, all) => t && t !== above && all.indexOf(t) === i);
  const took = run?.started && run.ended ? `, took ${spanText(Date.parse(run.ended) - Date.parse(run.started))}` : "";
  const facts = [
    ["Job", ref && (ref.ref ? ref.text : row.job ?? ref.text)],
    ["Run", run && `${run.run}${took}`],
    ["Model", session?.model],
    ["Folder", session?.cwd, "ps-mono"],
    ["Session", session && shortId(session.id), "ps-mono"]
  ];
  const release = async () => {
    if (await end(store, [row]) === 0) return;
    showToast(
      row.kind === "ask" ? endedText(1) : "Session ended. Its worktree is kept."
    );
  };
  return /* @__PURE__ */ jsxs("div", { className: "ps-details", children: [
    /* @__PURE__ */ jsx2("div", { className: "ps-text", children: text.map((t) => /* @__PURE__ */ jsx2("p", { children: t }, t)) }),
    /* @__PURE__ */ jsx2("dl", { children: facts.map(
      ([name, value, className]) => value && /* @__PURE__ */ jsxs("div", { children: [
        /* @__PURE__ */ jsx2("dt", { children: name }),
        /* @__PURE__ */ jsx2("dd", { className, children: value })
      ] }, name)
    ) }),
    /* @__PURE__ */ jsxs("div", { className: "ps-actions", children: [
      question && /* @__PURE__ */ jsx2(
        "button",
        {
          type: "button",
          className: "ps-button ps-main",
          onClick: () => void replyTo(ctx, question),
          children: "Reply"
        }
      ),
      row.job && /* @__PURE__ */ jsx2("a", { className: "ps-button", href: `#/card/job:${row.job}`, children: "Open the card" }),
      run && /* @__PURE__ */ jsx2(
        "button",
        {
          type: "button",
          className: "ps-button",
          onClick: () => void openDocument(store, row, "brief"),
          children: "Read the brief"
        }
      ),
      session && canRelease(session) && (row.kind === "ask" ? /* @__PURE__ */ jsx2(
        "button",
        {
          type: "button",
          className: "ps-button",
          "data-px-write": "",
          onClick: () => void release(),
          children: "End question"
        }
      ) : sure ? /* @__PURE__ */ jsxs(Fragment, { children: [
        /* @__PURE__ */ jsx2(
          "button",
          {
            type: "button",
            className: "ps-button ps-bad",
            "data-px-write": "",
            onClick: () => void release(),
            children: "Yes, end it"
          }
        ),
        /* @__PURE__ */ jsx2(
          "button",
          {
            type: "button",
            className: "ps-button",
            onClick: () => setSure(false),
            children: "Keep it"
          }
        ),
        /* @__PURE__ */ jsxs("span", { className: "ps-note", children: [
          "Its worktree is kept.",
          run?.status === "running" && " Its run has no report yet, so it will count as abandoned."
        ] })
      ] }) : /* @__PURE__ */ jsx2(
        "button",
        {
          type: "button",
          className: "ps-button",
          onClick: () => setSure(true),
          children: "End session"
        }
      ))
    ] })
  ] });
}
async function openDocument(store, row, part) {
  if (!row.run) return;
  const run = await store.ctx.run(
    "run.show",
    { job: row.run.job, run: row.run.run },
    { read: true, thing: "The run" }
  );
  if (!run) return;
  const text = part === "brief" ? run.brief : run.report?.body ?? "No report yet.";
  openDialog({
    title: `${row.title}: ${part}`,
    className: "ps-document",
    content: [h("div", { class: "ps-prose" }, renderMarkdown(text))]
  });
}
function SessionRow(props) {
  const { row, group, store } = props;
  const [open, setOpen] = useState(false);
  const { session, run } = row;
  const line = store.line(row);
  const { icon, name } = KINDS[row.kind];
  const result = group === "done" && run ? RESULTS[run.status] : null;
  const reaches = session && session.state !== "lost" && group !== "done";
  return /* @__PURE__ */ jsxs(
    "li",
    {
      className: "ps-session",
      "data-testid": "session-row",
      "data-session": session?.id,
      "data-kid": row.kid ? "" : void 0,
      children: [
        /* @__PURE__ */ jsxs(
          "div",
          {
            className: "ps-row",
            onClick: (e) => {
              if (!e.target.closest("a, .ps-row-action, .ps-mail")) {
                setOpen(!open);
              }
            },
            children: [
              /* @__PURE__ */ jsxs("button", { type: "button", className: "ps-what", "aria-expanded": open, children: [
                /* @__PURE__ */ jsx2("b", { children: row.title }),
                /* @__PURE__ */ jsx2("span", { className: row.why ? "ps-why" : void 0, children: row.why ?? line })
              ] }),
              result ? /* @__PURE__ */ jsxs("span", { className: "ps-kind ps-result", "data-result": run?.status, children: [
                /* @__PURE__ */ jsx2(Icon, { name: result.icon, size: 17 }),
                result.name
              ] }) : /* @__PURE__ */ jsxs("span", { className: "ps-kind", children: [
                /* @__PURE__ */ jsx2(Icon, { name: icon, size: 17 }),
                session?.state === "superseded" ? "Replaced" : name
              ] }),
              /* @__PURE__ */ jsx2("span", { className: "ps-age", children: ageText(row.at, Date.now()) }),
              /* @__PURE__ */ jsxs("span", { className: "ps-row-action", children: [
                row.overdue && /* @__PURE__ */ jsx2(Overdue, { store, box: row.overdue }),
                reaches ? /* @__PURE__ */ jsxs(
                  "button",
                  {
                    type: "button",
                    className: "ps-button",
                    "data-testid": "go-to-session",
                    onClick: () => void openSession(store.ctx, session.id, row.title),
                    children: [
                      /* @__PURE__ */ jsx2(Icon, { name: "view", size: 16 }),
                      openLabel(store.host)
                    ]
                  }
                ) : session?.state === "lost" ? /* @__PURE__ */ jsx2(
                  "button",
                  {
                    type: "button",
                    className: "ps-button",
                    title: "Ask the orchestrator to start this work again",
                    onClick: () => store.ctx.chatAbout(
                      `The session working on ${row.job ?? row.title}${run ? ` (run ${run.run})` : ""} stopped without a report. Please check what it finished and start it again.`
                    ),
                    children: "Start again"
                  }
                ) : run ? /* @__PURE__ */ jsx2(
                  "button",
                  {
                    type: "button",
                    className: "ps-button",
                    onClick: () => void openDocument(store, row, "report"),
                    children: "Read report"
                  }
                ) : null
              ] })
            ]
          }
        ),
        open && /* @__PURE__ */ jsx2(Details, { row, store })
      ]
    }
  );
}
function Group(props) {
  const { id, title, store } = props;
  const rows = store.rows[id];
  const open = store.isOpen(id);
  const shown = id === "done" ? rows.slice(0, store.shown) : rows;
  if (rows.length === 0 && id !== "work") return null;
  return /* @__PURE__ */ jsxs("section", { className: "ps-group", "data-group": id, "aria-label": title, children: [
    /* @__PURE__ */ jsxs(
      "header",
      {
        className: "ps-head",
        onClick: (e) => {
          if (!e.target.closest(".ps-button")) store.toggle(id);
        },
        children: [
          /* @__PURE__ */ jsxs("button", { type: "button", className: "ps-toggle", "aria-expanded": open, children: [
            /* @__PURE__ */ jsx2(Icon, { name: open ? "open" : "closed", size: 17 }),
            title,
            rows.length > 0 && /* @__PURE__ */ jsx2("span", { className: "ps-count", children: rows.length })
          ] }),
          id === "ask" && /* @__PURE__ */ jsx2(
            "button",
            {
              type: "button",
              className: "ps-button",
              "data-px-write": "",
              onClick: async () => {
                const n = await end(store, rows);
                if (n > 0) showToast(endedText(n));
              },
              children: "End all"
            }
          )
        ]
      }
    ),
    open && (rows.length === 0 ? /* @__PURE__ */ jsx2("p", { className: "ps-none", children: "No agents are working." }) : /* @__PURE__ */ jsxs(Fragment, { children: [
      /* @__PURE__ */ jsx2("ul", { role: "list", children: shown.map((row) => /* @__PURE__ */ jsx2(SessionRow, { row, group: id, store }, row.key)) }),
      shown.length < rows.length && /* @__PURE__ */ jsxs(
        "button",
        {
          type: "button",
          className: "ps-button ps-older",
          onClick: () => store.showOlder(),
          children: [
            "Show older (",
            rows.length - shown.length,
            ")"
          ]
        }
      )
    ] }))
  ] });
}
function Sessions({ store }) {
  useSyncExternalStore(store.subscribe, store.version);
  const { phase, error, job, data } = store;
  return /* @__PURE__ */ jsxs("section", { className: "ps", "aria-label": "Sessions", "data-state": phase, children: [
    /* @__PURE__ */ jsx2("h1", { className: "px-sr", children: "Sessions" }),
    phase === "loading" && /* @__PURE__ */ jsxs(Fragment, { children: [
      /* @__PURE__ */ jsx2("span", { className: "px-sr", children: "Loading" }),
      /* @__PURE__ */ jsx2("div", { className: "px-skeleton", "aria-hidden": "true" }),
      /* @__PURE__ */ jsx2("div", { className: "px-skeleton", "aria-hidden": "true" }),
      /* @__PURE__ */ jsx2("div", { className: "px-skeleton", "aria-hidden": "true" })
    ] }),
    phase === "error" && /* @__PURE__ */ jsxs(Fragment, { children: [
      /* @__PURE__ */ jsx2("p", { className: "px-error-message", children: error?.message }),
      error?.code && /* @__PURE__ */ jsx2("p", { className: "px-error-code", children: /* @__PURE__ */ jsx2("code", { children: error.code }) }),
      /* @__PURE__ */ jsx2("button", { type: "button", onClick: () => store.retry(), children: "Try again" })
    ] }),
    phase === "ready" && /* @__PURE__ */ jsxs(Fragment, { children: [
      store.disabled.map((id) => /* @__PURE__ */ jsxs("p", { className: "ps-disabled", role: "status", children: [
        "Host plugin ",
        id,
        " is disabled. See Settings > Plugins."
      ] }, id)),
      /* @__PURE__ */ jsx2(Orchestrator, { store }),
      job && /* @__PURE__ */ jsxs("p", { className: "ps-filter", children: [
        "Only sessions of ",
        /* @__PURE__ */ jsx2("b", { children: data?.cards.get(job)?.title ?? job }),
        /* @__PURE__ */ jsx2(
          "button",
          {
            type: "button",
            className: "ps-button",
            onClick: () => store.showAllJobs(),
            children: "Show all"
          }
        )
      ] }),
      GROUPS.map((g) => /* @__PURE__ */ jsx2(Group, { ...g, store }, g.id))
    ] })
  ] });
}
function mount(el, query, ctx) {
  const store = new SessionsStore(ctx, query);
  const root = createRoot(el);
  root.render(/* @__PURE__ */ jsx2(Sessions, { store }));
  const stop = ctx.onBoard(store.onBoard);
  const clock = setInterval(() => store.changed(), 6e4);
  void store.load();
  return {
    refetch: () => void store.load(),
    events: store.onEvents.bind(store),
    unmount: () => {
      clearInterval(clock);
      stop();
      root.unmount();
    }
  };
}
export {
  mount
};

// What the Sessions screen shows, worked out from the server's lists: who
// needs the user, who is working, open questions and finished runs.

import type { Message } from "../../../plexus/src/dashboard/shell/assets/chat/chat-data.js";
import { overdueText } from "../../../plexus/src/dashboard/shell/assets/sessions-data.js";
import type { Card } from "../board/store.ts";

export type Session = {
  id: string;
  role: string;
  job: string | null;
  run: string | null;
  name: string;
  host: string;
  cwd: string | null;
  model: string | null;
  state: string;
  parent: string | null;
  done_at: string | null;
  started: string;
  lease: string | null;
  unacked: number;
  delivery_overdue: boolean;
};

export type Run = {
  job: string;
  run: string;
  status: string;
  tier: string;
  mode: string;
  session: string | null;
  created: string;
  started: string | null;
  ended: string | null;
};

type Needs = { kind: string; id: string | null; text: string };

export type JobCard = Card & {
  status_line?: string;
  next_line?: string;
};

export type Data = {
  sessions: Session[];
  leases: Session[];
  runs: Run[];
  cards: Map<string, JobCard>;
  needs: Needs[];
  messages: Map<string, Message>;
  overdueAfter: string;
};

export type GroupId = "need" | "work" | "ask" | "done";
export type Kind = "job" | "worker" | "mine" | "ask" | "poll" | "orch";
export type Row = {
  key: string;
  kind: Kind;
  title: string;
  card: JobCard | null;
  job: string | null;
  session: Session | null;
  run: Run | null;
  /** Why it needs the user. */
  why: string | null;
  question: Message | null;
  /** The mailbox with a message nobody has read in time. */
  overdue: string | null;
  /** Started by the job orchestrator above it. */
  kid: boolean;
  /** When it started, or ended for a finished run. */
  at: string;
};

export const GROUPS: { id: GroupId; title: string }[] = [
  { id: "need", title: "Needs you" },
  { id: "work", title: "Working" },
  { id: "ask", title: "Open questions" },
  { id: "done", title: "Finished" },
];

const ENDED_RUNS = new Set(["done", "partial", "failed", "abandoned"]);
const isOpen = (s: Session) => s.state === "live" || s.state === "starting";
const newest = (a: Row, b: Row) => Date.parse(b.at) - Date.parse(a.at);

/** A line of Markdown as plain text. */
const plain = (line: string) =>
  line
    .replace(/^\s*(?:[-*+]|\d+\.|>)\s+/, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|`)/g, "")
    .trim();

/** The first paragraph of prose, in the section `heading` when there is one. */
export function firstLine(text: string, heading?: string): string {
  const lines = text.split(/\r?\n/);
  const at = heading
    ? lines.findIndex((l) =>
        new RegExp(`^#+\\s+${heading}\\s*$`, "i").test(l.trim()),
      )
    : -1;
  const out: string[] = [];
  for (const line of lines.slice(at + 1)) {
    const done = !line.trim() || /^\s*(#|```|---|\|)/.test(line);
    if (done && out.length > 0) break;
    if (!done) out.push(plain(line));
  }
  return out.join(" ").slice(0, 300);
}

/** The orchestrator's session: its live holder, else one starting. */
export function orchestratorOf(data: Data) {
  const live = data.leases.find(
    (s) => s.lease === "orchestrator" && s.state === "live",
  );
  const starting = data.sessions.find(
    (s) => s.role === "orchestrator" && s.state === "starting",
  );
  return { live: live ?? null, starting: live ? null : (starting ?? null) };
}

/** The box of the session's overdue message, or null. */
export function overdueBox(s: Session, needs: Needs[]): string | null {
  if (!s.delivery_overdue) return null;
  const own = `session:${s.id}`;
  const boxes = s.lease ? [own, `role:${s.lease}`] : [own];
  return (
    needs.find(
      (n) => n.kind === "failed_delivery" && n.id && boxes.includes(n.id),
    )?.id ?? own
  );
}

/** The question or permission each session waits on the user for. */
function askers(data: Data) {
  const out = new Map<string, { why: string; question: Message | null }>();
  for (const need of data.needs) {
    if (need.kind !== "question" && need.kind !== "permission") continue;
    const m = need.id ? data.messages.get(need.id) : undefined;
    if (!m) continue;
    // An orchestrator can pass on what one of its workers waits for.
    // biome-ignore lint/suspicious/noExplicitAny: `data` differs by kind
    const about = (m as any).data?.about?.session;
    const from = m.from.startsWith("session:") ? m.from.slice(8) : null;
    const session = need.kind === "permission" ? (about ?? from) : from;
    if (!session) continue;
    const text = m.subject || firstLine(m.body) || need.text;
    out.set(
      session,
      need.kind === "question"
        ? { why: `Asks you: ${text}`, question: m }
        : { why: "Needs your permission", question: null },
    );
  }
  return out;
}

function kindOf(s: Session, run: Run | null): Kind {
  if (s.role === "job_orchestrator") return "job";
  if (s.role === "orchestrator") return "orch";
  if (s.role === "quick") return "ask";
  if (s.role === "poll") return "poll";
  return run && run.mode !== "standard" ? "mine" : "worker";
}

/** The rows of each group, in the order they are shown. */
export function sessionRows(data: Data): Record<GroupId, Row[]> {
  const out: Record<GroupId, Row[]> = { need: [], work: [], ask: [], done: [] };
  const runs = new Map(data.runs.map((r) => [`${r.job}/${r.run}`, r]));
  const sessions = new Map(data.sessions.map((s) => [s.id, s]));
  const asking = askers(data);
  const orchestrator = orchestratorOf(data);
  const base = (job: string | null, fallback: string) => {
    const card = job ? (data.cards.get(job) ?? null) : null;
    return { job, card, title: card?.title ?? job ?? fallback };
  };

  for (const s of data.sessions) {
    if (s.id === (orchestrator.live ?? orchestrator.starting)?.id) continue;
    const run = runs.get(`${s.job}/${s.run}`) ?? null;
    // A run with a report is listed as finished, with its session.
    if (run && ENDED_RUNS.has(run.status)) continue;
    const row: Row = {
      key: s.id,
      kind: kindOf(s, run),
      ...base(s.job, s.name),
      session: s,
      run,
      why: null,
      question: null,
      overdue: isOpen(s) ? overdueBox(s, data.needs) : null,
      kid: false,
      at: s.started,
    };
    if (s.state === "superseded") {
      out.done.push(row);
    } else if (s.state === "lost") {
      // A lost orchestrator is told in its own panel.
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
    const session = run.session ? (sessions.get(run.session) ?? null) : null;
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
      at: run.ended ?? run.created,
    });
  }

  for (const rows of Object.values(out)) rows.sort(newest);
  out.work = underTheirs(out.work);
  return out;
}

/** Puts each worker under the job orchestrator that looks after it. */
function underTheirs(rows: Row[]): Row[] {
  const heads = rows.filter((r) => r.kind === "job");
  const headOf = (r: Row) =>
    r.kind === "job"
      ? undefined
      : (heads.find((h) => h.session?.id === r.session?.parent) ??
        heads.find((h) => h.job !== null && h.job === r.job));
  return rows
    .filter((r) => !headOf(r))
    .flatMap((r) => [
      r,
      ...rows
        .filter((k) => headOf(k) === r)
        .map((k) => Object.assign(k, { kid: true })),
    ]);
}

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

/** `12m`, `3h` or `2d`. */
export function ageText(iso: string, nowMs: number): string {
  const min = Math.max(0, Math.floor((nowMs - Date.parse(iso)) / 60_000));
  if (min < 1) return "now";
  if (min < 60) return `${min}m`;
  const hours = Math.floor(min / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** `18 min`, `5 hours` or `2 days`. */
export function spanText(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 1) return "less than a minute";
  if (min < 60) return `${min} min`;
  const hours = Math.floor(min / 60);
  return hours < 24
    ? plural(hours, "hour")
    : plural(Math.floor(hours / 24), "day");
}

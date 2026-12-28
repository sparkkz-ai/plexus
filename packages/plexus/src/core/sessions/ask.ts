// Questions about a job: who can answer one, sending it, and the user's
// conversation about the job. `session.ask` always starts a quick session;
// `job.ask` asks whoever knows most and falls back to one.

import {
  type JobsDeps,
  loadJob,
  orchestratorJobOf,
  timezoneOf,
} from "../records/jobs.js";
import { liveHolder } from "../records/leases.js";
import { CommandError } from "../registry/errors.js";
import type { Handler, HandlerContext } from "../server/handlers.js";
import { isoWithOffset } from "../time/index.js";
import {
  jobPlace,
  pluginError,
  runOf,
  type SessionsDeps,
  sessionStart,
} from "./commands.js";
import { repoFolders } from "./repo-folders.ts";

export const ASK_COMMANDS = Object.freeze([
  "session.ask",
  "job.ask",
  "job.conversation",
]);

type To = "worker" | "job_orchestrator" | "orchestrator" | "quick";
type Target = { to: To; session: string | null; name: string | null };
type SessionRow = {
  id: string;
  role: string;
  run: string | null;
  name: string;
  host: string;
  host_ref: string | null;
  state: string;
};
type MessageRow = {
  id: string;
  mailbox: string;
  kind: string;
  body: string;
  reply_to: string | null;
  created_at: number;
  resolved_at: number | null;
};

/** The most of a card's Summary a quick session starts with. */
const SUMMARY_MAX = 4000;
/** The questions `job.conversation` goes back. */
const QUESTIONS_SHOWN = 50;

/** What marks a request as part of a job's conversation. */
const subjectOf = (job: string) => `ask:${job}`;

/** Host answers to `send` that mean the session can no longer be reached. */
const GONE = new Set(["not_found", "unsupported"]);

const jobsDeps = (deps: SessionsDeps) => deps as unknown as JobsDeps;

/** How a quick session, which has no mailbox, answers on the dashboard. */
const replyNote = (message: string, job: string) =>
  `When you have answered here, send the user the same answer in a few lines, for the dashboard: \`plexus mail send user --kind answer --reply-to ${message} --job ${job} --body "<answer>"\`.`;

/**
 * Keeps a question to a quick session as a message. The session has it
 * already, so the box counts as read and nothing wakes it.
 */
async function record(
  ctx: HandlerContext,
  question: { id: string; job: string; session: string; body: string },
) {
  const box = `session:${question.session}`;
  await ctx.write({
    job: question.job,
    rows(tx) {
      const seq = tx.db
        .prepare(
          `INSERT INTO messages (id, mailbox, kind, from_actor, job, subject, body, data, created_at)
           VALUES (?, ?, 'request', 'user', ?, ?, ?, '{}', ?)`,
        )
        .run(
          question.id,
          box,
          question.job,
          subjectOf(question.job),
          question.body,
          tx.nowMs,
        ).lastInsertRowid;
      tx.db
        .prepare(
          `INSERT INTO acks (mailbox, acked_seq, acked_at, acked_by) VALUES (?, ?, ?, 'server')
           ON CONFLICT (mailbox) DO UPDATE SET acked_seq = excluded.acked_seq,
             acked_at = excluded.acked_at, acked_by = excluded.acked_by`,
        )
        .run(box, seq, tx.nowMs);
      return {
        events: [
          {
            type: "message.created",
            actor: ctx.actor as string,
            job: question.job,
            data: { message_id: question.id, mailbox: box, kind: "request" },
          },
        ],
      };
    },
  });
}

/**
 * Starts a quick session about a job. Its first message holds what it needs
 * to answer, so it runs no Plexus command first. The user's own question is
 * also kept as a message; an agent's is not.
 */
async function startQuick(
  deps: SessionsDeps,
  args: Record<string, any>,
  ctx: HandlerContext,
) {
  const job = await loadJob(jobsDeps(deps), await jobPlace(deps, args.job));
  if (!job) {
    throw new CommandError("not_found", `Job ${args.job} does not exist.`);
  }
  const repos = await repoFolders(jobsDeps(deps), job.id);
  const summary = (
    job.doc.sections.find((s) => s.name === "Summary")?.body ?? ""
  ).trim();
  const message = ctx.caller.session ? null : deps.ids();
  const started = (await sessionStart(deps)(
    {
      role: "quick",
      job: job.id,
      name: `${job.id}-ask`,
      ...(args.tier ? { tier: args.tier } : {}),
      ...(args.options ? { options: args.options } : {}),
      values: {
        title: job.front.title,
        status: job.front.status,
        repos:
          repos.length > 0
            ? repos.map((r) => `\`${r}\``).join(", then ")
            : "Plexus knows no repository folder for this job; ask the user if you need one.",
        summary:
          summary.length > SUMMARY_MAX
            ? `${summary.slice(0, SUMMARY_MAX)}…`
            : summary || "(none yet)",
        reply: message
          ? `- ${replyNote(message, job.id)}`
          : "- Answer in this session only.",
        question: args.question,
      },
    },
    ctx,
  )) as Record<string, any>;
  if (message) {
    await record(ctx, {
      id: message,
      job: job.id,
      session: started.session.id,
      body: args.question,
    });
  }
  return { started, message };
}

/** A live session's row, or undefined. */
const liveRow = (deps: SessionsDeps, id: string) =>
  deps.state.db
    .prepare("SELECT * FROM sessions WHERE id = ? AND state = 'live'")
    .get(id) as SessionRow | undefined;

/** The job's live sessions of a role, the latest first. */
const liveOf = (deps: SessionsDeps, job: string, role: string) =>
  deps.state.db
    .prepare(
      `SELECT * FROM sessions WHERE job = ? AND role = ? AND state = 'live'
       ORDER BY created_at DESC, id DESC`,
    )
    .all(job, role) as SessionRow[];

/** The live worker the user talks to: that of an interactive or yolo run. */
async function talkingWorker(deps: SessionsDeps, job: string) {
  for (const row of liveOf(deps, job, "worker")) {
    if (!row.run) continue;
    const run = await runOf(deps, job, row.run).catch(() => null);
    const mode = run?.record.mode;
    if (mode === "interactive" || mode === "yolo") return row;
  }
  return undefined;
}

/** Who can be asked about a job now, the best placed first. */
async function targetsOf(deps: SessionsDeps, job: string): Promise<Target[]> {
  const { db } = deps.state;
  const holder = (key: string) => {
    const id = liveHolder(db, key);
    return id ? liveRow(deps, id) : undefined;
  };
  const project = await orchestratorJobOf(jobsDeps(deps), job);
  const found: [To, SessionRow | undefined][] = [
    ["worker", await talkingWorker(deps, job)],
    ["job_orchestrator", holder(`job_orchestrator:${project}`)],
    ["orchestrator", holder("orchestrator")],
  ];
  const quick = liveOf(deps, job, "quick")[0];
  return [
    ...found.flatMap(([to, row]) =>
      row ? [{ to, session: row.id, name: row.name }] : [],
    ),
    { to: "quick", session: quick?.id ?? null, name: quick?.name ?? null },
  ];
}

/** Sends a quick session its next question; false when it is gone. */
async function followUp(
  deps: SessionsDeps,
  ctx: HandlerContext,
  session: string,
  message: string,
  job: string,
  body: string,
): Promise<boolean> {
  const row = liveRow(deps, session);
  if (!row) return false;
  const sent = await deps.plugins
    .call(row.host, "send", {
      ref: JSON.parse(row.host_ref ?? "{}"),
      text: `${body}\n\n(${replyNote(message, job)})`,
    })
    .catch((err) => ({ ok: false, code: "unavailable", reason: String(err) }));
  if (sent?.ok !== true) {
    if (GONE.has(String(sent?.code))) return false;
    throw pluginError(row.host, "send", sent ?? {});
  }
  await record(ctx, { id: message, job, session, body });
  return true;
}

function jobAsk(deps: SessionsDeps): Handler {
  return async (args, ctx) => {
    await jobPlace(deps, args.id);
    const { id: job, question } = args;
    const targets = await targetsOf(deps, job);
    const target = args.to ? targets.find((t) => t.to === args.to) : targets[0];
    if (!target) {
      throw new CommandError(
        "conflict",
        `No live ${args.to} can answer about ${job}.`,
      );
    }
    const { to, session } = target;
    const asked = { to, session, started: false, instructions: null };
    if (to !== "quick") {
      if (!deps.sendMail) {
        throw new CommandError("unavailable", "Mail is not available.");
      }
      const project = await orchestratorJobOf(jobsDeps(deps), job);
      const box = {
        worker: `session:${session}`,
        job_orchestrator: `role:job_orchestrator:${project}`,
        orchestrator: "role:orchestrator",
      }[to];
      const sent = (await deps.sendMail(
        {
          to: box,
          kind: "request",
          subject: subjectOf(job),
          body: question,
          job,
        },
        ctx,
      )) as { id: string };
      return { message: sent.id, ...asked };
    }
    if (session) {
      const message = deps.ids();
      if (await followUp(deps, ctx, session, message, job, question)) {
        return { message, ...asked };
      }
    }
    const { started, message } = await startQuick(deps, { job, question }, ctx);
    return {
      message,
      to,
      session: started.session.id,
      started: true,
      instructions: started.instructions,
      ...(started.link ? { link: started.link } : {}),
    };
  };
}

/** Who a question's mailbox belongs to. */
function askedOf(deps: SessionsDeps, box: string) {
  if (box === "role:orchestrator") {
    return { to: "orchestrator" as To, session: null, open: true };
  }
  if (box.startsWith("role:")) {
    return { to: "job_orchestrator" as To, session: null, open: true };
  }
  const id = box.slice("session:".length);
  const row = deps.state.db
    .prepare("SELECT role, state FROM sessions WHERE id = ?")
    .get(id) as Pick<SessionRow, "role" | "state"> | undefined;
  return {
    to: (row?.role === "quick" ? "quick" : "worker") as To,
    session: id,
    open: row?.state === "live" || row?.state === "starting",
  };
}

function jobConversation(deps: SessionsDeps): Handler {
  return async (args) => {
    await jobPlace(deps, args.id);
    const { db } = deps.state;
    const timezone = timezoneOf(jobsDeps(deps));
    const questions = db
      .prepare(
        `SELECT * FROM messages WHERE job = ? AND kind = 'request' AND from_actor = 'user' AND subject = ?
         ORDER BY seq DESC LIMIT ?`,
      )
      .all(
        args.id,
        subjectOf(args.id),
        QUESTIONS_SHOWN,
      ) as unknown as MessageRow[];
    const answers = db.prepare(
      `SELECT * FROM messages WHERE reply_to = ? AND mailbox = 'user' AND kind = 'answer' ORDER BY seq`,
    );
    const items = questions.reverse().flatMap((q) => {
      const { to, session, open } = askedOf(deps, q.mailbox);
      const item = (m: MessageRow, state: string | null) => ({
        id: m.id,
        question: m === q ? null : q.id,
        to,
        session,
        body: m.body,
        created: isoWithOffset(Number(m.created_at), timezone),
        state,
      });
      const waiting = open ? "waiting" : "closed";
      return [
        item(q, q.resolved_at === null ? waiting : "answered"),
        ...(answers.all(q.id) as unknown as MessageRow[]).map((a) =>
          item(a, null),
        ),
      ];
    });
    // Answers in the order they came, so a late one follows the questions
    // asked since.
    items.sort((a, b) => a.created.localeCompare(b.created));
    return { targets: await targetsOf(deps, args.id), items };
  };
}

export function createAskCommands(deps: SessionsDeps): Record<string, Handler> {
  return {
    "session.ask": async (args, ctx) =>
      (await startQuick(deps, args, ctx)).started,
    "job.ask": jobAsk(deps),
    "job.conversation": jobConversation(deps),
  };
}

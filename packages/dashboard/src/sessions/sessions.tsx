// The Sessions screen: the orchestrator, then the agents that need the user,
// are working, answered a question or have finished.

import { type MouseEvent, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { replyTo } from "../../../plexus/src/dashboard/shell/assets/attention.js";
import {
  openLabel,
  openSession,
} from "../../../plexus/src/dashboard/shell/assets/board/focus.js";
import { cardRef } from "../../../plexus/src/dashboard/shell/assets/card/refs.js";
import { renderMarkdown } from "../../../plexus/src/dashboard/shell/assets/chat/markdown.js";
import { createReplaceOrchestrator } from "../../../plexus/src/dashboard/shell/assets/chat/replace-orchestrator.js";
import { createStartOrchestrator } from "../../../plexus/src/dashboard/shell/assets/chat/start-orchestrator.js";
import { openDialog } from "../../../plexus/src/dashboard/shell/assets/dialog.js";
import { h, shortId } from "../../../plexus/src/dashboard/shell/assets/dom.js";
import { mailboxControls } from "../../../plexus/src/dashboard/shell/assets/mailbox.js";
import {
  canRelease,
  overdueText,
} from "../../../plexus/src/dashboard/shell/assets/sessions-data.js";
import { showToast } from "../../../plexus/src/dashboard/shell/assets/toasts.js";
import { Icon, Slot } from "../board/parts.tsx";
import type { ViewContext } from "../types.ts";
import {
  ageText,
  GROUPS,
  type GroupId,
  type Kind,
  orchestratorOf,
  overdueBox,
  type Row,
  spanText,
} from "./model.ts";
import { SessionsStore } from "./store.ts";
import "./sessions.css";

const KINDS: Record<
  Kind,
  { icon: Parameters<typeof Icon>[0]["name"]; name: string }
> = {
  job: { icon: "hub", name: "Job orchestrator" },
  orch: { icon: "hub", name: "Orchestrator" },
  worker: { icon: "session", name: "Worker" },
  mine: { icon: "session", name: "Worker, with you" },
  ask: { icon: "ask", name: "Question" },
  poll: { icon: "sync", name: "Incoming check" },
};

const RESULTS: Record<
  string,
  { icon: Parameters<typeof Icon>[0]["name"]; name: string }
> = {
  done: { icon: "complete", name: "Completed" },
  partial: { icon: "partial", name: "Partial" },
  failed: { icon: "cancel", name: "Failed" },
  abandoned: { icon: "cancel", name: "Abandoned" },
};

/** Read and Mark read for the box of an overdue message. */
const Overdue = ({ store, box }: { store: SessionsStore; box: string }) => (
  <Slot
    className="ps-mail"
    of={box}
    make={() => mailboxControls(store.ctx, box, () => void store.load())}
  />
);

function Orchestrator({ store }: { store: SessionsStore }) {
  const { data, ctx, host } = store;
  const [made] = useState(() => ({
    start: createStartOrchestrator({ api: ctx.api }),
    replace: createReplaceOrchestrator({ api: ctx.api, label: "Replace" }),
  }));
  if (!data) return null;
  const { live, starting } = orchestratorOf(data);
  made.replace.update(live?.id ?? null);
  if (!live) {
    const lost = data.leases.some((s) => s.lease === "orchestrator");
    return (
      <section
        className="ps-orch"
        data-off={starting ? undefined : ""}
        aria-label="Orchestrator"
      >
        <span className="ps-hub">
          <Icon name="hub" />
        </span>
        <div className="ps-orch-text">
          <h2>
            {starting
              ? "The orchestrator is starting"
              : lost
                ? "The orchestrator has stopped"
                : "No orchestrator is running"}
          </h2>
          <p>
            New items wait in To triage, and finished work is not picked up.
          </p>
        </div>
        {!starting && <Slot of="start" make={() => made.start.el} />}
      </section>
    );
  }
  const box = overdueBox(live, data.needs);
  const unread =
    live.unacked === 0
      ? "Has read all its messages."
      : `${live.unacked} unread ${live.unacked === 1 ? "message" : "messages"}.`;
  return (
    <section className="ps-orch" aria-label="Orchestrator">
      <span className="ps-hub">
        <Icon name="hub" />
      </span>
      <div className="ps-orch-text">
        <h2>Orchestrator</h2>
        <p>
          Running for {spanText(Date.now() - Date.parse(live.started))}.{" "}
          {unread}
        </p>
        {box && (
          <div className="ps-overdue">
            {overdueText(data.overdueAfter)} <Overdue store={store} box={box} />
          </div>
        )}
      </div>
      <Slot className="ps-replace" of="replace" make={() => made.replace.el} />
      <button
        type="button"
        className="ps-button ps-main"
        onClick={() => void openSession(ctx, live.id, "The orchestrator")}
      >
        <Icon name="view" size={16} />
        {openLabel(host)}
      </button>
    </section>
  );
}

/** Ends sessions one after the other; resolves to how many ended. */
async function end(store: SessionsStore, rows: Row[]): Promise<number> {
  let ended = 0;
  for (const { session } of rows) {
    if (!session) continue;
    const done = await store.ctx.run(
      "session.release",
      { session: session.id, children: "keep" },
      { thing: "The session" },
    );
    if (done !== undefined) ended++;
  }
  await store.load();
  return ended;
}

const endedText = (n: number) =>
  n === 1
    ? "Question ended. Its answer stays on the card."
    : `${n} questions ended. Their answers stay on the cards.`;

function Details({ row, store }: { row: Row; store: SessionsStore }) {
  const [sure, setSure] = useState(false);
  const { ctx } = store;
  const { session, run, card, question } = row;
  const ref = card ? cardRef(card) : null;
  // What the row above does not say already.
  const above = row.why ?? store.line(row);
  const text = [
    store.line(row),
    store.brief(row),
    run?.ended ? "" : store.status(row),
  ].filter((t, i, all) => t && t !== above && all.indexOf(t) === i);
  const took =
    run?.started && run.ended
      ? `, took ${spanText(Date.parse(run.ended) - Date.parse(run.started))}`
      : "";
  const facts: [string, string | null | undefined, string?][] = [
    ["Job", ref && (ref.ref ? ref.text : (row.job ?? ref.text))],
    ["Run", run && `${run.run}${took}`],
    ["Model", session?.model],
    ["Folder", session?.cwd, "ps-mono"],
    ["Session", session && shortId(session.id), "ps-mono"],
  ];
  const release = async () => {
    if ((await end(store, [row])) === 0) return;
    showToast(
      row.kind === "ask"
        ? endedText(1)
        : "Session ended. Its worktree is kept.",
    );
  };
  return (
    <div className="ps-details">
      <div className="ps-text">
        {text.map((t) => (
          <p key={t}>{t}</p>
        ))}
      </div>
      <dl>
        {facts.map(
          ([name, value, className]) =>
            value && (
              <div key={name}>
                <dt>{name}</dt>
                <dd className={className}>{value}</dd>
              </div>
            ),
        )}
      </dl>
      <div className="ps-actions">
        {question && (
          <button
            type="button"
            className="ps-button ps-main"
            onClick={() => void replyTo(ctx, question)}
          >
            Reply
          </button>
        )}
        {row.job && (
          <a className="ps-button" href={`#/card/job:${row.job}`}>
            Open the card
          </a>
        )}
        {run && (
          <button
            type="button"
            className="ps-button"
            onClick={() => void openDocument(store, row, "brief")}
          >
            Read the brief
          </button>
        )}
        {session &&
          canRelease(session) &&
          (row.kind === "ask" ? (
            <button
              type="button"
              className="ps-button"
              data-px-write=""
              onClick={() => void release()}
            >
              End question
            </button>
          ) : sure ? (
            <>
              <button
                type="button"
                className="ps-button ps-bad"
                data-px-write=""
                onClick={() => void release()}
              >
                Yes, end it
              </button>
              <button
                type="button"
                className="ps-button"
                onClick={() => setSure(false)}
              >
                Keep it
              </button>
              <span className="ps-note">
                Its worktree is kept.
                {run?.status === "running" &&
                  " Its run has no report yet, so it will count as abandoned."}
              </span>
            </>
          ) : (
            <button
              type="button"
              className="ps-button"
              onClick={() => setSure(true)}
            >
              End session
            </button>
          ))}
      </div>
    </div>
  );
}

/** Shows a run's brief or report. */
async function openDocument(
  store: SessionsStore,
  row: Row,
  part: "brief" | "report",
) {
  if (!row.run) return;
  const run = await store.ctx.run(
    "run.show",
    { job: row.run.job, run: row.run.run },
    { read: true, thing: "The run" },
  );
  if (!run) return;
  const text =
    part === "brief" ? run.brief : (run.report?.body ?? "No report yet.");
  openDialog({
    title: `${row.title}: ${part}`,
    className: "ps-document",
    content: [h("div", { class: "ps-prose" }, renderMarkdown(text))],
  });
}

function SessionRow(props: { row: Row; group: GroupId; store: SessionsStore }) {
  const { row, group, store } = props;
  const [open, setOpen] = useState(false);
  const { session, run } = row;
  const line = store.line(row);
  const { icon, name } = KINDS[row.kind];
  const result = group === "done" && run ? RESULTS[run.status] : null;
  const reaches = session && session.state !== "lost" && group !== "done";
  return (
    <li
      className="ps-session"
      data-testid="session-row"
      data-session={session?.id}
      data-kid={row.kid ? "" : undefined}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the button in it does the same */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: the button in it does the same */}
      <div
        className="ps-row"
        onClick={(e: MouseEvent) => {
          if (!(e.target as Element).closest("a, .ps-row-action, .ps-mail")) {
            setOpen(!open);
          }
        }}
      >
        <button type="button" className="ps-what" aria-expanded={open}>
          <b>{row.title}</b>
          <span className={row.why ? "ps-why" : undefined}>
            {row.why ?? line}
          </span>
        </button>
        {result ? (
          <span className="ps-kind ps-result" data-result={run?.status}>
            <Icon name={result.icon} size={17} />
            {result.name}
          </span>
        ) : (
          <span className="ps-kind">
            <Icon name={icon} size={17} />
            {session?.state === "superseded" ? "Replaced" : name}
          </span>
        )}
        <span className="ps-age">{ageText(row.at, Date.now())}</span>
        <span className="ps-row-action">
          {row.overdue && <Overdue store={store} box={row.overdue} />}
          {reaches ? (
            <button
              type="button"
              className="ps-button"
              data-testid="go-to-session"
              onClick={() => void openSession(store.ctx, session.id, row.title)}
            >
              <Icon name="view" size={16} />
              {openLabel(store.host)}
            </button>
          ) : session?.state === "lost" ? (
            <button
              type="button"
              className="ps-button"
              title="Ask the orchestrator to start this work again"
              onClick={() =>
                store.ctx.chatAbout(
                  `The session working on ${row.job ?? row.title}${run ? ` (run ${run.run})` : ""} stopped without a report. Please check what it finished and start it again.`,
                )
              }
            >
              Start again
            </button>
          ) : run ? (
            <button
              type="button"
              className="ps-button"
              onClick={() => void openDocument(store, row, "report")}
            >
              Read report
            </button>
          ) : null}
        </span>
      </div>
      {open && <Details row={row} store={store} />}
    </li>
  );
}

function Group(props: { id: GroupId; title: string; store: SessionsStore }) {
  const { id, title, store } = props;
  const rows = store.rows[id];
  const open = store.isOpen(id);
  const shown = id === "done" ? rows.slice(0, store.shown) : rows;
  if (rows.length === 0 && id !== "work") return null;
  return (
    <section className="ps-group" data-group={id} aria-label={title}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the button in it does the same */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: the button in it does the same */}
      <header
        className="ps-head"
        onClick={(e: MouseEvent) => {
          if (!(e.target as Element).closest(".ps-button")) store.toggle(id);
        }}
      >
        <button type="button" className="ps-toggle" aria-expanded={open}>
          <Icon name={open ? "open" : "closed"} size={17} />
          {title}
          {rows.length > 0 && <span className="ps-count">{rows.length}</span>}
        </button>
        {id === "ask" && (
          <button
            type="button"
            className="ps-button"
            data-px-write=""
            onClick={async () => {
              const n = await end(store, rows);
              if (n > 0) showToast(endedText(n));
            }}
          >
            End all
          </button>
        )}
      </header>
      {open &&
        (rows.length === 0 ? (
          <p className="ps-none">No agents are working.</p>
        ) : (
          <>
            {/* biome-ignore lint/a11y/noRedundantRoles: the list has no markers, which hides it from some screen readers */}
            <ul role="list">
              {shown.map((row) => (
                <SessionRow key={row.key} row={row} group={id} store={store} />
              ))}
            </ul>
            {shown.length < rows.length && (
              <button
                type="button"
                className="ps-button ps-older"
                onClick={() => store.showOlder()}
              >
                Show older ({rows.length - shown.length})
              </button>
            )}
          </>
        ))}
    </section>
  );
}

function Sessions({ store }: { store: SessionsStore }) {
  useSyncExternalStore(store.subscribe, store.version);
  const { phase, error, job, data } = store;
  return (
    <section className="ps" aria-label="Sessions" data-state={phase}>
      <h1 className="px-sr">Sessions</h1>
      {phase === "loading" && (
        <>
          <span className="px-sr">Loading</span>
          <div className="px-skeleton" aria-hidden="true" />
          <div className="px-skeleton" aria-hidden="true" />
          <div className="px-skeleton" aria-hidden="true" />
        </>
      )}
      {phase === "error" && (
        <>
          <p className="px-error-message">{error?.message}</p>
          {error?.code && (
            <p className="px-error-code">
              <code>{error.code}</code>
            </p>
          )}
          <button type="button" onClick={() => store.retry()}>
            Try again
          </button>
        </>
      )}
      {phase === "ready" && (
        <>
          {store.disabled.map((id) => (
            <p key={id} className="ps-disabled" role="status">
              Host plugin {id} is disabled. See Settings &gt; Plugins.
            </p>
          ))}
          <Orchestrator store={store} />
          {job && (
            <p className="ps-filter">
              Only sessions of <b>{data?.cards.get(job)?.title ?? job}</b>
              <button
                type="button"
                className="ps-button"
                onClick={() => store.showAllJobs()}
              >
                Show all
              </button>
            </p>
          )}
          {GROUPS.map((g) => (
            <Group key={g.id} {...g} store={store} />
          ))}
        </>
      )}
    </section>
  );
}

/** Draws the screen in `el` for the page shell. */
export function mount(
  el: HTMLElement,
  query: Record<string, string>,
  ctx: ViewContext,
) {
  const store = new SessionsStore(ctx, query);
  const root = createRoot(el);
  root.render(<Sessions store={store} />);
  const stop = ctx.onBoard(store.onBoard);
  // The ages on screen move on without an event.
  const clock = setInterval(() => store.changed(), 60_000);
  void store.load();
  return {
    refetch: () => void store.load(),
    events: store.onEvents.bind(store),
    unmount: () => {
      clearInterval(clock);
      stop();
      root.unmount();
    },
  };
}

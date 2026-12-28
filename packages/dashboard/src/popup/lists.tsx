// The parts of a job's popup that list what belongs to it: files, runs,
// sessions, links, outward actions, notes, reminders and a project's work.

import { type ReactNode, useRef, useState } from "react";
import {
  openLabel,
  openSession,
} from "../../../plexus/src/dashboard/shell/assets/board/focus.js";
import { showMenu } from "../../../plexus/src/dashboard/shell/assets/board/menu.js";
import { openStartRun } from "../../../plexus/src/dashboard/shell/assets/board/start-run.js";
import { ZONE_HELP } from "../../../plexus/src/dashboard/shell/assets/card/files.js";
import {
  filesInOrder,
  relatedFiles,
  runFiles,
  viewUrl,
  wholeSeconds,
} from "../../../plexus/src/dashboard/shell/assets/card/model.js";
import { shortId } from "../../../plexus/src/dashboard/shell/assets/dom.js";
import {
  modeParts,
  runModes,
} from "../../../plexus/src/dashboard/shell/assets/run-mode.js";
import {
  clockText,
  timeText,
} from "../../../plexus/src/dashboard/shell/assets/time.js";
import { Icon } from "../board/parts.tsx";
import type { ViewContext } from "../types.ts";
import {
  FileLink,
  ListPart,
  Part,
  PartButton,
  Prose,
  useFocus,
  useFold,
  useLimited,
} from "./parts.tsx";
import type {
  Job,
  JobAction,
  RefInfo,
  Reminder,
  Run,
  Session,
} from "./types.ts";

const FILES_SHOWN = 8;
const RUNS_SHOWN = 5;
const NOTES_SHOWN = 8;

export type Host = { name: string; focus: string };
type JobProps = { job: Job; ctx: ViewContext };

/** The job's files: View shows one here, Edit opens it in an editor. */
export function Files({ job }: { job: Job }) {
  const all = filesInOrder(relatedFiles(job));
  const { shown, more } = useLimited(all, FILES_SHOWN);
  return (
    <ListPart name="Files" type={job.type} count={all.length}>
      <ul className="px-files">
        {shown.map((f) => (
          <li key={f.path} className="px-file-row" data-file-row={f.path}>
            <span className="px-file-label" title={f.label}>
              {f.label}
            </span>
            {f.view && (
              <a
                className="px-file-view px-file-btn"
                href={viewUrl(f.path) ?? undefined}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`View ${f.label}`}
              >
                <Icon name="view" size={16} />
                View
              </a>
            )}
            <FileLink
              path={f.path}
              label="Edit"
              icon="edit"
              missing="Not written yet"
            />
          </li>
        ))}
      </ul>
      {more}
      <p className="px-muted px-zone-legend" data-testid="zone-legend">
        View opens the file here, in a new tab. Edit opens it in your editor.{" "}
        <span className="px-chip px-zone">server</span> {ZONE_HELP.server}
      </p>
    </ListPart>
  );
}

/** Opens a live session in its host, or offers the choice of several. */
function GoButton(props: JobProps & { live: Session[]; host: Host }) {
  const { job, ctx, live, host } = props;
  const button = useRef<HTMLButtonElement>(null);
  const go = (s: Session) =>
    void openSession(ctx, s.id, `Session ${s.name ?? s.role} of ${job.id}`);
  const choose = () => {
    const at = button.current?.getBoundingClientRect();
    if (live.length === 1 || !at) return go(live[0]);
    showMenu({
      x: at.left,
      y: at.bottom + 2,
      label: `Sessions of ${job.id}`,
      returnFocus: () => button.current,
      items: live.map((s) => ({
        label: s.name ?? s.role,
        write: false,
        run: () => go(s),
      })),
    });
  };
  return (
    <button
      ref={button}
      type="button"
      className="px-part-button"
      data-testid="go-to-session"
      title={openLabel(host)}
      onClick={choose}
    >
      <Icon name="session" size={16} />
      Go to
    </button>
  );
}

/** The sessions that have not ended, then the ended ones when asked for. */
export function Sessions(props: JobProps & { host: Host }) {
  const { job, ctx, host } = props;
  const [all, setAll] = useState(false);
  const rows = job.sessions ?? [];
  const open = rows.filter((s) => s.state !== "ended");
  const ended = rows.filter((s) => s.state === "ended");
  const modes = runModes(job.runs ?? [], job.id);
  const start = (label: string) => (
    <PartButton
      icon="add"
      title="Start a session you talk to"
      onClick={() => openStartRun(ctx, job.id, "interactive")}
    >
      {label}
    </PartButton>
  );
  const text = (s: Session) =>
    [
      s.role,
      s.run && `run ${s.run}`,
      ...modeParts(s, modes),
      s.state,
      s.host,
      s.started && `since ${clockText(s.started)}`,
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <Part
      name="Sessions"
      fold={useFold("Sessions", job.type)}
      count={open.length > 0 ? `${open.length} live` : null}
      tools={
        open.length > 0 ? (
          <GoButton job={job} ctx={ctx} live={open} host={host} />
        ) : (
          start("Start")
        )
      }
    >
      {open.length === 0 && !all && (
        <p className="px-muted">No live sessions</p>
      )}
      <ul className="px-files">
        {(all ? [...open, ...ended] : open).map((s) => (
          <li key={s.id} className="px-part-row">
            <span>{text(s)}</span>
            {s.state !== "ended" && (
              <GoButton job={job} ctx={ctx} live={[s]} host={host} />
            )}
          </li>
        ))}
      </ul>
      {open.length > 0 && (
        <p className="px-part-row">
          <span className="px-muted">Need a second session?</span>
          {start("Another")}
        </p>
      )}
      <p className="px-part-foot">
        {!all && ended.length > 0 && (
          <button
            type="button"
            className="px-more"
            onClick={() => setAll(true)}
          >
            Show ended ({ended.length})
          </button>
        )}
        <a href={`#/sessions?job=${job.id}`}>Sessions ↗</a>
      </p>
    </Part>
  );
}

const sameRef = (a: RefInfo["ref"], b: RefInfo["ref"]) =>
  a?.system === b?.system && a?.kind === b?.kind && a?.id === b?.id;

export function Links({ job, refs }: { job: Job; refs: RefInfo[] }) {
  if (job.refs.length === 0) return null;
  return (
    <ListPart name="Links" type={job.type} count={job.refs.length}>
      <ul className="px-rows">
        {job.refs.map((ref) => {
          const info = refs.find((i) => sameRef(i.ref, ref));
          return (
            <li key={`${ref.system}:${ref.kind}:${ref.id}`}>
              <span className="px-muted">{ref.kind} </span>
              {info?.url ? (
                <a href={info.url} target="_blank" rel="noopener">
                  {ref.id} ↗
                </a>
              ) : (
                <b>{ref.id}</b>
              )}
              {info?.title && ` ${info.title}`}
              {[info?.state, ref.role].filter(Boolean).map((x) => (
                <span key={x} className="px-chip">
                  {x}
                </span>
              ))}
            </li>
          );
        })}
      </ul>
    </ListPart>
  );
}

export function Outbox({ job, outbox }: { job: Job; outbox: JobAction[] }) {
  if (outbox.length === 0) return null;
  return (
    <ListPart name="Outbox" type={job.type} count={outbox.length}>
      <ul className="px-rows">
        {outbox.map((a) => (
          <li key={a.id}>
            {`${a.summary ?? `${a.integration} ${a.action}`} · ${a.state} · ${clockText(a.updated)} · ${shortId(a.id)} `}
            <a href={`#/approvals/action:${a.id}`}>Review</a>
          </li>
        ))}
      </ul>
    </ListPart>
  );
}

type FullRun = Run & {
  brief: string;
  report: { result: string; body: string } | null;
  work?: string[];
  attachments?: string[];
};

function RunRow({ job, ctx, run }: JobProps & { run: Run }) {
  const [shown, setShown] = useState<{ what: string; run: FullRun } | null>(
    null,
  );
  const folder = `jobs/${job.id}/runs/${run.run}`;
  const show = async (what: string) => {
    if (shown?.what === what) return setShown(null);
    const full = await ctx.run(
      "run.show",
      { job: job.id, run: run.run },
      { read: true },
    );
    if (full) setShown({ what, run: full });
  };
  const button = (what: string) => (
    <button
      type="button"
      aria-expanded={shown?.what === what}
      onClick={() => void show(what)}
    >
      {what}
    </button>
  );
  const time =
    run.started &&
    `${timeText(run.started)}–${run.ended ? clockText(run.ended) : ""}`;
  return (
    <div className="px-run" data-run={run.run}>
      <p className="px-run-line">
        <b>Run {run.run}</b>
        {` · ${[run.status, time, run.tier].filter(Boolean).join(" · ")} `}
        {button("Brief")}
        {run.status !== "running" && button("Report")}
        {button("Files")}
      </p>
      <div className="px-run-detail">
        {shown?.what === "Brief" && (
          <>
            <Prose text={shown.run.brief ?? ""} />
            <FileLink path={`${folder}/brief.md`} />
          </>
        )}
        {shown?.what === "Report" &&
          (shown.run.report ? (
            <>
              <p>Report: {shown.run.report.result}</p>
              <Prose text={shown.run.report.body ?? ""} />
              <FileLink path={`${folder}/report.md`} />
            </>
          ) : (
            <p className="px-muted">No report yet</p>
          ))}
        {shown?.what === "Files" && (
          <ul>
            {runFiles(job.id, shown.run).map((f) => (
              <li key={f.path ?? f.name}>
                {f.name} {f.path && <FileLink path={f.path} />}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export function Runs({ job, ctx }: JobProps) {
  const all = job.runs ?? [];
  const { shown, more } = useLimited(all, RUNS_SHOWN);
  if (all.length === 0) return null;
  return (
    <ListPart name="Runs" type={job.type} count={all.length}>
      <div className="px-runs">
        {shown.map((run) => (
          <RunRow key={run.run} job={job} ctx={ctx} run={run} />
        ))}
      </div>
      {more}
    </ListPart>
  );
}

export function Notes({ job, ctx }: JobProps) {
  const names = job.notes ?? [];
  const { shown, more } = useLimited(names, NOTES_SHOWN);
  const [note, setNote] = useState<{ name: string; text: string } | null>(null);
  if (names.length === 0) return null;
  const read = async (name: string) => {
    const reply = await ctx.run(
      "job.show",
      { id: job.id, note: name },
      { read: true },
    );
    if (reply?.note) setNote(reply.note);
  };
  return (
    <ListPart name="Notes" type={job.type} count={names.length}>
      <ul className="px-files">
        {shown.map((name) => (
          <li key={name} className="px-note-row">
            <span className="px-file-label" title={name}>
              {name}
            </span>
            <button type="button" onClick={() => void read(name)}>
              Read
            </button>
            <FileLink path={`jobs/${job.id}/notes/${name}`} />
          </li>
        ))}
      </ul>
      {more}
      <div className="px-note">
        {note && (
          <>
            <h4>{note.name}</h4>
            <Prose text={note.text} />
          </>
        )}
      </div>
    </ListPart>
  );
}

/** A small form in a part: its fields, Add and Cancel. */
export const AddForm = (props: {
  children: ReactNode;
  onAdd: () => void;
  onCancel: () => void;
}) => (
  <div className="px-field">
    {props.children}
    <button type="button" onClick={props.onAdd}>
      Add
    </button>
    <button type="button" onClick={props.onCancel}>
      Cancel
    </button>
  </div>
);

export function Reminders(
  props: JobProps & { reminders: Reminder[]; refetch: () => Promise<void> },
) {
  const { job, ctx, reminders, refetch } = props;
  const fold = useFold("Reminders", job.type);
  const [adding, setAdding] = useState(false);
  return (
    <Part
      name="Reminders"
      fold={fold}
      count={reminders.length}
      tools={
        <PartButton
          icon="add"
          onClick={() => {
            fold.expand();
            setAdding(true);
          }}
        >
          Add
        </PartButton>
      }
    >
      <ul>
        {reminders.map((r) => (
          <li key={r.id}>
            {`${timeText(r.at)}  ${r.text}  `}
            <button
              type="button"
              data-px-write=""
              onClick={async () => {
                const done = await ctx.run("reminder.done", { id: r.id });
                if (done !== undefined) void refetch();
              }}
            >
              Done
            </button>
          </li>
        ))}
      </ul>
      {adding && (
        <NewReminder
          job={job}
          ctx={ctx}
          refetch={refetch}
          onDone={() => setAdding(false)}
        />
      )}
    </Part>
  );
}

function NewReminder(
  props: JobProps & { refetch: () => Promise<void>; onDone: () => void },
) {
  const { job, ctx, refetch, onDone } = props;
  const at = useFocus<HTMLInputElement>();
  const text = useRef<HTMLInputElement>(null);
  const add = async () => {
    const what = text.current?.value.trim();
    if (!at.current?.value || !what) return;
    const saved = await ctx.run("reminder.add", {
      job: job.id,
      at: wholeSeconds(new Date(at.current.value)),
      text: what,
    });
    if (saved === undefined) return;
    onDone();
    void refetch();
  };
  return (
    <AddForm onAdd={() => void add()} onCancel={onDone}>
      <input ref={at} type="datetime-local" aria-label="When" data-px-edit="" />
      <input ref={text} type="text" aria-label="Reminder" data-px-edit="" />
    </AddForm>
  );
}

/** A project's open jobs, its watched tickets, and its orchestrator's text. */
export function InFlight(props: { job: Job; refreshing: boolean }) {
  const { job, refreshing } = props;
  const { jobs = [], watched = [], watch, items } = job.in_flight ?? {};
  const count = jobs.length + watched.length;
  const seen = refreshing
    ? "Refreshing…"
    : watch?.refreshed
      ? `Tracker items refreshed ${timeText(watch.refreshed, new Date())}${watch.complete === false ? " (list cut short)" : ""}`
      : "Tracker items not refreshed yet";
  return (
    <ListPart name="In flight" type={job.type} count={count}>
      <p className="px-muted" data-testid="in-flight-seen">
        {seen}
      </p>
      {count === 0 && !items && <p className="px-muted">Nothing in flight</p>}
      {jobs.length > 0 && (
        <ul data-testid="in-flight-jobs">
          {jobs.map((j) => (
            <li key={j.id} data-needs-you={j.needs_you ? "" : undefined}>
              <a href={`#/card/job:${j.id}`}>{j.title ?? j.id}</a>
              {` · ${j.status}`}
              {j.status === "waiting" && j.waiting_on
                ? ` on ${j.waiting_on}`
                : j.line && ` · ${j.line}`}
              {j.needs_you && " ⚑ Needs you"}
            </li>
          ))}
        </ul>
      )}
      {watched.length > 0 && (
        <ul data-testid="in-flight-watched">
          {watched.map((w) => (
            <li
              key={`${w.ref?.system}:${w.ref?.id}`}
              data-blocked={w.blocked ? "" : undefined}
            >
              {w.url ? (
                <a href={w.url} target="_blank" rel="noopener">
                  {w.ref?.id}
                </a>
              ) : (
                w.ref?.id
              )}
              {w.title && ` ${w.title}`}
              {` · ${w.state_label ?? w.state ?? ""}`}
              {w.assignee && ` · ${w.assignee}`}
              {w.blocked && " ⚑ Blocked"}
            </li>
          ))}
        </ul>
      )}
      {items && <Prose text={items} />}
    </ListPart>
  );
}

// A job's popup: where the job is and the ways to move it, what is going on
// at a glance, its parts, and the questions about it.

import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { askWaiting } from "../../../plexus/src/dashboard/shell/assets/board/ask.js";
import { labelEditor } from "../../../plexus/src/dashboard/shell/assets/board/labels.js";
import {
  buttonText,
  jobButtons,
  runTriage,
} from "../../../plexus/src/dashboard/shell/assets/board/triage.js";
import {
  glanceLines,
  latestReportPath,
  type PopupSection,
  partKey,
  partOrder,
  popupSections,
  projectSections,
  summaryRest,
  viewUrl,
} from "../../../plexus/src/dashboard/shell/assets/card/model.js";
import {
  cardRef,
  moreTitle,
} from "../../../plexus/src/dashboard/shell/assets/card/refs.js";
import {
  callRenderer,
  onRenderers,
  rendererFor,
} from "../../../plexus/src/dashboard/shell/assets/card/renderers.js";
import {
  reportFields,
  saveFields,
} from "../../../plexus/src/dashboard/shell/assets/conflict.js";
import {
  actionButtons,
  cardModel,
} from "../../../plexus/src/dashboard/shell/assets/contributions.js";
import { Icon, Slot } from "../board/parts.tsx";
import { Loaded, type Loader, useLoader } from "../loader.tsx";
import type { ViewContext } from "../types.ts";
import { Conversation, type Talk } from "./conversation.tsx";
import {
  AddForm,
  Files,
  type Host,
  InFlight,
  Links,
  Notes,
  Outbox,
  Reminders,
  Runs,
  Sessions,
} from "./lists.tsx";
import {
  FileLink,
  Part,
  PartButton,
  Prose,
  TextEdit,
  useFocus,
  useFold,
} from "./parts.tsx";
import type { Job, JobAction, JobData } from "./types.ts";
import { WidthControl } from "./width.tsx";

type Place = {
  icon: Parameters<typeof Icon>[0]["name"];
  label: string;
  status: string;
  outcome?: string;
};

/** Where a job can go: at work, then finished or set aside. */
const MOVES: { label: string; places: Place[] }[] = [
  {
    label: "Status",
    places: [
      { icon: "todo", label: "To do", status: "todo" },
      { icon: "active", label: "Active", status: "active" },
      { icon: "waiting", label: "Waiting", status: "waiting" },
    ],
  },
  {
    label: "Finish or park",
    places: [
      {
        icon: "complete",
        label: "Completed",
        status: "done",
        outcome: "completed",
      },
      {
        icon: "cancel",
        label: "Cancelled",
        status: "done",
        outcome: "cancelled",
      },
      {
        icon: "dismiss",
        label: "Dismissed",
        status: "done",
        outcome: "dismissed",
      },
      { icon: "park", label: "Parked", status: "parked" },
    ],
  },
];

type Props = { job: Job; ctx: ViewContext; refetch: () => Promise<void> };

function Moves({ job, ctx, refetch }: Props) {
  const move = async ({ status, outcome }: Place) => {
    const args: Record<string, unknown> = { id: job.id, status };
    if (outcome) args.outcome = outcome;
    if (status === "waiting") {
      const on = await askWaiting();
      if (on === null) return;
      args.waiting_on = on;
    }
    await ctx.run("job.move", args, { thing: `Job ${job.id}` });
    void refetch();
  };
  return (
    <div className="px-moves">
      {MOVES.map((group) => (
        // biome-ignore lint/a11y/useSemanticElements: a fieldset draws a frame
        <div
          key={group.label}
          className="px-move-group"
          role="group"
          aria-label={group.label}
        >
          {group.places.map((to) => {
            const here =
              to.status === job.status &&
              (!to.outcome || to.outcome === job.outcome);
            return (
              <button
                key={to.label}
                type="button"
                className="px-move"
                data-status={to.outcome ?? to.status}
                aria-pressed={here}
                data-px-write=""
                onClick={() => {
                  if (!here) void move(to);
                }}
              >
                <Icon name={to.icon} size={18} />
                {to.label}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function TypeSelect({ job, ctx, refetch, types }: Props & { types: string[] }) {
  const [saving, setSaving] = useState<string | null>(null);
  if (types.length === 0) return job.type;
  const change = async (type: string) => {
    setSaving(type);
    const out = await saveFields({
      command: "job.setFields",
      job,
      build: (j) => (j.type === type ? null : { id: job.id, type }),
      reload: async () =>
        (await ctx.api.read("job.show", { id: job.id })).result,
    });
    reportFields(out, `Job ${job.id}`);
    await refetch();
    setSaving(null);
  };
  return (
    <select
      className="px-type-select"
      aria-label="Type"
      data-px-write=""
      value={saving ?? job.type}
      onChange={(e) => void change(e.target.value)}
    >
      {[
        ...new Set([...(types.includes(job.type) ? [] : [job.type]), ...types]),
      ].map((name) => (
        <option key={name}>{name}</option>
      ))}
    </select>
  );
}

/** The label editor, made again when the job changes, unless in use. */
function Labels({ job, ctx, refetch }: Props) {
  const box = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `rev` is the job
  useLayoutEffect(() => {
    if (box.current?.querySelector("input")?.value) return;
    const editor = labelEditor(job, ctx, () => void refetch());
    const focused = box.current?.contains(document.activeElement);
    box.current?.replaceChildren(editor);
    if (focused) editor.querySelector("input")?.focus();
  }, [job.rev]);
  return <div ref={box} className="px-inline-slot" />;
}

/** Opens the job's newest review report in a browser tab. */
function ReviewPill({ job }: { job: Job }) {
  const report = latestReportPath(job);
  const url = report && viewUrl(report);
  return url ? (
    <a
      className="px-pill-link"
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      title="Open the review report in a new tab"
    >
      <Icon name="view" size={16} />
      Review
    </a>
  ) : (
    <span className="px-pill-link px-muted" title="No review report yet">
      Review: no report yet
    </span>
  );
}

/** The job's card from the board, or one made from the job. */
const modelOf = (job: Job) =>
  cardModel(`job:${job.id}`) ?? {
    ...job,
    kind: `job:${job.type}`,
    id: `job:${job.id}`,
  };

function Actions({ job, ctx, refetch }: Props) {
  // Dismissed is one of the places above.
  const buttons = jobButtons(job).filter((b) => b !== "dismiss-job");
  const card = {
    id: `job:${job.id}`,
    title: job.title,
    kind: `job:${job.type}`,
  };
  const model = modelOf(job);
  const contributed = actionButtons(model);
  if (job.type !== "review" && buttons.length + contributed.length === 0) {
    return null;
  }
  return (
    <div className="px-card-actions">
      {job.type === "review" && <ReviewPill job={job} />}
      {buttons.map((button) => (
        <button
          key={button}
          type="button"
          className={button === "start" ? "px-primary" : ""}
          data-action={button}
          data-px-write=""
          onClick={() => void runTriage(ctx, button, card, refetch)}
        >
          {buttonText(button, card)}
        </button>
      ))}
      <Slot
        className="px-inline-slot"
        of={JSON.stringify(model) + contributed.length}
        make={() => contributed}
      />
    </div>
  );
}

/** The oldest action about the job that waits for the user. */
function Approve({ outbox }: { outbox: JobAction[] }) {
  const [first] = outbox
    .filter((a) => a.state === "submitted")
    .sort((a, b) => a.created.localeCompare(b.created));
  return first ? (
    <p className="px-card-attention">⚑ Approve: {first.summary}</p>
  ) : null;
}

type SectionProps = Props & { section: PopupSection };

/** A section's text; the Summary leaves out what is shown at a glance. */
function SectionText({ job, section: s }: SectionProps) {
  const text = s.name === "Summary" ? summaryRest(s.text) : s.text;
  return (
    <>
      {text ? (
        <Prose text={text} />
      ) : (
        <p className="px-muted">
          {s.text ? "Status and Next only, shown above" : "Not written yet"}
        </p>
      )}
      {s.cut && (
        <FileLink
          path={`jobs/${job.id}/job.md`}
          label="Show the rest in the file"
        />
      )}
    </>
  );
}

function SectionEdit(props: SectionProps & { onDone: () => void }) {
  const { job, section: s } = props;
  return (
    <TextEdit
      {...props}
      label={s.name}
      text={s.text}
      line={s.edit === "line"}
      command="job.setSection"
      args={{ section: s.name, mode: "replace" }}
      read={(j) => j.sections?.[s.name]}
      what={`"${s.name}" on ${job.id}`}
    />
  );
}

/** The Card line, which does not fold. */
function CardLine(props: SectionProps) {
  const [editing, setEditing] = useState(false);
  return (
    <div className="px-glance-card" data-section={props.section.name}>
      <div className="px-section-text">
        {editing ? (
          <SectionEdit {...props} onDone={() => setEditing(false)} />
        ) : (
          <SectionText {...props} />
        )}
      </div>
      {props.section.edit && (
        <PartButton icon="edit" onClick={() => setEditing(true)}>
          Edit
        </PartButton>
      )}
    </div>
  );
}

/** What is going on, in a few lines. */
function Glance(props: Props) {
  const { job } = props;
  const lines = glanceLines(job);
  const card = popupSections(job).find((s) => s.name === "Card");
  const rows = [
    ["Status", lines.status],
    ["Next", lines.next],
    ["Waiting on", job.waiting_on],
  ].filter((row) => row[1]);
  if (!card && rows.length === 0) return null;
  return (
    <div className="px-card-glance" data-testid="popup-glance">
      {card && <CardLine {...props} section={card} />}
      {rows.map(([name, text]) => (
        <p key={name} className="px-glance-line" data-glance={name}>
          <b>{name}: </b>
          {text}
        </p>
      ))}
    </div>
  );
}

function NewDecision({
  job,
  ctx,
  refetch,
  onDone,
}: Props & { onDone: () => void }) {
  const box = useFocus<HTMLInputElement>();
  const add = async () => {
    const text = box.current?.value.trim();
    if (!text) return;
    const saved = await ctx.run("job.decide", { id: job.id, text });
    if (saved === undefined) return;
    onDone();
    void refetch();
  };
  return (
    <AddForm onAdd={() => void add()} onCancel={onDone}>
      <input
        ref={box}
        type="text"
        aria-label="Decision"
        data-px-edit=""
        onKeyDown={(e) => {
          if (e.key === "Enter") void add();
        }}
      />
    </AddForm>
  );
}

/** The entries of Decisions and Log. */
function countOf({ name, text }: PopupSection) {
  if (name !== "Decisions" && name !== "Log") return null;
  const n = text.split("\n").filter((l) => /^\s*[-*]\s/.test(l)).length;
  return n > 0 && name === "Log" ? `last ${n}` : n;
}

/** One of the job's own sections, with what can be done to it. */
function Section(props: SectionProps) {
  const { job, section: s } = props;
  const fold = useFold(s.name, job.type);
  const [editing, setEditing] = useState(false);
  const done = () => setEditing(false);
  const edit = () => {
    fold.expand();
    setEditing(true);
  };
  const decide = s.edit === "decide";
  let tools: ReactNode = null;
  if (s.edit) {
    tools = (
      <PartButton icon={decide ? "add" : "edit"} onClick={edit}>
        {decide ? "Add" : "Edit"}
      </PartButton>
    );
  } else if (s.name === "Log") {
    tools = (
      <FileLink
        path={`jobs/${job.id}/history.md`}
        label="History"
        missing="No older history yet: entries move here once the card Log is long."
      />
    );
  }
  return (
    <Part name={s.name} fold={fold} count={countOf(s)} tools={tools}>
      <div className="px-section-text">
        {editing && !decide ? (
          <SectionEdit {...props} onDone={done} />
        ) : (
          <SectionText {...props} />
        )}
        {editing && decide && <NewDecision {...props} onDone={done} />}
      </div>
    </Part>
  );
}

function Charter(props: Props) {
  const { job } = props;
  const fold = useFold("Charter", job.type);
  const [editing, setEditing] = useState(false);
  if (job.charter === null || job.charter === undefined) return null;
  return (
    <Part
      name="Charter"
      fold={fold}
      tools={
        <>
          <PartButton
            icon="edit"
            onClick={() => {
              fold.expand();
              setEditing(true);
            }}
          >
            Edit
          </PartButton>
          <FileLink path={`jobs/${job.id}/charter.md`} />
        </>
      }
    >
      {editing ? (
        <TextEdit
          {...props}
          label="Charter"
          text={job.charter}
          command="job.setCharter"
          args={{}}
          read={(j) => j.charter}
          what={`The charter of ${job.id}`}
          onDone={() => setEditing(false)}
        />
      ) : (
        <Prose text={job.charter} />
      )}
    </Part>
  );
}

/** A package's own body for this kind of job, when it has one. */
function useContributed(job: Job) {
  const [renderers, setRenderers] = useState(0);
  useEffect(() => onRenderers(() => setRenderers((n) => n + 1)), []);
  const model = job.type === "project" ? null : modelOf(job);
  const key = JSON.stringify(model);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` is the model
  return useMemo(() => {
    const draw = model && rendererFor(String(model.kind))?.popup;
    return draw ? callRenderer(draw, model) : null;
  }, [key, renderers]);
}

function Body(
  props: Props & { data: JobData; host: Host; refreshing: boolean },
) {
  const { job, ctx, refetch, data, host, refreshing } = props;
  const own = useContributed(job);
  const sessions = <Sessions job={job} ctx={ctx} host={host} />;
  const drawn: Record<string, ReactNode> = {
    "In flight": <InFlight job={job} refreshing={refreshing} />,
    Links: <Links job={job} refs={data.refs} />,
    Outbox: <Outbox job={job} outbox={data.outbox} />,
    Runs: <Runs job={job} ctx={ctx} />,
    Notes: <Notes job={job} ctx={ctx} />,
    Reminders: (
      <Reminders
        job={job}
        ctx={ctx}
        reminders={data.reminders}
        refetch={refetch}
      />
    ),
    Files: <Files job={job} />,
    Charter: <Charter {...props} />,
    Sessions: sessions,
  };
  const sections =
    job.type === "project" ? projectSections(job) : popupSections(job);
  const part = (name: string) => {
    if (name in drawn) return drawn[name];
    const section = sections.find((s) => s.name === name);
    return section && <Section {...props} section={section} />;
  };
  // A package draws its body in place of the job's own sections.
  const names =
    own && "node" in own
      ? [
          ...sections.map((s) => s.name).filter((n) => n === "Sessions"),
          "Outbox",
          "Runs",
          "Files",
        ]
      : partOrder(job);
  return (
    <>
      {own && "error" in own && (
        <span className="px-tile-error" title={`Renderer error: ${own.error}`}>
          ⚠
        </span>
      )}
      <div className="px-card-head">
        <Moves job={job} ctx={ctx} refetch={refetch} />
        <div className="px-card-meta">
          <TypeSelect
            job={job}
            ctx={ctx}
            refetch={refetch}
            types={data.types}
          />
          <Labels job={job} ctx={ctx} refetch={refetch} />
        </div>
      </div>
      <Actions job={job} ctx={ctx} refetch={refetch} />
      <Approve outbox={data.outbox} />
      <Glance job={job} ctx={ctx} refetch={refetch} />
      {own && "node" in own && <Slot of={own} make={() => own.node} />}
      {names.map((name) => (
        // A part the type leads with is open or closed on its own account.
        <PartSlot key={partKey(name, job.type)}>{part(name)}</PartSlot>
      ))}
    </>
  );
}

const PartSlot = ({ children }: { children: ReactNode }) => children;

/** What the job stands for, above its title. */
function About({ job }: { job: Job }) {
  const { icon, text, title, url, ref, more } = cardRef({
    ...job,
    kind: `job:${job.type}`,
  });
  const inside = (
    <>
      <Icon name={icon} size={16} />
      <span>{text}</span>
    </>
  );
  return (
    <>
      {url ? (
        <a
          className="px-ref"
          href={url}
          title={title}
          target="_blank"
          rel="noopener noreferrer"
        >
          {inside}
        </a>
      ) : (
        <span
          className="px-ref"
          title={title}
          data-plain={ref ? undefined : ""}
        >
          {inside}
        </span>
      )}
      {more.length > 0 && (
        <span className="px-muted" title={moreTitle(more)}>
          +{more.length}
        </span>
      )}
      <span className="px-muted px-card-id">{job.id}</span>
    </>
  );
}

export type JobState = { refreshing: boolean; host: Host };

export function JobPopup(props: {
  id: string;
  ctx: ViewContext;
  loader: Loader<JobData>;
  /** Kept beside the data: they change without a new version of the job. */
  state: JobState;
  talk: Loader<Talk>;
  frame: HTMLElement;
}) {
  const { id, ctx, state, talk, frame } = props;
  const loader = useLoader(props.loader);
  const job = loader.phase === "ready" ? loader.data?.job : null;
  return (
    <>
      <div className="px-card-about">{job && <About job={job} />}</div>
      <h2 id="px-popup-title">{job?.title ?? `job:${id}`}</h2>
      <div className="px-card">
        <Loaded loader={loader}>
          {(data) => (
            <Body
              job={data.job}
              data={data}
              ctx={ctx}
              refetch={loader.refetch}
              {...state}
            />
          )}
        </Loaded>
      </div>
      {createPortal(
        <>
          <WidthControl frame={frame} />
          <Conversation
            job={id}
            ctx={ctx}
            talk={talk}
            frame={frame}
            host={state.host}
          />
        </>,
        frame,
      )}
    </>
  );
}

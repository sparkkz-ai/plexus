// The Board: what waits for the user, then a row for incoming work, work in
// progress, each project and what is still to do, with the bar at the bottom
// that jobs are finished or parked in.

import {
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createRoot } from "react-dom/client";
import {
  openLabel,
  openSession,
} from "../../../plexus/src/dashboard/shell/assets/board/focus.js";
import {
  ATTENTION_ROW,
  attentionSeverity,
  ENDS_ROW,
  groupColumns,
} from "../../../plexus/src/dashboard/shell/assets/board/model.js";
import { openNewJob } from "../../../plexus/src/dashboard/shell/assets/board/new-job.js";
import { openAsk } from "../../../plexus/src/dashboard/shell/assets/card/ask.js";
import { onRenderers } from "../../../plexus/src/dashboard/shell/assets/card/renderers.js";
import { tileAction } from "../../../plexus/src/dashboard/shell/assets/keys.js";
import { stepTarget } from "../../../plexus/src/dashboard/shell/assets/moves.js";
import { createResize } from "../../../plexus/src/dashboard/shell/assets/resize.js";
import type { ViewContext } from "../types.ts";
import { CardView, EndedCard } from "./card.tsx";
import { Filters } from "./filters.tsx";
import { Icon, IconButton, Slot } from "./parts.tsx";
import { BoardStore, type Column, NARROW, offline, slug } from "./store.ts";
import "./board.css";

type Row = {
  id: string;
  title: string;
  collapsed: boolean;
  columns: Column[];
  cards: number;
  project?: { id: string; topLine: string; needsYou: boolean };
};
type Keys = (e: KeyboardEvent, cardId: string) => void;

const cards = (n: number) => `${n} ${n === 1 ? "card" : "cards"}`;

/** What makes an element take a dragged card. */
function useDrop(store: BoardStore, column: Column) {
  const [over, setOver] = useState(false);
  const mark = store.drops?.get(column.id);
  return {
    "data-column": column.id,
    "data-drop": mark ? (mark.ok ? "ok" : "no") : undefined,
    "data-over": over && mark?.ok ? "" : undefined,
    title: mark?.tip ?? undefined,
    onDragOver: (e: DragEvent) => {
      const { dragging } = store;
      if (!dragging || store.refusal(dragging, column.id)) return;
      e.preventDefault();
      setOver(true);
    },
    onDragLeave: (e: DragEvent) => {
      // Crossing from the column to something in it is not leaving it.
      if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false);
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      setOver(false);
      const card = (e.target as Element).closest("[data-card]");
      store.drop(column, card?.getAttribute("data-card") ?? null);
    },
  };
}

/** A section of an open row. */
function Section(props: { column: Column; store: BoardStore; onKey: Keys }) {
  const { column, store, onKey } = props;
  const n = column.cards.length;
  return (
    <section
      {...useDrop(store, column)}
      className={column.kind === "inbox" ? "px-column px-triage" : "px-column"}
      style={{ flexGrow: Math.min(Math.max(n, 1), 3) }}
      data-current={column.id === store.current ? "" : undefined}
    >
      <header className="px-column-head">
        <h2>
          {column.title} <span className="px-count">{n}</span>
        </h2>
        {column.newJob && (
          <IconButton
            icon="add"
            label="New job"
            className="px-new-job"
            write
            onClick={() => openNewJob(store.ctx)}
          />
        )}
      </header>
      {/* biome-ignore lint/a11y/noRedundantRoles: the list has no markers, which hides it from some screen readers */}
      <ul role="list" aria-label={`${column.title}, ${cards(n)}`}>
        {column.cards.map((card) => (
          <CardView
            key={card.id}
            card={card}
            column={column}
            store={store}
            onKey={onKey}
          />
        ))}
      </ul>
      {n === 0 && (
        <p className="px-muted">
          {column.kind === "attention" ? "Nothing waiting" : "Nothing here"}
        </p>
      )}
      {column.footer && <OutboxFoot {...column.footer} />}
    </section>
  );
}

/** What the Outbox is sending, or why that could not be read. */
const OutboxFoot = (props: { sending: number; error?: string | null }) => {
  const { sending, error } = props;
  if (!error && sending === 0) return null;
  return (
    <p
      className={
        error ? "px-attention-foot px-attention-error" : "px-attention-foot"
      }
      role={error ? "alert" : undefined}
      data-testid="outbox-footer"
    >
      {error
        ? `Could not read the outbox actions: ${error}`
        : `${sending} sending`}
    </p>
  );
};

/** A section of a closed row: a pill on its bar, and a place to drop on. */
function ClosedSection(props: { column: Column; store: BoardStore }) {
  const { column, store } = props;
  const n = column.cards.length;
  return (
    <span
      {...useDrop(store, column)}
      className={n > 0 ? "px-column-closed px-filled" : "px-column-closed"}
    >
      {column.title} <span className="px-count">{n}</span>
    </span>
  );
}

/** A row: its bar, which opens and closes it, and its sections. */
function RowFrame(props: {
  row: Row;
  store: BoardStore;
  onKey: Keys;
  open: boolean;
  onToggle: () => void;
  className?: string;
  bar?: Record<`data-${string}`, string>;
  /** The title, when it does something of its own. */
  title?: ReactNode;
  label?: string;
  count?: string;
  children?: ReactNode;
}) {
  const { row, store, onKey, open, onToggle, title, children } = props;
  const id = `px-group-${row.id}`;
  const shown = row.columns.filter(
    (c) => c.kind !== "inbox" || c.cards.length > 0,
  );
  const pills = !open && row.id !== ATTENTION_ROW;
  return (
    <section
      className={`px-group ${props.className ?? ""}`}
      data-group={row.id}
      data-project={row.project?.id}
      aria-label={row.title}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the button in it does the same */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: the button in it does the same */}
      <header
        {...props.bar}
        className="px-group-head"
        onClick={(e: MouseEvent) => {
          if (!(e.target as Element).closest("a, button")) onToggle();
        }}
      >
        <button
          type="button"
          className="px-group-toggle"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          aria-label={props.label}
          onClick={onToggle}
        >
          <Icon name={open ? "open" : "closed"} size={20} />
          {!title && <span className="px-group-title">{row.title}</span>}
          {!title && !pills && (
            <span className="px-group-count">
              {props.count ?? cards(row.cards)}
            </span>
          )}
        </button>
        {title}
        {pills && (
          <div className="px-group-closed">
            {shown.map((c) => (
              <ClosedSection key={c.id} column={c} store={store} />
            ))}
          </div>
        )}
        {children}
      </header>
      {open && (
        <div className="px-group-body" id={id}>
          {shown.map((c) => (
            <Section key={c.id} column={c} store={store} onKey={onKey} />
          ))}
        </div>
      )}
    </section>
  );
}

type RowProps = { row: Row; store: BoardStore; onKey: Keys; narrow: boolean };

function AttentionRow({ row, store, onKey }: RowProps) {
  const waiting = row.cards > 0;
  const state = attentionSeverity(row.columns.flatMap((c) => c.cards));
  return (
    <RowFrame
      row={row}
      store={store}
      onKey={onKey}
      open={waiting && store.attention.open}
      onToggle={() => waiting && store.toggleAttention()}
      className="px-attention"
      bar={{ "data-state": state, "data-testid": "attention-bar" }}
      count={waiting ? String(row.cards) : "Nothing needs you"}
    >
      <a className="px-group-link" href="#/outbox">
        Outbox history
      </a>
    </RowFrame>
  );
}

/** When each integration last looked for news, and what went wrong. */
const Health = ({ store }: { store: BoardStore }) =>
  store.health.length > 0 && (
    <span className="px-health" role="status" aria-label="Integrations">
      {store.health.map((x) => (
        <span
          key={x.id}
          data-integration={x.id}
          data-ok={x.ok ? "" : undefined}
          title={x.error}
        >
          {x.error ? `${x.text}: ${x.error}` : x.text}
        </span>
      ))}
    </span>
  );

function PlainRow(props: RowProps & { first: boolean }) {
  const { row, store, onKey, narrow, first } = props;
  return (
    <RowFrame
      row={row}
      store={store}
      onKey={onKey}
      open={narrow || store.isOpen(row)}
      onToggle={() => store.toggle(row)}
    >
      {first && <Health store={store} />}
    </RowFrame>
  );
}

function ProjectRow({ row, store, onKey, narrow }: RowProps) {
  const { ctx, host } = store;
  const [busy, setBusy] = useState(false);
  const open = narrow || store.isOpen(row);
  const { id, topLine, needsYou } = row.project as NonNullable<Row["project"]>;
  // Open questions are in the project's popup, not on its bar.
  const sessions = store.sessionsOf(id).filter((t) => !t.question);
  return (
    <RowFrame
      row={row}
      store={store}
      onKey={onKey}
      open={open}
      onToggle={() => store.toggle(row)}
      className="px-project-row"
      label={`${row.title}, project row`}
      title={
        <a
          className="px-group-title px-project-title"
          href={`#/card/job:${id}`}
        >
          {row.title}
        </a>
      }
    >
      {open && <span className="px-group-count">{cards(row.cards)}</span>}
      {needsYou && (
        <span className="px-project-needs" data-testid="project-needs">
          Needs you
        </span>
      )}
      <span className="px-project-line" title={topLine}>
        {topLine}
      </span>
      {sessions.map((t) => (
        <IconButton
          key={t.id}
          icon="session"
          testId="go-to-session"
          label={
            sessions.length === 1
              ? openLabel(host)
              : `Open ${t.label.toLowerCase()}`
          }
          title={`${openLabel(host)}: ${t.label} of ${id}`}
          onClick={() => void openSession(ctx, t.id, `${t.label} of ${id}`)}
        />
      ))}
      <IconButton
        icon="ask"
        label={`Ask about ${row.title}`}
        title="Ask a question about this project"
        className="px-project-ask"
        write
        onClick={() => openAsk(id)}
      />
      <IconButton
        icon="chat"
        label={`Chat about ${row.title}`}
        testId="project-chat"
        onClick={() => ctx.chatAbout(`About job:${id} (${row.title}): `)}
      />
      <IconButton
        icon="sync"
        label={busy ? `Refreshing ${row.title}` : `Refresh ${row.title}`}
        title="Refresh the tracker items and ask the orchestrator"
        testId="project-refresh"
        className="px-refresh"
        write
        busy={busy}
        onClick={async () => {
          setBusy(true);
          await store.refreshProject(id, row.title);
          setBusy(false);
        }}
      />
    </RowFrame>
  );
}

const END_ICONS = {
  "end:completed": "complete",
  "end:cancelled": "cancel",
  "end:dismissed": "dismiss",
  "end:parked": "park",
} as const;

function End(props: {
  column: Column;
  store: BoardStore;
  open: boolean;
  onOpen: () => void;
}) {
  const { column, store, open, onOpen } = props;
  return (
    <button
      type="button"
      {...useDrop(store, column)}
      className="px-end"
      aria-expanded={open}
      onClick={onOpen}
    >
      <Icon name={END_ICONS[column.id as keyof typeof END_ICONS]} size={24} />
      <span>{column.title}</span>
      <span className="px-count">{column.cards.length}</span>
    </button>
  );
}

/** The top border of the list over the bar, which sets its height. */
const endedBorder = () => {
  const border: HTMLElement = createResize({
    panel: () => border.closest(".px-ended") ?? border,
    side: "height",
    label: "List height",
    className: "px-ended-resize",
    key: "px.ended.height",
    property: "--px-ended-set",
    min: 120,
    max: 2000,
    usual: Math.round(window.innerHeight * 0.4),
  });
  return border;
};

/** The bar at the bottom: where a job is finished or parked. */
function Ends({ columns, store }: { columns: Column[]; store: BoardStore }) {
  const [open, setOpen] = useState<string | null>(null);
  const shown = columns.find((c) => c.id === open);
  // On the document, as Bring back takes the focused button away.
  useEffect(() => {
    if (!open) return;
    const keys = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") setOpen(null);
    };
    document.addEventListener("keydown", keys);
    return () => document.removeEventListener("keydown", keys);
  }, [open]);
  return (
    <div className="px-ends" data-dragging={store.drops ? "" : undefined}>
      {shown && (
        <section className="px-ended" aria-label={shown.title}>
          <Slot of="border" make={endedBorder} />
          <div className="px-ended-list" key={shown.id}>
            {shown.cards.length === 0 && (
              <p className="px-muted">Nothing here yet.</p>
            )}
            <ul>
              {shown.cards.map((card) => (
                <EndedCard key={card.id} card={card} store={store} />
              ))}
            </ul>
          </div>
        </section>
      )}
      <div className="px-ends-bar">
        {columns.map((c) => (
          <End
            key={c.id}
            column={c}
            store={store}
            open={c.id === open}
            onOpen={() => setOpen(c.id === open ? null : c.id)}
          />
        ))}
      </div>
    </div>
  );
}

/** The columns by name, on a phone, which shows one at a time. */
function Switcher({ store }: { store: BoardStore }) {
  const all = store.columns.filter((c) => c.row !== ENDS_ROW);
  const waits = all.some((c) => c.kind === "attention" && c.cards.length > 0);
  return (
    <nav className="px-switcher" aria-label="Columns">
      {all
        .filter((c) => c.kind !== "attention" || waits)
        .map((c) => (
          <button
            key={c.id}
            type="button"
            aria-pressed={c.id === store.current}
            onClick={() => {
              store.current = c.id;
              store.changed();
            }}
          >
            {c.title}
          </button>
        ))}
    </nav>
  );
}

const tileOf = (box: HTMLElement | null, cardId: string) =>
  box?.querySelector<HTMLElement>(
    `[data-card="${CSS.escape(cardId)}"] .px-tile`,
  );

/** The keys of a focused card. */
function onCardKey(store: BoardStore, e: KeyboardEvent, cardId: string) {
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
    let next: string | undefined;
    if (arg === "up") next = columns[at].cards[index - 1]?.id;
    if (arg === "down") next = columns[at].cards[index + 1]?.id;
    const side = arg === "left" ? -1 : arg === "right" ? 1 : 0;
    const open = (c: Column) =>
      c.cards.length > 0 &&
      tileOf(document.querySelector(".px-board"), c.cards[0].id);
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
      columns as Parameters<typeof stepTarget>[0],
      cardId,
      arg,
      (c) => !store.refusal(cardId, c.id),
    );
    if (!to) return;
    store.current = to.column;
    void store.move(cardId, to);
  } else if (action === "menu") {
    const card = e.currentTarget.closest("[data-card]");
    card?.querySelector<HTMLElement>(".px-tile-menu")?.click();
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
    () => query.matches,
  );
}

function Rows({ store }: { store: BoardStore }) {
  const narrow = useNarrow();
  const rows = groupColumns(store.columns) as Row[];
  const onKey: Keys = (e, cardId) => onCardKey(store, e, cardId);
  const ends = rows.find((r) => r.id === ENDS_ROW);
  const work = rows.filter((r) => r.id !== ENDS_ROW && r.id !== ATTENTION_ROW);
  const empty =
    !store.filtered && [...work, ends].every((r) => !r || r.cards === 0);
  const rest = { store, onKey, narrow };
  return (
    <>
      {rows
        .filter((r) => r.id === ATTENTION_ROW)
        .map((row) => (
          <AttentionRow key={row.id} row={row} {...rest} />
        ))}
      {empty && (
        <p className="px-empty">
          No jobs yet. Create one with + in To do, or accept an item from the
          inbox.
        </p>
      )}
      {work.map((row, i) =>
        row.project ? (
          <ProjectRow key={row.id} row={row} {...rest} />
        ) : (
          <PlainRow key={row.id} row={row} first={i === 0} {...rest} />
        ),
      )}
      {ends && <Ends columns={ends.columns} store={store} />}
    </>
  );
}

function Board({ store }: { store: BoardStore }) {
  useSyncExternalStore(store.subscribe, store.version);
  const box = useRef<HTMLElement>(null);

  // The focused card keeps the focus when it is drawn in another place.
  useLayoutEffect(() => {
    if (!store.focus) return;
    const now = document.activeElement;
    if (now && now !== document.body && !box.current?.contains(now)) return;
    if (now?.closest(`[data-card="${CSS.escape(store.focus)}"]`)) return;
    tileOf(box.current, store.focus)?.focus();
  });
  useEffect(() => {
    if (!store.reveal || store.phase !== "ready") return;
    store.reveal = false;
    store.ctx.replaceHash("#/board");
    box.current
      ?.querySelector('[data-group="attention"]')
      ?.scrollIntoView?.({ block: "start" });
  });

  const { phase, error } = store;
  return (
    <section
      ref={box}
      className="px-board"
      data-testid="board"
      aria-label="Board"
      onFocus={(e) => {
        const card = e.target.closest("[data-card]");
        if (card) store.focus = card.getAttribute("data-card");
      }}
    >
      <Filters store={store} />
      {phase === "ready" && <Switcher store={store} />}
      <div className="px-board-body" data-state={phase}>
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
        {phase === "ready" && <Rows store={store} />}
      </div>
    </section>
  );
}

/** Draws the board in `el` for the page shell. */
export function mount(
  el: HTMLElement,
  query: Record<string, string>,
  ctx: ViewContext,
) {
  const store = new BoardStore(ctx, query);
  const root = createRoot(el);
  root.render(<Board store={store} />);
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
    },
  };
}

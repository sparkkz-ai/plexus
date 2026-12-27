// One card: what it is waiting for or doing, where the work is, what comes
// next, and the ways into it.

import { type KeyboardEvent, type ReactNode, useMemo } from "react";
import { attentionControls } from "../../../plexus/src/dashboard/shell/assets/attention.js";
import {
  openLabel,
  openSession,
} from "../../../plexus/src/dashboard/shell/assets/board/focus.js";
import { showMenu } from "../../../plexus/src/dashboard/shell/assets/board/menu.js";
import { attentionRoute } from "../../../plexus/src/dashboard/shell/assets/board/model.js";
import { openQuestion } from "../../../plexus/src/dashboard/shell/assets/board/question.js";
import {
  INCOMING_ROW,
  triageRow,
} from "../../../plexus/src/dashboard/shell/assets/board/triage.js";
import { cardUrl } from "../../../plexus/src/dashboard/shell/assets/card/links.js";
import { tileRows } from "../../../plexus/src/dashboard/shell/assets/card/model.js";
import {
  callRenderer,
  rendererFor,
} from "../../../plexus/src/dashboard/shell/assets/card/renderers.js";
import { modeTag } from "../../../plexus/src/dashboard/shell/assets/run-mode.js";
import { openCardMenu } from "./card-menu.ts";
import { IconButton, Slot } from "./parts.tsx";
import {
  type BoardStore,
  type Card,
  type Column,
  NARROW,
  offline,
  slug,
} from "./store.ts";

const encode = (id: string) => encodeURIComponent(id).replace(/%3A/gi, ":");
const still = () => window.matchMedia(NARROW).matches || offline();

/** The page a card opens. */
function routeOf(card: Card) {
  if (card.item) return attentionRoute(card.item);
  const page = card.id.startsWith("action:") ? "approvals" : "card";
  return `#/${page}/${encode(card.id)}`;
}

type State = { text: string; tone: "run" | "wait" | "error" | "quiet" };

/** What is happening with a card, in a word or two. */
function stateOf(card: Card, column: Column, store: BoardStore): State {
  if (card.attention) {
    const tone = card.severity === "error" ? "error" : "wait";
    return { text: card.attention, tone };
  }
  // A request about the job that the orchestrator has not answered.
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

/** The `⚠` beside core content whose package renderer failed. */
const Failed = ({ error }: { error: string }) => (
  <span className="px-tile-error" title={`Renderer error: ${error}`}>
    ⚠
  </span>
);

/** A reference of the card, as its package draws it. */
function RefChip({ card, text }: { card: Card; text: string }) {
  const ref = card.refs.find((r) => String(r.id) === text);
  const draw = ref && rendererFor(`ref:${ref.system}/${ref.kind}`)?.chip;
  const out = useMemo(
    () => (draw ? callRenderer(draw, { ...card, refs: [ref] }) : null),
    [draw, card, ref],
  );
  if (out && "node" in out) return <Slot make={() => out.node} of={out} />;
  return (
    <>
      <span className="px-chip">{text}</span>
      {out && <Failed error={out.error} />}
    </>
  );
}

function Title({ card }: { card: Card }) {
  const url = cardUrl(card);
  return (
    <span className="px-tile-title">
      {url ? (
        // biome-ignore lint/a11y/useKeyWithClickEvents: only keeps the click from the card
        <a
          className="px-title-link"
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          draggable={false}
          onClick={(e) => e.stopPropagation()}
        >
          {card.title}
        </a>
      ) : (
        card.title
      )}
    </span>
  );
}

/** The core's own drawing of a card. */
function CoreTile(props: {
  card: Card;
  column: Column;
  store: BoardStore;
  extra?: ReactNode;
}) {
  const { card, column, store, extra } = props;
  const rows = tileRows(card, Date.now());
  const state = stateOf(card, column, store);
  const id = slug(card.id);
  const mode = card.id.startsWith("job:") ? store.modes.get(id) : undefined;
  const line = (name: string, text: string | null, label = "") =>
    text && (
      <span className="px-tile-line" data-line={name} title={text}>
        {label}
        {text}
      </span>
    );
  return (
    <>
      <span className="px-tile-top">
        {state.text === "Working" && (
          <span className="px-working" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
        )}
        <span
          className={card.attention ? "px-tile-attention" : "px-tile-state"}
          data-tone={state.tone}
        >
          {state.text}
        </span>
        {store.orchestrated.has(id) && (
          <span className="px-tag" data-testid="orchestrator-tag">
            Job orchestrator
          </span>
        )}
        {mode && (
          <span className="px-tag" data-mode={mode} data-testid="mode-tag">
            {modeTag(mode)}
          </span>
        )}
        <span className="px-tile-age">{rows.age}</span>
        {extra}
      </span>
      <Title card={card} />
      {line("status", rows.statusLine)}
      {line("next", rows.nextLine, "Next: ")}
      {rows.text && card.status !== "waiting" && (
        <span
          className={card.mono ? "px-tile-text px-tile-mono" : "px-tile-text"}
          title={rows.text}
        >
          {rows.text}
        </span>
      )}
    </>
  );
}

/** What identifies a card's content, for drawing it only when it changed. */
const contentOf = (card: Card) => JSON.stringify(card);

/** The inside of the card: a package's own drawing for its kind, or ours. */
function Tile(props: { card: Card; column: Column; store: BoardStore }) {
  const { card } = props;
  const draw = rendererFor(String(card.kind))?.tile;
  const content = contentOf(card);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `content` is the card
  const own = useMemo(
    () => (draw ? callRenderer(draw, card) : null),
    [draw, content],
  );
  if (own && "node" in own) return <Slot make={() => own.node} of={own} />;
  return <CoreTile {...props} extra={own && <Failed error={own.error} />} />;
}

/** Opens the job's session, or a choice of them. */
function OpenButton({ store, job }: { store: BoardStore; job: string }) {
  const targets = store.sessionsOf(job);
  if (targets.length === 0) return null;
  const go = (t: { id: string; label: string }) =>
    void openSession(store.ctx, t.id, `${t.label} of ${job}`);
  const label = openLabel(store.host);
  return (
    <IconButton
      icon="session"
      label={`${label}: ${job}`}
      title={label}
      onClick={(e) => {
        if (targets.length === 1) return go(targets[0]);
        const button = e.currentTarget;
        const box = button.getBoundingClientRect();
        showMenu({
          x: box.left,
          y: box.bottom + 2,
          label: `Sessions of ${job}`,
          returnFocus: () => button,
          items: targets.map((t) => ({
            label: t.label,
            write: false,
            run: () => go(t),
          })),
        });
      }}
    />
  );
}

export function CardView(props: {
  card: Card;
  column: Column;
  store: BoardStore;
  onKey: (e: KeyboardEvent, cardId: string) => void;
}) {
  const { card, column, store, onKey } = props;
  const { ctx } = store;
  const job = card.id.startsWith("job:");
  const id = slug(card.id);
  const { chips } = tileRows(card, Date.now());
  // The section says which project it is, and mostly which type.
  const shown = chips.filter(
    (c) => c !== card.project && `job:${c}` !== card.kind,
  );
  const content = contentOf(card);
  const buttons = card.item || triageRowOf(props) !== null;
  return (
    <li
      data-card={card.id}
      data-status={job ? card.status : undefined}
      data-orchestrated={store.orchestrated.has(id) ? "" : undefined}
      data-mode={job ? store.modes.get(id) : undefined}
      data-pending={card.pending ? "" : undefined}
      data-attention={card.attention ? "" : undefined}
      data-severity={card.severity}
      data-held={store.drops && store.dragging === card.id ? "" : undefined}
      data-testid={card.item ? `attention-${card.item.kind}` : undefined}
      draggable={!still() && /^(job|inbox):/.test(card.id)}
      onContextMenu={(e) => {
        if (!job || offline() || e.shiftKey) return;
        e.preventDefault();
        openCardMenu(store, card, { x: e.clientX, y: e.clientY });
      }}
      onDragStart={(e) => {
        if (still()) return e.preventDefault();
        e.dataTransfer.setData("text/plain", card.id);
        store.startDrag(card.id);
      }}
      onDragEnd={() => store.endDrag()}
    >
      <button
        type="button"
        className="px-tile"
        onKeyDown={(e) => onKey(e, card.id)}
        onClick={() => {
          location.hash = routeOf(card);
        }}
      >
        <Tile card={card} column={column} store={store} />
      </button>
      {buttons && (
        <Slot
          of={content}
          make={() =>
            card.item
              ? attentionControls(
                  card.item,
                  ctx,
                  () => void ctx.board().catch(() => {}),
                )
              : (triageRowOf(props) ?? [])
          }
          className={card.item ? "px-tile-actions" : undefined}
        />
      )}
      {(job || shown.length > 0) && (
        <div className="px-tile-foot">
          <span className="px-tile-refs" title={id}>
            {shown.length > 0
              ? shown.map((c) => <RefChip key={c} card={card} text={c} />)
              : id}
          </span>
          {job && (
            <>
              <IconButton
                icon="ask"
                label={`Ask about ${id}`}
                title="Ask a question about this"
                className="px-tile-ask"
                write
                onClick={() => openQuestion(ctx, id, card.title)}
              />
              <OpenButton store={store} job={id} />
              <IconButton
                icon="more"
                label={`Actions for ${id}`}
                title="Actions (or right-click the card)"
                className="px-tile-menu"
                write
                menu
                onClick={(e) => {
                  const box = e.currentTarget.getBoundingClientRect();
                  openCardMenu(store, card, { x: box.left, y: box.bottom + 2 });
                }}
              />
            </>
          )}
        </div>
      )}
    </li>
  );
}

const triageRowOf = (props: {
  card: Card;
  column: Column;
  store: BoardStore;
}) => triageRow(props.store.ctx, props.card, props.column, props.store.refresh);

/** A finished or parked job in the list over the bar. */
export function EndedCard({ card, store }: { card: Card; store: BoardStore }) {
  return (
    <li data-card={card.id}>
      <a href={routeOf(card)}>{card.title}</a>
      <span className="px-tile-age">{tileRows(card, Date.now()).age}</span>
      <button
        type="button"
        data-px-write=""
        onClick={() => void store.bringBack(card)}
      >
        Bring back
      </button>
    </li>
  );
}

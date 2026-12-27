import { Component, type ReactNode, useEffect, useState } from "react";
import { shortId } from "../../plexus/src/dashboard/shell/assets/dom.js";
import { clockText } from "../../plexus/src/dashboard/shell/assets/time.js";
import { SafeLink } from "./parts.tsx";
import type { StateEvent, ViewContext } from "./types.ts";

/** Who asked, and the agent's reason in its own words. */
export function Why(props: {
  job: string | null;
  ctx: ViewContext;
  children: ReactNode;
}) {
  const { job, ctx, children } = props;
  const [title, setTitle] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setTitle(null);
    if (job) {
      ctx.api
        .read("job.show", { id: job })
        .then((r) => live && setTitle(r.result.title ?? null))
        .catch(() => {});
    }
    return () => {
      live = false;
    };
  }, [job, ctx]);
  return (
    <p className="pa-why">
      {job ? (
        <>
          Asked for <a href={`#/card/job:${job}`}>{title ?? job}</a>:{" "}
        </>
      ) : (
        "The agent says: "
      )}
      “{children}”
    </p>
  );
}

/** Said when the item was decided somewhere else while it was open. */
export const ELSEWHERE = "Changed elsewhere.";

/** An item's changes of state, oldest first, under Details. */
export function History(props: {
  ctx: ViewContext;
  kind: "action" | "proposal";
  id: string;
  job: string | null;
  /** Read again when it changes. */
  state: string;
}) {
  const { ctx, kind, id, job, state } = props;
  const [events, setEvents] = useState<StateEvent[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `state` is the reason to read again
  useEffect(() => {
    let live = true;
    ctx.api
      .read("event.list", {
        type: `${kind}.state`,
        ...(job ? { job } : {}),
        limit: 500,
      })
      .then((r) => {
        if (!live) return;
        const mine = (r.result.items as StateEvent[]).filter(
          (e) => e.data?.[`${kind}_id`] === id,
        );
        setEvents(mine.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts)));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [ctx, kind, id, job, state]);
  if (events.length === 0) return null;
  return (
    <>
      <h2>History</h2>
      <ul className="pa-lines" data-history="">
        {events.map((e) => (
          <li key={`${e.ts}${e.data.to}`}>
            {clockText(e.ts)} {e.data.to}
            {who(e.actor)}
            {e.data.url && (
              <>
                {" · "}
                <SafeLink url={e.data.url} />
              </>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

function who(actor: StateEvent["actor"]): string {
  if (!actor || typeof actor === "string") return "";
  if (actor.session) return ` · session ${shortId(actor.session)}`;
  return actor.credential === "user" ? " · you" : "";
}

/** Opens the item in the dashboard from a tray window. */
export function OpenInDashboard({ item }: { item: string }) {
  return (
    <button
      type="button"
      onClick={() =>
        window.open(`${location.origin}/#/approvals/${item}`, "_blank")
      }
    >
      Open in dashboard
    </button>
  );
}

/** The whole of a tray window for an item too long to judge in it. */
export function TooLong(props: { kind: "action" | "proposal"; id: string }) {
  return (
    <>
      <div className="pa-body">
        <h1>This {props.kind} is too long to review here.</h1>
      </div>
      <div className="pa-bar">
        <OpenInDashboard item={`${props.kind}:${props.id}`} />
      </div>
    </>
  );
}

/** Keeps an item that cannot be drawn from taking the others with it. */
export class Drawn extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="pa-body" role="alert">
        <h1>This item could not be shown</h1>
        <p>
          Nothing was approved. Reload the page; if it stays like this, the
          browser console has the error.
        </p>
      </div>
    );
  }
}

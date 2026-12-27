// The approval screen, `#/approvals` and `#/approvals/<kind>:<id>`: every
// outward action and config change waiting for the user, one at a time.

import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ApiError } from "../../plexus/src/dashboard/shell/assets/api.js";
import { timeText } from "../../plexus/src/dashboard/shell/assets/time.js";
import { ActionDetail, actionTitle, outletName } from "./action-detail.tsx";
import "./approvals.css";
import { Drawn } from "./frame.tsx";
import { failure } from "./parts.tsx";
import { ProposalDetail, proposalTitle } from "./proposal-detail.tsx";
import type { Action, Proposal, ViewContext } from "./types.ts";

type Item =
  | { kind: "action"; key: string; created: string; value: Action }
  | { kind: "proposal"; key: string; created: string; value: Proposal };

const asAction = (value: Action): Item => ({
  kind: "action",
  key: `action:${value.id}`,
  created: value.created,
  value,
});
const asProposal = (value: Proposal): Item => ({
  kind: "proposal",
  key: `proposal:${value.id}`,
  created: value.created,
  value,
});

/** Everything waiting, the oldest first. */
async function readQueue(ctx: ViewContext): Promise<Item[]> {
  const [actions, proposals] = await Promise.all([
    ctx.api.read("outbox.list", { state: ["submitted"], limit: 200 }),
    ctx.api.read("config.listProposals", { limit: 200 }),
  ]);
  return [
    ...(actions.result.items as Action[]).map(asAction),
    ...(proposals.result.items as Proposal[]).map(asProposal),
  ].sort((a, b) => Date.parse(a.created) - Date.parse(b.created));
}

/** One item in full, whatever its state, or null when it does not exist. */
async function readItem(ctx: ViewContext, key: string): Promise<Item | null> {
  const id = key.slice(key.indexOf(":") + 1);
  try {
    if (key.startsWith("action:")) {
      const a = (await ctx.api.read("outbox.show", { id })).result as Action;
      return asAction(a);
    }
    const reply = await ctx.api.read("config.listProposals", {
      id,
      state: ["proposed", "applied", "rejected"],
    });
    const p = reply.result.items[0] as Proposal | undefined;
    return p ? asProposal(p) : null;
  } catch (err) {
    if (err instanceof ApiError && err.code === "not_found") return null;
    throw err;
  }
}

type Handle = { refetch: () => void };

function Approvals(props: {
  ctx: ViewContext;
  initial: string;
  window: boolean;
  handle: Handle;
}) {
  const { ctx, initial, window: win, handle } = props;
  const [queue, setQueue] = useState<Item[] | null>(null);
  const [selected, setSelected] = useState(initial);
  const [item, setItem] = useState<Item | null | undefined>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const order = useRef<string[]>([]);
  const wanted = useRef(selected);
  wanted.current = selected;

  const loadQueue = useCallback(async () => {
    try {
      const items = await readQueue(ctx);
      order.current = items.map((i) => i.key);
      setQueue(items);
      setError("");
      return items;
    } catch (err) {
      setError(failure(err));
      return null;
    }
  }, [ctx]);

  const loadItem = useCallback(
    async (key: string) => {
      try {
        const next = await readItem(ctx, key);
        if (wanted.current !== key) return;
        // A link may carry a shortened id; the queue has the whole one.
        if (next && next.key !== key) {
          wanted.current = next.key;
          setSelected(next.key);
          ctx.replaceHash(`#/approvals/${next.key}${win ? "?window=1" : ""}`);
        }
        // The same text again keeps the object, so nothing is checked twice.
        setItem((old) =>
          old && JSON.stringify(old) === JSON.stringify(next) ? old : next,
        );
      } catch (err) {
        if (wanted.current === key) setError(failure(err));
      }
    },
    [ctx, win],
  );

  const select = useCallback(
    (key: string) => {
      wanted.current = key;
      setSelected(key);
      setItem(undefined);
      ctx.replaceHash(key ? `#/approvals/${key}` : "#/approvals");
    },
    [ctx],
  );

  useEffect(() => {
    if (win) return;
    void loadQueue().then((items) => {
      if (items?.length && !wanted.current) select(items[0].key);
    });
  }, [loadQueue, select, win]);

  useEffect(() => {
    if (selected) void loadItem(selected);
  }, [selected, loadItem]);

  useEffect(() => {
    handle.refetch = () => {
      if (!win) {
        void loadQueue().then((items) => {
          if (items?.length && !wanted.current) select(items[0].key);
        });
      }
      if (wanted.current) void loadItem(wanted.current);
    };
  }, [handle, loadQueue, loadItem, select, win]);

  /** Moves on to the item after the decided one. */
  async function done(text: string) {
    if (win) {
      globalThis.close();
      return;
    }
    setMessage(text);
    const at = order.current.indexOf(selected);
    const rest = order.current.filter((k) => k !== selected);
    select(rest[Math.min(Math.max(at, 0), rest.length - 1)] ?? "");
    await loadQueue();
  }

  const reload = () => loadItem(selected);
  const count = queue?.length ?? 0;
  return (
    <div className={win ? "pa pa-window" : "pa"} data-approvals="">
      {!win && (
        <nav className="pa-queue" aria-label="Waiting for you">
          <h2>{queue === null ? "Loading…" : `${count} waiting`}</h2>
          <ul>
            {(queue ?? []).map((i) => (
              <li key={i.key}>
                <button
                  type="button"
                  aria-current={i.key === selected ? "true" : undefined}
                  onClick={() => {
                    setMessage("");
                    if (i.key !== selected) select(i.key);
                  }}
                >
                  <span className="pa-queue-title">
                    {i.kind === "action"
                      ? actionTitle(i.value)
                      : proposalTitle(i.value)}
                  </span>
                  <span className="pa-muted">
                    {i.kind === "action"
                      ? outletName(i.value.integration)
                      : "Configuration"}{" "}
                    · {timeText(i.created)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
      )}
      <section className="pa-main" aria-label="Approval">
        <p className="pa-status" role="status">
          {message}
        </p>
        {error && (
          <p className="pa-error" role="alert">
            {error}
          </p>
        )}
        {!selected && queue !== null && (
          <div className="pa-body">
            <h1>Nothing is waiting for you</h1>
            <p className="pa-muted">
              New approvals appear here. <a href="#/outbox">Outbox history</a>
            </p>
          </div>
        )}
        {selected && item === null && (
          <div className="pa-body">
            <h1>Not found</h1>
            <p>
              It does not exist, or its record was cleaned up.{" "}
              <a href="#/outbox">Outbox history</a>
            </p>
          </div>
        )}
        {item?.kind === "action" && (
          <Drawn key={item.key}>
            <ActionDetail
              item={item.value}
              ctx={ctx}
              onDone={(text) => void done(text)}
              onReload={reload}
              window={win}
            />
          </Drawn>
        )}
        {item?.kind === "proposal" && (
          <Drawn key={item.key}>
            <ProposalDetail
              item={item.value}
              ctx={ctx}
              onDone={(text) => void done(text)}
              onReload={reload}
              window={win}
            />
          </Drawn>
        )}
      </section>
    </div>
  );
}

/** Draws the screen in `el` for the page shell. */
export function mount(
  el: HTMLElement,
  param: string,
  ctx: ViewContext,
  options: { window: boolean },
) {
  const handle: Handle = { refetch: () => {} };
  const root = createRoot(el);
  root.render(
    <Approvals
      ctx={ctx}
      initial={param}
      window={options.window}
      handle={handle}
    />,
  );
  return {
    refetch: () => handle.refetch(),
    unmount: () => root.unmount(),
  };
}

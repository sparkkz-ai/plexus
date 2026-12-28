// What agents proposed to change in the config, and what became of it. A
// proposal opens on the approval screen.

import { useEffect, useState } from "react";
import { confirmDialog } from "../../../plexus/src/dashboard/shell/assets/dialog.js";
import { shortId } from "../../../plexus/src/dashboard/shell/assets/dom.js";
import {
  AUTO_TEXT,
  EMPTY_PROPOSED,
  type Proposal,
  sortProposals,
  tierBadge,
} from "../../../plexus/src/dashboard/shell/assets/proposals-data.js";
import { timeText } from "../../../plexus/src/dashboard/shell/assets/time.js";
import { Loaded } from "../loader.tsx";
import {
  Panel,
  plural,
  Setting,
  type TabProps,
  useTabLoader,
} from "./parts.tsx";

const STATES = ["proposed", "applied", "rejected"] as const;
type StateName = (typeof STATES)[number];
const KEY = "proposals.custom";

function Row({ proposal: p }: { proposal: Proposal }) {
  const { session, credential } = p.proposed_by;
  const tier = tierBadge(p);
  return (
    <li className="pt-item" data-proposal-row={p.id}>
      <div className="pt-line">
        <div className="pt-what">
          <span>
            <b>{p.reason}</b>{" "}
            <span className={`px-badge px-tier-${tier.toLowerCase()}`}>
              {tier}
            </span>
          </span>
          <span className="px-muted pt-facts">
            <code>{p.name}</code>
            <span>{plural(p.files.length, "file")}</span>
            <span>job {p.job}</span>
            {p.run !== null && <span>run {p.run}</span>}
            {p.decision ? (
              <span>
                {p.state} by {p.decision.by === "policy" ? "policy" : "you"}
              </span>
            ) : (
              <span>
                proposed by{" "}
                {session ? (
                  <>
                    session <a href="#/sessions">{shortId(session)}</a>
                  </>
                ) : (
                  credential
                )}
              </span>
            )}
            {p.commit && (
              <span>
                commit <code>{p.commit.slice(0, 7)}</code>
              </span>
            )}
            <time dateTime={p.created} title={p.created}>
              {timeText(p.created)}
            </time>
          </span>
        </div>
        <a className="px-button" href={`#/approvals/proposal:${p.id}`}>
          {p.state === "proposed" ? "Review" : "View"}
        </a>
      </div>
    </li>
  );
}

function List(props: TabProps & { state: StateName }) {
  const { ctx, state } = props;
  const loader = useTabLoader<{ items: Proposal[] }>(
    props,
    () => ctx.api.read("config.listProposals", { state: [state], limit: 500 }),
    /^proposal\.state$/,
  );
  return (
    <Loaded loader={loader}>
      {({ items }) =>
        items.length > 0 ? (
          <ul className="pt-list">
            {sortProposals(items, state).map((p) => (
              <Row key={p.id} proposal={p} />
            ))}
          </ul>
        ) : (
          <p className="px-muted">
            {state === "proposed" ? EMPTY_PROPOSED : `No ${state} proposals.`}
          </p>
        )
      }
    </Loaded>
  );
}

export function Proposals(props: TabProps) {
  const { ctx } = props;
  const [state, setState] = useState<StateName>("proposed");
  const [mode, setMode] = useState("ask");
  useEffect(() => {
    void ctx.api
      .read("config.show", { key: KEY })
      .then((r) => setMode(r.result.values[KEY]?.value ?? "ask"))
      .catch(() => {});
  }, [ctx]);
  const choose = async (value: string) => {
    if (value === "auto") {
      const sure = await confirmDialog({
        title: "Apply custom proposals automatically?",
        content: [AUTO_TEXT],
        label: "Confirm",
      });
      if (!sure) return;
    }
    const done = await ctx.run("config.set", { key: KEY, value });
    if (done !== undefined) setMode(value);
  };
  return (
    <>
      <Panel>
        <Setting
          id="px-proposals-custom"
          label="Custom proposals"
          help="Changes to your own skills, instructions and job types."
        >
          <select
            id="px-proposals-custom"
            data-px-write=""
            value={mode}
            onChange={(e) => void choose(e.target.value)}
          >
            <option>ask</option>
            <option>auto</option>
          </select>
        </Setting>
        {mode === "auto" && <p className="px-warn-text">{AUTO_TEXT}</p>}
      </Panel>
      <Panel name="Proposals">
        <div className="pt-tabs" role="tablist">
          {STATES.map((s) => (
            <button
              key={s}
              type="button"
              role="tab"
              aria-selected={s === state}
              onClick={() => setState(s)}
            >
              {s.charAt(0).toUpperCase() + s.slice(1)}
            </button>
          ))}
        </div>
        <List key={state} {...props} state={state} />
      </Panel>
    </>
  );
}

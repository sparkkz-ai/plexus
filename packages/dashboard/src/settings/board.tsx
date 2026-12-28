// The board's work columns as YAML, checked as it is typed, with the columns
// drawn beside it. Invalid text cannot be saved.

import { useState } from "react";
import {
  columnErrors,
  dumpYaml,
  parseYaml,
} from "../../../plexus/src/dashboard/shell/assets/board-columns.js";
import { showToast } from "../../../plexus/src/dashboard/shell/assets/toasts.js";
import { Loaded } from "../loader.tsx";
import { Panel, type TabProps, useTabLoader, Write } from "./parts.tsx";

type Column = { id: string; title: string; match: Record<string, string[]> };

/** The status columns the board draws after the work columns. */
const STATUS_TITLES = ["To do", "Active", "Waiting", "Parked", "Done"];

function read(text: string): { columns: Column[] } | { errors: string[] } {
  try {
    const columns = parseYaml(text) ?? [];
    const errors = columnErrors(columns);
    return errors.length > 0 ? { errors } : { columns };
  } catch (err) {
    return { errors: [(err as Error).message] };
  }
}

const Shown = (props: { title: string; note?: string; own?: boolean }) => (
  <li data-own={props.own ? "" : undefined}>
    <b>{props.title}</b>
    {props.note && <span className="px-muted">{props.note}</span>}
  </li>
);

function Editor({ saved, ctx }: { saved: Column[]; ctx: TabProps["ctx"] }) {
  /** What the user typed; null shows what is saved. */
  const [typed, setTyped] = useState<string | null>(null);
  /** The last text without a mistake, which the preview keeps showing. */
  const [valid, setValid] = useState<Column[] | null>(null);
  const text = typed ?? dumpYaml(saved);
  const now = read(text);
  const errors = "errors" in now ? now.errors : [];
  const columns = "columns" in now ? now.columns : (valid ?? saved);
  const save = async () => {
    const done = await ctx.run(
      "config.set",
      { key: "board.columns", value: columns },
      { thing: "Work columns" },
    );
    if (done) showToast("Work columns saved.");
  };
  return (
    <div className="pt-columns">
      <div>
        <label htmlFor="px-board-columns">Work columns (YAML)</label>
        <textarea
          id="px-board-columns"
          className="pt-code"
          rows={18}
          spellCheck={false}
          value={text}
          onChange={(e) => {
            setTyped(e.target.value);
            const next = read(e.target.value);
            if ("columns" in next) setValid(next.columns);
          }}
        />
        <div role="alert" className="px-warn-text">
          <ul>
            {errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        </div>
        <Write
          primary
          disabled={typed === null || errors.length > 0}
          onClick={save}
        >
          Save
        </Write>
      </div>
      <section aria-label="Board preview">
        <h3>Preview</h3>
        <ul className="pt-preview">
          <Shown title="Inbox" />
          {columns.map((c) => (
            <Shown
              key={c.id}
              own
              title={c.title}
              note={Object.entries(c.match)
                .map(([k, v]) => `${k}: ${[v].flat().join(", ")}`)
                .join("; ")}
            />
          ))}
          {STATUS_TITLES.map((t) => (
            <Shown key={t} title={t} />
          ))}
        </ul>
      </section>
    </div>
  );
}

export function Board(props: TabProps) {
  const { ctx } = props;
  const loader = useTabLoader<Column[]>(
    props,
    async () => {
      const key = "board.columns";
      const reply = await ctx.api.read("config.show", { key });
      return { rev: reply.rev, result: reply.result.values[key]?.value ?? [] };
    },
    /^config\.changed$/,
  );
  return (
    <Panel
      title="Work columns"
      note="Columns of your own, ahead of the ones for each status. A job goes in the first column it matches."
    >
      <Loaded loader={loader}>
        {(saved) => <Editor saved={saved} ctx={ctx} />}
      </Loaded>
    </Panel>
  );
}

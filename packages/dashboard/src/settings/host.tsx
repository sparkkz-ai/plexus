// Which host runs the sessions, and how it starts the ones you start, for
// every project or one. The host describes its own choices.

import { useState } from "react";
import type { StartOption } from "../../../plexus/src/dashboard/shell/assets/host-options.js";
import { Loaded } from "../loader.tsx";
import {
  Panel,
  Setting,
  State,
  type TabProps,
  useTabLoader,
} from "./parts.tsx";

type Status = {
  name: string | null;
  state: string;
  start_options: StartOption[];
};
type Data = {
  every: Status;
  /** The project's own values, when one is picked. */
  own: Status | null;
  projects: { id: string; title: string }[];
};

/** What an option is when it is not set here. */
function inherited(o: StartOption, { every, own }: Data) {
  const text = (value: unknown) => o.choices.find((c) => c.id === value)?.label;
  if (!own) {
    return `Default (${text((o as StartOption & { default?: string }).default)})`;
  }
  const shared = every.start_options.find((e) => e.id === o.id);
  return `As every project (${text(shared?.value ?? o.value)})`;
}

export function Host(props: TabProps) {
  const { ctx } = props;
  // Read by the loader too, which outlives a choice.
  const [picked] = useState({ project: "" });
  const loader = useTabLoader<Data>(props, async () => {
    const { project } = picked;
    const [every, own, projects] = await Promise.all([
      ctx.api.read("host.status"),
      project ? ctx.api.read("host.status", { job: project }) : null,
      ctx.api
        .read("job.list", { type: "project", limit: 200 })
        .then((r) => r.result.items)
        .catch(() => []),
    ]);
    return {
      rev: every.rev,
      result: { every: every.result, own: own?.result ?? null, projects },
    };
  });
  const save = async (id: string, value: string) => {
    await ctx.run(
      "host.setOptions",
      {
        options: { [id]: value || null },
        ...(picked.project ? { project: picked.project } : {}),
      },
      { thing: "the start options" },
    );
    await loader.refetch();
  };
  return (
    <Loaded loader={loader}>
      {(data) => {
        const { every, own, projects } = data;
        const options = (own ?? every).start_options;
        return (
          <>
            <Panel
              title={every.name ?? "No host"}
              note="The app your agent sessions run in."
              tools={
                <State tone={every.state === "ready" ? "ok" : "warn"}>
                  {every.state}
                </State>
              }
            />
            <Panel
              title="How sessions you start open"
              note="These apply to sessions you start from the dashboard or the command line, not to workers an orchestrator starts."
            >
              {options.length === 0 ? (
                <p className="px-muted">
                  {every.name ?? "This host"} offers no choices.
                </p>
              ) : (
                <Setting id="pt-host-for" label="For">
                  <select
                    id="pt-host-for"
                    value={picked.project}
                    onChange={(e) => {
                      picked.project = e.target.value;
                      loader.changed();
                      void loader.refetch();
                    }}
                  >
                    <option value="">Every project</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title}
                      </option>
                    ))}
                  </select>
                </Setting>
              )}
              {options.map((o) => {
                const set = own ? o.from === "project" : o.from !== "host";
                return (
                  <Setting
                    key={o.id}
                    id={`pt-host-${o.id}`}
                    label={o.label}
                    help={o.help}
                  >
                    <select
                      id={`pt-host-${o.id}`}
                      data-px-write=""
                      value={set ? o.value : ""}
                      onChange={(e) => void save(o.id, e.target.value)}
                    >
                      <option value="">{inherited(o, data)}</option>
                      {o.choices.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                  </Setting>
                );
              })}
            </Panel>
          </>
        );
      }}
    </Loaded>
  );
}

// What agents may send, and when they ask first: each integration's mode,
// actions, projects and auto-send rules. A looser setting asks for a confirm
// that quotes what it trusts.

import { type ReactNode, useId, useState } from "react";
import { refSystem } from "../../../plexus/src/dashboard/shell/assets/card/refs.js";
import {
  actionModes,
  confirmLines,
  inheritedMode,
  loosening,
  loosens,
  MODES,
  type Mode,
  type OutletPolicy,
  policyArgs,
  ruleExpired,
  TRUST,
  withRule,
} from "../../../plexus/src/dashboard/shell/assets/settings-data.js";
import { Loaded } from "../loader.tsx";
import type { ViewContext } from "../types.ts";
import { Panel, type TabProps, useTabLoader, Write } from "./parts.tsx";
import type { Schemas } from "./rule.ts";
import { askLoosening, openRule } from "./rule-form.tsx";

type Project = { id: string; title: string };
type Outlet = OutletPolicy & { schemas: Schemas; off: boolean };
type Data = { outlets: Outlet[]; projects: Project[] };
type Props = {
  outlet: Outlet;
  actions: string[];
  ctx: ViewContext;
  refetch: () => Promise<void>;
};

const ModeSelect = (props: {
  label: string;
  id?: string;
  modes: Mode[];
  value: string;
  /** The choice that sets nothing. */
  inherit?: Mode;
  onChange: (value: string) => void;
}) => (
  <select
    id={props.id}
    aria-label={props.label}
    data-mode={props.value || props.inherit}
    value={props.value}
    onChange={(e) => props.onChange(e.target.value)}
  >
    {props.inherit && <option value="">inherit ({props.inherit})</option>}
    {props.modes.map((m) => (
      <option key={m}>{m}</option>
    ))}
  </select>
);

const Heads = ({ names }: { names: string[] }) => (
  <thead>
    <tr>
      {names.map((n) => (
        <th key={n}>{n}</th>
      ))}
    </tr>
  </thead>
);

/** A part of an outlet that saves on its own. */
const Group = (props: {
  name: string;
  title: string;
  empty: string | false;
  tools?: ReactNode;
  children: ReactNode;
}) => (
  // biome-ignore lint/a11y/useSemanticElements: a fieldset draws a frame
  <div className="pt-group" role="group" aria-label={props.name}>
    <header>
      <h3>{props.title}</h3>
      {props.empty && <p className="px-muted">{props.empty}</p>}
      {props.tools}
    </header>
    {props.children}
  </div>
);

/** The modes that differ for one project. Each change saves at once. */
function Projects(props: Props & { projects: Project[] }) {
  const { outlet, actions, projects, ctx, refetch } = props;
  const [picked, setPicked] = useState({ project: "", action: "", mode: "" });
  const project = picked.project || (projects[0]?.id ?? "");
  const action = picked.action || (actions[0] ?? "");
  const modes = actionModes(outlet, action);
  const mode = (modes.find((m) => m === picked.mode) ?? modes[0]) as Mode;
  /** Null takes the project's own mode away. */
  const change = async (id: string, name: string, next: Mode | null) => {
    const shared = outlet.actions[name] ?? inheritedMode(outlet, name);
    const was = outlet.projects?.[id]?.[name] ?? shared;
    const now = next ?? shared;
    if (loosens(was, now)) {
      const moved = { outlet: outlet.outlet, action: name, from: was, to: now };
      const line = `Project ${id}: ${confirmLines([moved])[0]}`;
      if (!(await askLoosening([line]))) return;
    }
    await ctx.run("policy.set", {
      outlet: outlet.outlet,
      project: id,
      actions: { [name]: next },
    });
    await refetch();
  };
  const rows = Object.entries(outlet.projects ?? {}).flatMap(([id, set]) =>
    Object.entries(set).map(([name, m]) => ({ id, name, m })),
  );
  const title = (id: string) => projects.find((p) => p.id === id)?.title ?? id;
  return (
    <Group
      name={`Projects ${outlet.outlet}`}
      title="Different for a project"
      empty={rows.length === 0 && "Every project uses the modes above."}
    >
      {rows.length > 0 && (
        <table>
          <Heads names={["Project", "Action", "Mode", ""]} />
          <tbody>
            {rows.map(({ id, name, m }) => (
              <tr key={`${id} ${name}`}>
                <td>{title(id)}</td>
                <td>
                  <code>{name}</code>
                </td>
                <td>{m}</td>
                <td>
                  <Write
                    label={`Remove ${name} for ${title(id)}`}
                    onClick={() => change(id, name, null)}
                  >
                    Remove
                  </Write>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {projects.length > 0 && actions.length > 0 && (
        <div className="pt-tools">
          <select
            aria-label={`Project for ${outlet.outlet}`}
            value={project}
            onChange={(e) => setPicked({ ...picked, project: e.target.value })}
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
          <select
            aria-label={`Project action for ${outlet.outlet}`}
            value={action}
            onChange={(e) => setPicked({ ...picked, action: e.target.value })}
          >
            {actions.map((a) => (
              <option key={a}>{a}</option>
            ))}
          </select>
          <ModeSelect
            label={`Project mode for ${outlet.outlet}`}
            modes={modes}
            value={mode}
            onChange={(m) => setPicked({ ...picked, mode: m })}
          />
          <Write onClick={() => change(project, action, mode)}>
            + Add for project
          </Write>
        </div>
      )}
    </Group>
  );
}

const orAny = (list?: string[]) => (list?.length ? list.join(", ") : "any");

/** The auto-send rules. Each change saves at once. */
function Rules({ outlet, actions, ctx, refetch }: Props) {
  const rules = outlet.auto_when ?? [];
  const now = new Date();
  const edit = (index: number | null) =>
    openRule({ ctx, outlet, actions, index, saved: () => void refetch() });
  const remove = async (index: number) => {
    await ctx.run("policy.set", {
      outlet: outlet.outlet,
      auto_when: withRule(rules, index, null),
    });
    await refetch();
  };
  return (
    <Group
      name={`Rules ${outlet.outlet}`}
      title="Send without approval when"
      empty={rules.length === 0 && "No rules."}
      tools={
        <Write disabled={actions.length === 0} onClick={() => edit(null)}>
          + Add rule
        </Write>
      }
    >
      {rules.length > 0 && (
        <table>
          <Heads
            names={["Name", "Action", "Target", "Jobs", "Until", "Require", ""]}
          />
          <tbody>
            {rules.map((rule, i) => (
              <tr key={rule.name}>
                <td>{rule.name}</td>
                <td>
                  <code>{rule.action}</code>
                </td>
                <td>
                  {Object.entries(rule.target ?? {})
                    .map(([field, globs]) => `${field}: ${orAny(globs)}`)
                    .join("; ") || "any"}
                </td>
                <td>{orAny(rule.jobs)}</td>
                <td>
                  {rule.until ?? "none"}
                  {ruleExpired(rule, now) && (
                    <span className="px-warn-text"> expired</span>
                  )}
                </td>
                <td>{rule.require?.length ? orAny(rule.require) : "none"}</td>
                <td>
                  <div className="pt-tools">
                    <Write
                      label={`Edit rule ${rule.name}`}
                      onClick={() => edit(i)}
                    >
                      Edit
                    </Write>
                    <Write
                      label={`Remove rule ${rule.name}`}
                      onClick={() => remove(i)}
                    >
                      Remove
                    </Write>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Group>
  );
}

/** What the user changed and has not saved; "" is an action that inherits. */
type Edits = {
  mode?: Mode;
  chat?: boolean;
  actions: Record<string, Mode | "">;
};
const NO_EDITS: Edits = { actions: {} };

function OutletPanel(props: Props & { projects: Project[] }) {
  const { outlet, actions, ctx, refetch } = props;
  const [edits, setEdits] = useState(NO_EDITS);
  const id = useId();
  const modes = { ...outlet.actions, ...edits.actions };
  const draft: OutletPolicy = {
    ...outlet,
    mode: edits.mode ?? outlet.mode,
    chat_approval: edits.chat ?? outlet.chat_approval,
    actions: Object.fromEntries(
      Object.entries(modes).filter(([, m]) => m),
    ) as Record<string, Mode>,
  };
  const args = policyArgs(outlet, draft);
  const changed =
    draft.mode !== outlet.mode ||
    draft.chat_approval !== outlet.chat_approval ||
    Object.keys(args.actions).length > 0;
  const save = async () => {
    const looser = loosening(outlet, draft, actions);
    if (looser.length > 0 && !(await askLoosening(confirmLines(looser)))) {
      return;
    }
    if ((await ctx.run("policy.set", args)) === undefined) return;
    await refetch();
    // An edit made while it was being saved stays.
    setEdits((now) => (now === edits ? NO_EDITS : now));
  };
  return (
    <Panel
      name={`Outlet ${outlet.outlet}`}
      title={refSystem(outlet.outlet)}
      note={TRUST[draft.mode]}
      tools={
        <>
          <label htmlFor={`${id}-mode`}>Mode</label>
          <ModeSelect
            id={`${id}-mode`}
            label="Mode"
            modes={MODES}
            value={draft.mode}
            onChange={(mode) => setEdits({ ...edits, mode: mode as Mode })}
          />
          <Write primary disabled={!changed} onClick={save}>
            Save
          </Write>
        </>
      }
    >
      {actions.length > 0 && (
        <ul className="pt-actions">
          {actions.map((name) => {
            const own = draft.actions[name];
            const inherit = inheritedMode(draft, name);
            const now = own ?? inherit;
            return (
              <li key={name}>
                <code>{name}</code>
                <ModeSelect
                  label={`Mode for ${name}`}
                  modes={actionModes(outlet, name)}
                  inherit={inherit}
                  value={own ?? ""}
                  onChange={(mode) =>
                    setEdits({
                      ...edits,
                      actions: { ...edits.actions, [name]: mode as Mode | "" },
                    })
                  }
                />
                {(own || now !== draft.mode) && (
                  <small className="px-muted">{TRUST[now]}</small>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <label className="pt-check">
        <input
          type="checkbox"
          checked={draft.chat_approval}
          onChange={(e) => setEdits({ ...edits, chat: e.target.checked })}
        />
        Chat approval
        <span className={draft.chat_approval ? "px-warn-text" : "px-muted"}>
          {draft.chat_approval
            ? "⚠ an agent's report of your words approves sends"
            : "Off: you approve in the dashboard"}
        </span>
      </label>
      <Projects {...props} />
      <Rules {...props} />
    </Panel>
  );
}

export function Policy(props: TabProps) {
  const { ctx } = props;
  const [all, setAll] = useState(false);
  const loader = useTabLoader<Data>(
    props,
    async () => {
      const items = (
        name: string,
        args: Record<string, unknown>,
        key: string,
      ) =>
        ctx.api
          .read(name, args)
          .then((r) => r.result[key])
          .catch(() => []);
      const [policy, plugins, projects] = await Promise.all([
        ctx.api.read("policy.show"),
        items("plugin.list", {}, "plugins"),
        items("job.list", { type: "project", limit: 200 }, "items"),
      ]);
      const off = new Set(
        plugins
          .filter((p: { state: string }) => p.state === "disabled")
          .map((p: { id: string }) => p.id),
      );
      const outlets = await Promise.all(
        policy.result.outlets.map(async (o: OutletPolicy) => ({
          ...o,
          off: off.has(`integration-${o.outlet}`),
          schemas: Object.fromEntries(
            (
              await items(
                "outbox.catalog",
                { integration: o.outlet },
                "actions",
              )
            ).map((a: { action: string; target_schema: Schemas[string] }) => [
              a.action,
              a.target_schema,
            ]),
          ),
        })),
      );
      return { rev: policy.rev, result: { outlets, projects } };
    },
    /^(config\.changed|plugin\.state)$/,
  );
  return (
    <Loaded loader={loader}>
      {({ outlets, projects }) => {
        const off = outlets.filter((o) => o.off);
        const auto = outlets.filter((o) => o.mode === "auto" && !o.off);
        const shown = all ? outlets : outlets.filter((o) => !o.off);
        return (
          <>
            {auto.length > 0 && (
              <div className="pt-warning" role="alert">
                ⚠ Actions on {auto.map((o) => o.outlet).join(", ")} are sent
                without approval: the outlet's mode is auto.
              </div>
            )}
            {shown.map((o) => (
              <OutletPanel
                key={o.outlet}
                outlet={o}
                actions={[
                  ...new Set([
                    ...Object.keys(o.schemas),
                    ...Object.keys(o.actions),
                  ]),
                ].sort()}
                projects={projects}
                ctx={ctx}
                refetch={loader.refetch}
              />
            ))}
            {shown.length === 0 && (
              <p className="px-muted">No integration that sends is on.</p>
            )}
            {off.length > 0 && !all && (
              <p className="pt-more px-muted">
                Turned off: {off.map((o) => refSystem(o.outlet)).join(", ")}{" "}
                <button type="button" onClick={() => setAll(true)}>
                  Show
                </button>
              </p>
            )}
            <p className="px-muted">
              Send policy is stored in plexus.yaml in the config folder. Agents
              cannot change it; an agent's proposal to change it needs your
              approval.
            </p>
          </>
        );
      }}
    </Loaded>
  );
}

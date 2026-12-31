// The plugins, by what they do, with their settings; and the packages that
// others were installed from.

import { useState } from "react";
import { refSystem } from "../../../plexus/src/dashboard/shell/assets/card/refs.js";
import { loadErrorList } from "../../../plexus/src/dashboard/shell/assets/contributions.js";
import { confirmDialog } from "../../../plexus/src/dashboard/shell/assets/dialog.js";
import {
  type Plugin as Listed,
  logPath,
  type Package,
  pluginNote,
} from "../../../plexus/src/dashboard/shell/assets/package-plan.js";
import { addPackage } from "../../../plexus/src/dashboard/shell/assets/packages.js";
import { Slot } from "../board/parts.tsx";
import { Loaded } from "../loader.tsx";
import {
  Copy,
  Panel,
  plural,
  State,
  type TabProps,
  useTabLoader,
  Write,
} from "./parts.tsx";
import { hasSettings, PluginSettings } from "./plugin-settings.tsx";

export type Plugin = Listed & { oauth?: { client_id_config: string } | null };
type Data = { plugins: Plugin[]; packages: Package[] };

const KINDS: [kind: string, title: string][] = [
  ["integration", "Integrations"],
  ["host", "Agent hosts"],
  ["runtime", "Agent runtimes"],
];

const tone = (state: string) =>
  state === "ready" ? "ok" : state === "disabled" ? "off" : "warn";

function PluginRow(
  props: TabProps & { plugin: Plugin; refetch: () => Promise<void> },
) {
  const { plugin, ctx, refetch } = props;
  const [open, setOpen] = useState(false);
  /** Once opened it stays, so what is typed in it is kept. */
  const [opened, setOpened] = useState(false);
  const { id, state } = plugin;
  const off = state === "disabled";
  const run = async (command: string) => {
    await ctx.run(command, { id }, { thing: `Plugin ${id}` });
    await refetch();
  };
  const action = (label: string, command: string, primary = false) => (
    <Write
      label={`${label} ${id}`}
      primary={primary}
      onClick={() => run(command)}
    >
      {label}
    </Write>
  );
  return (
    <li className="pt-item" data-off={off ? "" : undefined}>
      <div className="pt-line">
        <div className="pt-what">
          <b>{refSystem(id.replace(/^(integration|host|runtime)-/, ""))}</b>
          <span className="px-muted">
            <code>{id}</code>{" "}
            {[plugin.version, pluginNote(plugin)].filter(Boolean).join(" · ")}
          </span>
        </div>
        <State tone={tone(state)}>{state}</State>
        <div className="pt-tools">
          {hasSettings(plugin) && (
            <button
              type="button"
              aria-label={`Settings of ${id}`}
              aria-expanded={open}
              onClick={() => {
                setOpen(!open);
                setOpened(true);
              }}
            >
              Settings
            </button>
          )}
          {off ? (
            action("Enable", "plugin.enable", true)
          ) : (
            <>
              {action("Restart", "plugin.restart")}
              {action("Disable", "plugin.disable")}
            </>
          )}
        </div>
      </div>
      {(plugin.last_error ||
        plugin.crashes_10m > 0 ||
        !!plugin.problems?.length) && (
        <div className="pt-trouble">
          {plugin.problems?.map((problem) => (
            <p key={problem}>{problem}</p>
          ))}
          {plugin.last_error && <p>last error: {plugin.last_error}</p>}
          <p>
            log: <code>{logPath(id)}</code>{" "}
            <Copy text={logPath(id)} label={`Copy log path of ${id}`} />
          </p>
        </div>
      )}
      {opened && (
        <div hidden={!open}>
          <PluginSettings
            {...props}
            restart={() => run("plugin.restart")}
            open={open}
          />
        </div>
      )}
    </li>
  );
}

function Packages(
  props: TabProps & { packages: Package[]; refetch: () => Promise<void> },
) {
  const { ctx, packages, refetch } = props;
  const remove = async (pkg: Package) => {
    const sure = await confirmDialog({
      title: `Remove ${pkg.id}?`,
      content: [
        `Plugins: ${pkg.plugins.join(", ") || "none"}.`,
        `Secrets: ${pkg.secrets.join(", ") || "none"}.`,
      ],
      label: "Remove",
    });
    if (!sure) return;
    await ctx.run("package.remove", { id: pkg.id });
    await refetch();
  };
  return (
    <Panel
      title="Packages"
      note="Plugins, skills and job types from somewhere else."
      tools={
        <Write onClick={() => addPackage(ctx, () => void refetch())}>
          Add package…
        </Write>
      }
    >
      {packages.length === 0 ? (
        <p className="px-muted">No packages are installed.</p>
      ) : (
        <ul className="pt-list">
          {packages.map((pkg) => (
            <li key={pkg.id} className="pt-item">
              <div className="pt-line">
                <div className="pt-what">
                  <b>{pkg.id}</b>
                  <span className="px-muted">
                    {[
                      pkg.version,
                      pkg.source,
                      plural(pkg.plugins.length, "plugin"),
                      plural(pkg.secrets.length, "secret"),
                    ].join(" · ")}
                  </span>
                </div>
                <div className="pt-tools">
                  <Write label={`Remove ${pkg.id}`} onClick={() => remove(pkg)}>
                    Remove
                  </Write>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

export function Plugins(props: TabProps) {
  const { ctx } = props;
  const loader = useTabLoader<Data>(
    props,
    async () => {
      const [plugins, packages] = await Promise.all([
        ctx.api.read("plugin.list"),
        ctx.api.read("package.list"),
      ]);
      return {
        rev: Math.max(plugins.rev, packages.rev),
        result: {
          plugins: plugins.result.plugins,
          packages: packages.result.packages,
        },
      };
    },
    /^(schedule\.run|plugin\.state|config\.changed)$/,
  );
  return (
    <>
      <Slot of="errors" make={loadErrorList} />
      <Loaded loader={loader}>
        {({ plugins, packages }) => (
          <>
            {KINDS.map(([kind, title]) => {
              const own = plugins
                .filter((p) => p.interface === kind)
                .sort(
                  (a, b) =>
                    Number(a.state === "disabled") -
                    Number(b.state === "disabled"),
                );
              return (
                own.length > 0 && (
                  <Panel key={kind} title={title}>
                    <ul className="pt-list">
                      {own.map((p) => (
                        <PluginRow
                          key={p.id}
                          {...props}
                          plugin={p}
                          refetch={loader.refetch}
                        />
                      ))}
                    </ul>
                  </Panel>
                )
              );
            })}
            <Packages {...props} packages={packages} refetch={loader.refetch} />
          </>
        )}
      </Loaded>
    </>
  );
}

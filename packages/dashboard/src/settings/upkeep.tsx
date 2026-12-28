// Storage, Backup and Doctor.

import { useRef, useState } from "react";
import { openBackup } from "../../../plexus/src/dashboard/shell/assets/backup.js";
import { confirmDialog } from "../../../plexus/src/dashboard/shell/assets/dialog.js";
import { timeText } from "../../../plexus/src/dashboard/shell/assets/time.js";
import { showToast } from "../../../plexus/src/dashboard/shell/assets/toasts.js";
import {
  type Finding,
  type StorageReport,
  sizeText,
  sortFindings,
  storageParts,
} from "../../../plexus/src/dashboard/shell/assets/upkeep-data.js";
import { Loaded } from "../loader.tsx";
import {
  Copy,
  Panel,
  plural,
  Setting,
  type TabProps,
  useTabLoader,
  Write,
} from "./parts.tsx";

type Values = Record<string, { value: unknown }>;

const NumberInput = (props: {
  id: string;
  name?: string;
  /** The whole name; the visible label leaves the unit out. */
  label: string;
  value: number;
  step?: string;
  unit: string;
}) => (
  <span className="pt-number">
    <input
      id={props.id}
      name={props.name ?? props.id}
      type="number"
      aria-label={props.label}
      min={props.step ? "0" : "1"}
      step={props.step ?? "1"}
      defaultValue={props.value}
    />
    <span className="px-muted">{props.unit}</span>
  </span>
);

const numberIn = (form: HTMLFormElement | null, name: string) =>
  Number((form?.elements.namedItem(name) as HTMLInputElement | null)?.value);

const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/** What each `retention.<name>_days` keeps. */
const RETENTION = /^retention\.(\w+)_days$/;

export function Storage(props: TabProps) {
  const { ctx } = props;
  const form = useRef<HTMLFormElement>(null);
  const loader = useTabLoader<{ report: StorageReport; values: Values }>(
    props,
    async () => {
      const [report, config] = await Promise.all([
        ctx.api.read("storage.report"),
        ctx.api.read("config.show", { key: "retention" }),
      ]);
      return {
        rev: Math.max(report.rev, config.rev),
        result: { report: report.result, values: config.result.values },
      };
    },
    /^config\.changed$/,
  );
  const saveThreshold = async () => {
    const value = numberIn(form.current, "threshold");
    if (!(value > 0)) return;
    const args = { key: "storage.warn_size_gb", value };
    const saved = await ctx.run("config.set", args);
    if (saved !== undefined) showToast("Warning threshold saved.");
  };
  const saveRetention = async (kept: [string, number][]) => {
    let saved = 0;
    for (const [key, was] of kept) {
      const value = numberIn(form.current, key);
      if (!(value >= 1) || value === was) continue;
      if ((await ctx.run("config.set", { key, value })) === undefined) return;
      saved++;
    }
    if (saved > 0) showToast("Retention saved.");
    await loader.refetch();
  };
  return (
    <section aria-label="Storage">
      <Loaded loader={loader}>
        {({ report, values }) => {
          const parts = storageParts(report);
          const kept = Object.entries(values)
            .filter(([key]) => RETENTION.test(key))
            .map(([key, v]): [string, number] => [key, Number(v.value)]);
          return (
            <form ref={form} onSubmit={(e) => e.preventDefault()}>
              <Panel title="Data folder">
                <p className={report.warn ? "px-warn-text" : undefined}>
                  Data folder {sizeText(report.total)} of{" "}
                  {sizeText(report.threshold)} warning threshold
                </p>
                <div className="px-storage-bar" aria-hidden="true">
                  {parts.map((p) => (
                    <span
                      key={p.label}
                      className={`px-storage-${p.label}`}
                      style={{ width: `${(p.share * 100).toFixed(2)}%` }}
                    />
                  ))}
                </div>
                <ul className="px-storage-legend">
                  {parts.map((p) => (
                    <li key={p.label}>
                      <span className={`px-swatch px-storage-${p.label}`} />
                      {p.label} {p.text}
                    </li>
                  ))}
                </ul>
                <Setting
                  id="px-storage-threshold"
                  label="Warning threshold"
                  help="Plexus warns once the data folder is larger than this."
                >
                  <NumberInput
                    id="px-storage-threshold"
                    name="threshold"
                    label="Warning threshold (GB)"
                    value={report.threshold / 1e9}
                    step="0.1"
                    unit="GB"
                  />
                  <Write onClick={saveThreshold}>Save threshold</Write>
                </Setting>
              </Panel>
              <Panel
                title="Retention"
                note="How long old files are kept before Plexus deletes them."
                tools={
                  <Write onClick={() => saveRetention(kept)}>
                    Save retention
                  </Write>
                }
              >
                {kept.map(([key, days]) => {
                  const name = RETENTION.exec(key)?.[1] ?? key;
                  const id = `px-retention-${name}`;
                  return (
                    <Setting key={key} id={id} label={capital(name)}>
                      <NumberInput
                        id={id}
                        name={key}
                        label={`${name} days`}
                        value={days}
                        unit="days"
                      />
                    </Setting>
                  );
                })}
              </Panel>
              <Panel title="Reclaim git space">
                <p>
                  Run <code>plexus compact --history</code> in a terminal. It
                  prints a link to the dashboard that shows a dry run first.
                </p>
              </Panel>
            </form>
          );
        }}
      </Loaded>
    </section>
  );
}

type BackupState = { last: string | null; warn: boolean } | undefined;

export function Backup(props: TabProps) {
  const { ctx } = props;
  const form = useRef<HTMLFormElement>(null);
  const loader = useTabLoader<{ backup: BackupState; days: number }>(
    props,
    async () => {
      const key = "backup.warn_after_days";
      const [board, config] = await Promise.all([
        ctx.board(),
        ctx.api.read("config.show", { key }),
      ]);
      return {
        rev: Math.max(board.rev, config.rev),
        result: {
          backup: board.result.backup,
          days: config.result.values[key]?.value ?? 7,
        },
      };
    },
    /^config\.changed$/,
  );
  const save = async () => {
    const value = numberIn(form.current, "days");
    if (!(value >= 1)) return;
    const args = { key: "backup.warn_after_days", value };
    const saved = await ctx.run("config.set", args);
    if (saved !== undefined) showToast("Backup warning saved.");
  };
  return (
    <section aria-label="Backup">
      <Loaded loader={loader}>
        {({ backup, days }) => (
          <form ref={form} onSubmit={(e) => e.preventDefault()}>
            <Panel
              title={
                backup?.last
                  ? `Last backup ${timeText(backup.last)}`
                  : "No backup yet"
              }
              note={
                backup?.last && !backup.warn
                  ? "Covers the data and the config folders."
                  : "A backup is due. It covers the data and the config folders."
              }
              tools={
                <Write
                  primary
                  onClick={() => openBackup(ctx, () => void loader.refetch())}
                >
                  Back up now
                </Write>
              }
            >
              <Setting
                id="px-backup-days"
                label="Warn after"
                help="Plexus reminds you when the last backup is older."
              >
                <NumberInput
                  id="px-backup-days"
                  name="days"
                  label="Warn after (days)"
                  value={days}
                  unit="days"
                />
                <Write onClick={save}>Save</Write>
              </Setting>
            </Panel>
            <Panel title="Restore">
              <p>
                Restore is not offered here. To restore into empty data and
                config folders, run <code>plexus restore &lt;dir&gt;</code> in a
                terminal.
              </p>
            </Panel>
          </form>
        )}
      </Loaded>
    </section>
  );
}

const MARK = { error: "Error", warn: "Warning", info: "Info" };

const FindingRow = ({ finding: f }: { finding: Finding }) => (
  <li
    className="pt-item pt-finding"
    data-finding={f.severity === "info" ? undefined : f.severity}
    data-severity={f.severity}
  >
    <b>{MARK[f.severity]}</b>
    <div>
      <p>{f.message}</p>
      {f.fix && (
        <p className="pt-fix">
          Fix: <code>{f.fix}</code> <Copy text={f.fix} />
        </p>
      )}
    </div>
  </li>
);

export function Doctor(props: TabProps) {
  const { ctx } = props;
  const [all, setAll] = useState(false);
  const loader = useTabLoader<{ findings: Finding[] }>(props, () =>
    ctx.api.read("doctor.run"),
  );
  const restart = async () => {
    const sure = await confirmDialog({
      title: "Restart server?",
      content: ["The page reconnects when the server is back."],
      label: "Restart",
    });
    if (sure) void ctx.run("server.restart");
  };
  return (
    <section aria-label="Doctor">
      <Panel
        title="Checks"
        tools={
          <button type="button" onClick={() => void loader.refetch()}>
            Run now
          </button>
        }
      >
        <Loaded loader={loader}>
          {({ findings }) => {
            const { shown, info } = sortFindings(findings);
            const list = (items: Finding[]) => (
              <ul className="pt-list">
                {items.map((f) => (
                  <FindingRow key={`${f.check} ${f.message}`} finding={f} />
                ))}
              </ul>
            );
            return (
              <>
                {shown.length > 0 ? list(shown) : <p>No errors or warnings.</p>}
                {info.length > 0 && (
                  <p className="pt-more">
                    <span className="px-muted">
                      {plural(info.length, "info finding")}
                    </span>{" "}
                    <button
                      type="button"
                      aria-expanded={all}
                      onClick={() => setAll(!all)}
                    >
                      {all ? "Hide" : "Show all"}
                    </button>
                  </p>
                )}
                {all && list(info)}
              </>
            );
          }}
        </Loaded>
      </Panel>
      <Panel
        title="Server"
        tools={
          <>
            <a className="px-button" href="#/setup">
              Setup checklist
            </a>
            <Write onClick={restart}>Restart server</Write>
          </>
        }
      />
    </section>
  );
}

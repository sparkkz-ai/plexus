// The form of an auto-send rule, and the question asked before the send
// policy gets looser (Settings > Send policy).

import { type InputHTMLAttributes, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  confirmDialog,
  openDialog,
} from "../../../plexus/src/dashboard/shell/assets/dialog.js";
import {
  type OutletPolicy,
  ruleConfirmLine,
  ruleLoosens,
  withRule,
} from "../../../plexus/src/dashboard/shell/assets/settings-data.js";
import type { ViewContext } from "../types.ts";
import {
  actionLabel,
  CONDITIONS,
  conditions,
  type Draft,
  draftOf,
  fieldLabel,
  ruleOf,
  ruleProblem,
  type Schemas,
  sayRule,
  targetFields,
} from "./rule.ts";

type Props = {
  ctx: ViewContext;
  outlet: OutletPolicy & { schemas: Schemas };
  actions: string[];
  /** The rule being edited, or null for a new one. */
  index: number | null;
  saved: () => void;
};

/** Asks before a change that lets more go; `lines` say what it trusts. */
export const askLoosening = (lines: string[]) =>
  confirmDialog({
    title: "Loosen send policy?",
    content: lines,
    label: "Confirm",
  });

/** Opens the form to add a rule or edit one. */
export function openRule(props: Props) {
  const { outlet, index } = props;
  const el = document.createElement("div");
  const root = createRoot(el);
  const dialog = openDialog({
    title:
      index === null
        ? "Send without approval"
        : `Edit rule ${outlet.auto_when?.[index]?.name}`,
    content: [el],
    onClose: () => root.unmount(),
  });
  root.render(<RuleForm {...props} close={dialog.close} />);
}

const Field = (
  props: { label: string } & InputHTMLAttributes<HTMLInputElement>,
) => {
  const { label, ...input } = props;
  return (
    <label className="px-field">
      <span>{label}</span>
      <input spellCheck={false} {...input} />
    </label>
  );
};

function RuleForm(props: Props & { close: () => void }) {
  const { ctx, outlet, actions, index, saved, close } = props;
  const { schemas } = outlet;
  const rules = outlet.auto_when ?? [];
  const before = index === null ? null : (rules[index] ?? null);
  const others = rules.filter((_, i) => i !== index).map((r) => r.name);
  const [draft, setDraft] = useState(() => draftOf(before, actions[0] ?? ""));
  const [error, setError] = useState("");
  const set = (change: Partial<Draft>) => setDraft({ ...draft, ...change });
  const { action } = draft;
  const fields = targetFields(action, before, schemas);
  const rule = ruleOf(draft, before, schemas, others);

  const save = async (form: HTMLFormElement) => {
    // A date typed in part reads as no date, which would be no limit.
    const problem = form.checkValidity()
      ? ruleProblem(rule, others)
      : "Until is not a full date";
    setError(problem ?? "");
    if (problem) return;
    const line = ruleConfirmLine(outlet.outlet, rule);
    if (ruleLoosens(before, rule) && !(await askLoosening([line]))) return;
    const args = {
      outlet: outlet.outlet,
      auto_when: withRule(rules, index, rule),
    };
    if ((await ctx.run("policy.set", args)) === undefined) return;
    close();
    saved();
  };

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save(e.currentTarget);
      }}
    >
      <label className="px-field">
        <span>Action</span>
        <select
          value={action}
          onChange={(e) => set({ action: e.target.value })}
        >
          {[...new Set([...actions, action])].map((a) => (
            <option key={a} value={a}>
              {actionLabel(a)}
            </option>
          ))}
        </select>
      </label>
      {fields.length > 0 && (
        <div className="pt-rule-row">
          {fields.map((k) => (
            <Field
              key={k}
              label={fieldLabel(k)}
              value={draft.target[k] ?? ""}
              onChange={(e) =>
                set({ target: { ...draft.target, [k]: e.target.value } })
              }
            />
          ))}
        </div>
      )}
      <p className="pt-rule-hint px-muted">
        Empty means any. <code>*</code> stands for one part of a name, as in{" "}
        <code>my-org/*</code>; <code>**</code> also crosses a <code>/</code>.
        Put a comma between several.
      </p>
      {conditions(action, before).map((c) => (
        <label key={c} className="pt-check">
          <input
            type="checkbox"
            checked={draft.require.includes(c)}
            onChange={(e) =>
              set({
                require: e.target.checked
                  ? [...draft.require, c]
                  : draft.require.filter((r) => r !== c),
              })
            }
          />
          Only if {CONDITIONS[c] ?? c}
        </label>
      ))}
      <details className="pt-rule-more">
        <summary>
          More limits <small className="px-muted">(jobs, end date, name)</small>
        </summary>
        <Field
          label="Only for these jobs"
          placeholder="any job"
          value={draft.jobs}
          onChange={(e) => set({ jobs: e.target.value })}
        />
        <div className="pt-rule-row">
          <Field
            label="Until"
            type="date"
            value={draft.until}
            onChange={(e) => set({ until: e.target.value })}
          />
          <Field
            label="Rule name"
            value={draft.name ?? rule.name}
            onChange={(e) => set({ name: e.target.value })}
          />
        </div>
      </details>
      <p className="pt-rule-say" aria-live="polite">
        {sayRule(rule, fields)}.
      </p>
      <p className="px-warn-text" role="alert">
        {error}
      </p>
      <div className="px-actions">
        <button type="submit" className="px-primary" data-px-write="">
          {before ? "Save" : "Add rule"}
        </button>
        <button type="button" onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  );
}

// What the Settings tabs are made of.

import { type ReactNode, useEffect, useState } from "react";
import { confirmDialog } from "../../../plexus/src/dashboard/shell/assets/dialog.js";
import { showToast } from "../../../plexus/src/dashboard/shell/assets/toasts.js";
import { Loader } from "../loader.tsx";
import type { ViewContext } from "../types.ts";

/** A tab: its props are what every tab gets. */
export type TabProps = {
  ctx: ViewContext;
  query: Record<string, string>;
  /** Calls `fn` on refetch, and on events of a type that `types` matches. */
  watch: (fn: () => void, types?: RegExp) => () => void;
};

/** Reads a tab's data, now and whenever the page asks for it again. */
export function useTabLoader<T>(
  { watch }: TabProps,
  read: () => Promise<{ result: T; rev: number }>,
  events?: RegExp,
): Loader<T> {
  const [loader] = useState(() => new Loader(read));
  useWatch(watch, loader.refetch, events);
  return loader;
}

export function useWatch(
  watch: TabProps["watch"],
  fn: () => void,
  events?: RegExp,
) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per tab
  useEffect(() => {
    fn();
    return watch(fn, events);
  }, []);
}

/** A box with a heading, and buttons at its right. */
export function Panel(props: {
  title?: ReactNode;
  /** The accessible name, when it is not the title. */
  name?: string;
  note?: ReactNode;
  tools?: ReactNode;
  children?: ReactNode;
}) {
  const { title, name, note, tools, children } = props;
  return (
    <section
      className="pt-panel"
      aria-label={name ?? (typeof title === "string" ? title : undefined)}
    >
      {(title || tools) && (
        <header className="pt-panel-head">
          <div>
            {title && <h2>{title}</h2>}
            {note && <p className="px-muted">{note}</p>}
          </div>
          {tools && <div className="pt-tools">{tools}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

/** A setting: what it is at the left, its control at the right. */
export const Setting = (props: {
  label: string;
  id: string;
  help?: ReactNode;
  children: ReactNode;
}) => (
  <div className="pt-setting">
    <div>
      <label htmlFor={props.id}>{props.label}</label>
      {props.help && <p className="px-muted">{props.help}</p>}
    </div>
    <div className="pt-tools">{props.children}</div>
  </div>
);

export type Tone = "ok" | "warn" | "off";

/** A state in a word, with a dot in its colour. */
export const State = (props: {
  tone: Tone;
  testId?: string;
  children: ReactNode;
}) => (
  <span className="pt-state" data-tone={props.tone} data-testid={props.testId}>
    {props.children}
  </span>
);

/** A button that changes something. */
export function Write(props: {
  children: ReactNode;
  label?: string;
  primary?: boolean;
  disabled?: boolean;
  onClick: () => unknown;
}) {
  return (
    <button
      type="button"
      className={props.primary ? "px-primary" : undefined}
      data-px-write=""
      aria-label={props.label}
      disabled={props.disabled}
      onClick={() => void props.onClick()}
    >
      {props.children}
    </button>
  );
}

export function Copy({ text, label }: { text: string; label?: string }) {
  const copy = () =>
    void navigator.clipboard
      ?.writeText(text)
      .then(() => showToast("Copied."))
      .catch(() => {});
  return (
    <button type="button" aria-label={label} onClick={copy}>
      Copy
    </button>
  );
}

export const plural = (n: number, word: string) =>
  `${n} ${word}${n === 1 ? "" : "s"}`;

type Secret = { name: string; present: boolean; backend?: string };

/** A secret: whether it is set, and the ways to change it. Never its value. */
export function SecretRow(props: {
  secret: Secret;
  ctx: ViewContext;
  required: boolean;
  /** Who uses it. */
  usedBy: string[];
  /** The user's own name for it. */
  label?: string;
  showUse?: boolean;
  onChanged: () => unknown;
}) {
  const { secret, ctx, required, usedBy, onChanged } = props;
  const { name, present, backend } = secret;
  const [entering, setEntering] = useState(false);
  const remove = async () => {
    const sure = await confirmDialog({
      title: `Remove ${name}?`,
      content: [`Plugins that use it: ${usedBy.join(", ") || "none"}.`],
      label: "Remove",
    });
    if (sure && (await ctx.run("secret.delete", { name })) !== undefined) {
      await onChanged();
    }
  };
  return (
    <li className="pt-item" data-testid={`secret-${name}`}>
      <div className="pt-line">
        <div className="pt-what">
          {props.label && <b>{props.label}</b>}
          <code>{name}</code>
          {props.showUse && (
            <span className="px-muted">{usedBy.join(", ")}</span>
          )}
        </div>
        <State
          tone={present ? "ok" : required ? "warn" : "off"}
          testId={`secret-state-${name}`}
        >
          {present
            ? `set${backend === "env" ? " (environment)" : ""}`
            : required
              ? "missing"
              : "not set"}
        </State>
        <div className="pt-tools">
          {!entering && (
            <Write
              label={`${present ? "Replace" : "Set"} ${name}`}
              onClick={() => setEntering(true)}
            >
              {present ? "Replace" : "Set"}
            </Write>
          )}
          {present && (
            <Write label={`Remove ${name}`} onClick={remove}>
              Remove
            </Write>
          )}
        </div>
      </div>
      {entering && (
        <SecretEntry
          name={name}
          ctx={ctx}
          onDone={async (saved) => {
            if (saved) await onChanged();
            setEntering(false);
          }}
        />
      )}
    </li>
  );
}

/** Where a value is typed. It leaves the page as soon as it is sent. */
function SecretEntry(props: {
  name: string;
  ctx: ViewContext;
  onDone: (saved: boolean) => void;
}) {
  const { name, ctx, onDone } = props;
  const save = async (form: HTMLFormElement) => {
    const field = form.elements.namedItem("value") as HTMLInputElement;
    if (field.value === "") return;
    const args = { name, value: field.value };
    let done: unknown;
    try {
      done = await ctx.run("secret.set", args, { thing: `Secret ${name}` });
    } finally {
      field.value = "";
      args.value = "";
    }
    if (done === undefined) return;
    showToast(`Secret ${name} saved. The plugin restarts.`);
    onDone(true);
  };
  return (
    <form
      className="pt-entry"
      onSubmit={(e) => {
        e.preventDefault();
        void save(e.currentTarget);
      }}
    >
      <input
        ref={(el) => el?.focus()}
        name="value"
        type="password"
        autoComplete="off"
        aria-label={`Value for ${name}`}
      />
      <button
        type="submit"
        className="px-primary"
        data-px-write=""
        aria-label={`Save ${name}`}
      >
        Save
      </button>
      <button type="button" onClick={() => onDone(false)}>
        Cancel
      </button>
    </form>
  );
}

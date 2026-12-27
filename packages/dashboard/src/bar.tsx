// The buttons under an item: always in view, one main button.

import { type ReactNode, useEffect, useId, useState } from "react";
import { useOffline } from "./parts.tsx";

/** How long a new item is on screen before its main button works, in ms. */
const SETTLE_MS = 600;

/** A button that asks for a note first. */
export type Choice = {
  label: string;
  question: string;
  confirm: string;
  /** Said when the note is empty; absent when it may be. */
  required?: string;
  run: (note: string) => Promise<void>;
};

export type BarProps = {
  /** The hash of what is shown. */
  version: string;
  /** `ready` is false until what is shown has been checked. */
  primary?: { label: string; ready: boolean; run: () => Promise<void> };
  onEdit?: () => void;
  choice?: Choice;
  /** Set while the item is being edited. */
  edit?: { save: string; run: () => Promise<void>; cancel: () => void };
  children?: ReactNode;
};

export function Bar(props: BarProps) {
  const { version, primary, onEdit, choice, edit } = props;
  const offline = useOffline();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [settled, setSettled] = useState("");
  const id = useId();
  // The second click of a double-click must not approve the item that
  // follows, nor content that has just changed.
  useEffect(() => {
    const timer = setTimeout(() => setSettled(version), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [version]);

  const off = {
    disabled: busy || offline,
    title: offline ? "Plexus server is not reachable" : undefined,
  };

  async function once(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  }

  if (edit) {
    return (
      <div className="pa-bar" data-actions="">
        <button
          type="button"
          className="pa-primary"
          {...off}
          onClick={() => void once(edit.run)}
        >
          {edit.save}
        </button>
        <button type="button" onClick={edit.cancel}>
          Cancel
        </button>
      </div>
    );
  }
  if (choice && note !== null) {
    const send = () => {
      const text = note.trim();
      if (!text && choice.required) setError(choice.required);
      else void once(() => choice.run(text));
    };
    return (
      <div className="pa-bar pa-bar-note" data-actions="">
        <label htmlFor={id}>{choice.question}</label>
        <textarea
          id={id}
          rows={2}
          // biome-ignore lint/a11y/noAutofocus: opened by the user's click
          autoFocus
          value={note}
          aria-describedby={`${id}-error`}
          onChange={(e) => {
            setNote(e.target.value);
            setError("");
          }}
        />
        <p id={`${id}-error`} className="pa-error" aria-live="polite">
          {error}
        </p>
        <div className="pa-buttons">
          <button type="button" className="pa-primary" {...off} onClick={send}>
            {choice.confirm}
          </button>
          <button type="button" onClick={() => setNote(null)}>
            Cancel
          </button>
        </div>
      </div>
    );
  }
  if (!primary && !onEdit && !choice && !props.children) return null;
  return (
    <div className="pa-bar" data-actions="">
      {primary && (
        <button
          type="button"
          className="pa-primary"
          {...off}
          disabled={off.disabled || !primary.ready || settled !== version}
          onClick={() => void once(primary.run)}
        >
          {primary.label}
        </button>
      )}
      {onEdit && (
        <button type="button" {...off} onClick={onEdit}>
          Edit
        </button>
      )}
      {choice && (
        <button
          type="button"
          {...off}
          onClick={() => {
            setNote("");
            setError("");
          }}
        >
          {choice.label}
        </button>
      )}
      {props.children}
    </div>
  );
}

export const REJECT = {
  label: "Reject…",
  question: "What should change?",
  confirm: "Send back",
  required: "Write a short note so the agent knows what to change.",
};

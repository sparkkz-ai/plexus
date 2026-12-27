// The buttons under a waiting item: always in view, one main button.

import { useEffect, useId, useState } from "react";
import { useOffline } from "./parts.tsx";

/** How long a new item is on screen before Approve works, in milliseconds. */
const SETTLE_MS = 600;

export type BarProps = {
  /** The hash of what is shown. */
  version: string;
  approve: string;
  /** False until what is shown has been checked. */
  ready: boolean;
  editing: boolean;
  /** Absent when there is nothing to edit. */
  onEdit?: () => void;
  saveLabel: string;
  onApprove: () => Promise<void>;
  onReject: (note: string) => Promise<void>;
  onSave: () => Promise<void>;
  onCancelEdit: () => void;
};

export function Bar(props: BarProps) {
  const offline = useOffline();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [settled, setSettled] = useState("");
  const id = useId();
  // The second click of a double-click must not approve the item that
  // follows, nor content that has just changed.
  useEffect(() => {
    const timer = setTimeout(() => setSettled(props.version), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [props.version]);
  const title = offline ? "Plexus server is not reachable" : undefined;

  async function once(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  }

  function sendBack() {
    const text = (note ?? "").trim();
    if (!text) {
      setError("Write a short note so the agent knows what to change.");
      return;
    }
    void once(() => props.onReject(text));
  }

  if (props.editing) {
    return (
      <div className="pa-bar" data-actions="">
        <button
          type="button"
          className="pa-primary"
          disabled={busy || offline}
          title={title}
          onClick={() => void once(props.onSave)}
        >
          {props.saveLabel}
        </button>
        <button type="button" onClick={props.onCancelEdit}>
          Cancel
        </button>
      </div>
    );
  }
  if (note !== null) {
    return (
      <div className="pa-bar pa-bar-note" data-actions="">
        <label htmlFor={id}>What should change?</label>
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
          <button
            type="button"
            className="pa-primary"
            disabled={busy || offline}
            title={title}
            onClick={sendBack}
          >
            Send back
          </button>
          <button type="button" onClick={() => setNote(null)}>
            Cancel
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="pa-bar" data-actions="">
      <button
        type="button"
        className="pa-primary"
        disabled={busy || offline || !props.ready || settled !== props.version}
        title={title}
        onClick={() => void once(props.onApprove)}
      >
        {props.approve}
      </button>
      {props.onEdit && (
        <button
          type="button"
          disabled={busy || offline}
          title={title}
          onClick={props.onEdit}
        >
          Edit
        </button>
      )}
      <button
        type="button"
        disabled={busy || offline}
        title={title}
        onClick={() => {
          setNote("");
          setError("");
        }}
      >
        Reject…
      </button>
    </div>
  );
}

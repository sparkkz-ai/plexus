// Pieces every React screen shares.

import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { ApiError } from "../../plexus/src/dashboard/shell/assets/api.js";
import { renderMarkdown } from "../../plexus/src/dashboard/shell/assets/chat/markdown.js";
import { errorText } from "../../plexus/src/dashboard/shell/assets/errors.js";

/** Whether the server cannot be reached; the page shell keeps the flag. */
export function useOffline(): boolean {
  const isOffline = () =>
    document.documentElement.hasAttribute("data-px-offline");
  const [offline, setOffline] = useState(isOffline);
  useEffect(() => {
    const root = document.documentElement;
    const read = () => setOffline(root.hasAttribute("data-px-offline"));
    const observer = new MutationObserver(read);
    observer.observe(root, { attributeFilter: ["data-px-offline"] });
    read();
    return () => observer.disconnect();
  }, []);
  return offline;
}

/** Markdown drawn by the page's own safe renderer: raw HTML stays text. */
export function Markdown({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.replaceChildren(renderMarkdown(text));
  }, [text]);
  return <div ref={ref} />;
}

/** A link for an `http(s)` address, else the text alone. */
export function SafeLink({ url, text }: { url: unknown; text?: string }) {
  const address = String(url ?? "");
  return /^https?:\/\//i.test(address) ? (
    <a href={address} target="_blank" rel="noopener noreferrer">
      {text ?? address}
    </a>
  ) : (
    <span>{text ?? address}</span>
  );
}

export function Warning({ children }: { children: ReactNode }) {
  return (
    <div className="pa-warning">
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
        <path
          d="M12 4 2.8 20h18.4zM12 10v4.5M12 17.2v.3"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <div>{children}</div>
    </div>
  );
}

/** What went wrong, in the page's usual words. */
export function failure(err: unknown): string {
  if (!(err instanceof ApiError)) return String(err);
  const errors = (err.details as { errors?: { message: string }[] })?.errors;
  return errors?.length
    ? errors.map((e) => e.message).join(" ")
    : errorText(err, { retryAfter: err.retryAfter });
}

export const isConflict = (err: unknown): err is ApiError =>
  err instanceof ApiError && err.code === "conflict";

/**
 * Calls `onChange` when the version of the item on screen changes. The
 * returned function says whether the next change is the user's own.
 */
export function useChanged(
  version: string,
  onChange: () => void,
): (mine: boolean) => void {
  const seen = useRef(version);
  const own = useRef(false);
  const notify = useRef(onChange);
  notify.current = onChange;
  useEffect(() => {
    if (seen.current === version) return;
    seen.current = version;
    if (!own.current) notify.current();
    own.current = false;
  }, [version]);
  return (mine) => {
    own.current = mine;
  };
}

/** A labelled text field: a box of `rows` lines, or one line without. */
export function Field(props: {
  label: string;
  value: string;
  rows?: number;
  mono?: boolean;
  onChange: (text: string) => void;
}) {
  const id = useId();
  const common = {
    id,
    value: props.value,
    className: props.mono ? "pa-mono" : undefined,
    spellCheck: !props.mono,
  };
  return (
    <>
      <label htmlFor={id}>{props.label}</label>
      {props.rows ? (
        <textarea
          {...common}
          rows={props.rows}
          onChange={(e) => props.onChange(e.target.value)}
        />
      ) : (
        <input
          {...common}
          type="text"
          onChange={(e) => props.onChange(e.target.value)}
        />
      )}
    </>
  );
}

// The pieces a job's popup is made of: parts that fold, long lists, links to
// files, and text the user edits in place.

import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ApiError } from "../../../plexus/src/dashboard/shell/assets/api.js";
import { fileLink } from "../../../plexus/src/dashboard/shell/assets/card/files.js";
import {
  limited,
  partKey,
  partOpen,
} from "../../../plexus/src/dashboard/shell/assets/card/model.js";
import { renderMarkdown } from "../../../plexus/src/dashboard/shell/assets/chat/markdown.js";
import { saveEdit } from "../../../plexus/src/dashboard/shell/assets/conflict.js";
import { errorText } from "../../../plexus/src/dashboard/shell/assets/errors.js";
import { showToast } from "../../../plexus/src/dashboard/shell/assets/toasts.js";
import { Icon, Slot } from "../board/parts.tsx";
import type { ViewContext } from "../types.ts";
import type { Job } from "./types.ts";

/** The parts the user opened or closed: part name to open. */
const PARTS_KEY = "px.card.parts";

/** An object kept in `localStorage`, or `{}`. */
export function stored(key: string): Record<string, unknown> {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value;
    }
  } catch {
    // The page works without localStorage.
  }
  return {};
}

export function store(key: string, value: Record<string, unknown>) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // The page works without localStorage.
  }
}

export type Fold = { open: boolean; toggle: () => void; expand: () => void };

/** Whether a part is open. The user's own choice is kept; an edit's is not. */
export function useFold(name: string, type: string): Fold {
  const [open, setOpen] = useState(() =>
    partOpen(name, stored(PARTS_KEY), type),
  );
  return {
    open,
    toggle() {
      setOpen(!open);
      store(PARTS_KEY, { ...stored(PARTS_KEY), [partKey(name, type)]: !open });
    },
    expand: () => setOpen(true),
  };
}

/** A titled part of the popup; its name folds it. */
export function Part(props: {
  name: string;
  fold: Fold;
  count?: string | number | null;
  tools?: ReactNode;
  children: ReactNode;
}) {
  const { name, fold, count, tools, children } = props;
  const id = useId();
  return (
    <section
      className="px-card-part"
      data-section={name}
      data-open={fold.open ? "" : undefined}
    >
      <header>
        <h3>
          <button
            type="button"
            className="px-part-toggle"
            aria-expanded={fold.open}
            aria-controls={id}
            onClick={fold.toggle}
          >
            <span className="px-part-mark" aria-hidden="true" />
            {name}
            {count ? (
              <>
                {" "}
                <span className="px-part-count">{count}</span>
              </>
            ) : null}
          </button>
        </h3>
        {tools}
      </header>
      <div className="px-part-body" id={id} hidden={!fold.open}>
        {children}
      </div>
    </section>
  );
}

/** A part with nothing to edit in it. */
export function ListPart(props: {
  name: string;
  type: string;
  count?: string | number | null;
  children: ReactNode;
}) {
  const { type, ...rest } = props;
  return <Part {...rest} fold={useFold(props.name, type)} />;
}

/** The button at the right of a part or a row. */
export function PartButton(props: {
  icon: Parameters<typeof Icon>[0]["name"];
  children: ReactNode;
  title?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="px-part-button"
      title={props.title}
      data-px-write=""
      onClick={props.onClick}
    >
      <Icon name={props.icon} size={16} />
      {props.children}
    </button>
  );
}

/** The first rows of a long list, and a button for the rest. */
export function useLimited<T>(items: T[], limit: number) {
  const [all, setAll] = useState(false);
  const { shown, hidden } = limited(items, limit, all);
  const more = hidden > 0 && (
    <button type="button" className="px-more" onClick={() => setAll(true)}>
      Show all ({items.length})
    </button>
  );
  return { shown, more };
}

/** A job's Markdown: hard-wrapped lines join into one paragraph. */
export function Prose({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    ref.current?.replaceChildren(
      ...renderMarkdown(text, { softBreaks: true }).childNodes,
    );
  }, [text]);
  return <div ref={ref} className="px-md" />;
}

/** Opens a file in the user's editor. */
export const FileLink = (
  props: { path: string } & Parameters<typeof fileLink>[1],
) => (
  <Slot
    className="px-inline-slot"
    of={`${props.path} ${props.label}`}
    make={() => fileLink(props.path, props)}
  />
);

/** Focuses a field when it appears. */
export function useFocus<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => ref.current?.focus(), []);
  return ref;
}

function report(err: unknown) {
  if (!(err instanceof ApiError) || err.status === 401) return;
  showToast(errorText({ ...err, message: err.message }), { error: true });
}

/** A text of a job, edited in place of it. */
export function TextEdit(props: {
  ctx: ViewContext;
  job: Job;
  label: string;
  text: string;
  /** One line, which Enter alone saves. */
  line?: boolean;
  command: string;
  /** What names the text, such as its section. */
  args: Record<string, unknown>;
  read: (job: Job) => string | null | undefined;
  what: string;
  /** Saved or cancelled. */
  onDone: () => void;
  /** Draws what was saved. */
  refetch: () => Promise<void>;
}) {
  const { ctx, label, line, onDone } = props;
  // What the user started from: a change made meanwhile is a conflict.
  const [{ job, text }] = useState(props);
  const box = useFocus<HTMLInputElement & HTMLTextAreaElement>();
  const save = async () => {
    const out = await saveEdit(
      {
        command: props.command,
        args: { id: job.id, ...props.args, text: box.current?.value ?? "" },
        expectRev: job.rev,
        current: async () => {
          const reply = await ctx.api.read("job.show", { id: job.id });
          return String(props.read(reply.result) ?? "");
        },
        what: props.what,
        job: job.id,
      },
      report,
    );
    if (out.status === "failed") return;
    await props.refetch();
    onDone();
  };
  const field = {
    ref: box,
    "aria-label": label,
    "data-px-edit": "",
    defaultValue: text,
    onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey || line)) return;
      e.preventDefault();
      void save();
    },
  };
  return (
    <>
      {line ? (
        <input type="text" {...field} />
      ) : (
        <textarea rows={8} {...field} />
      )}
      <div className="px-actions">
        <button type="button" onClick={() => void save()}>
          Save
        </button>
        <button type="button" onClick={onDone}>
          Cancel
        </button>
      </div>
    </>
  );
}

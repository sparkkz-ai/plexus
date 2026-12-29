// The questions about a job, at the bottom of its popup: one box that asks
// whoever knows most (`job.ask`), and the answers (`job.conversation`). It
// folds down to one line while the user reads the rest of the popup.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  openLabel,
  openSession,
} from "../../../plexus/src/dashboard/shell/assets/board/focus.js";
import { showMenu } from "../../../plexus/src/dashboard/shell/assets/board/menu.js";
import { takeAsk } from "../../../plexus/src/dashboard/shell/assets/card/ask.js";
import { createResize } from "../../../plexus/src/dashboard/shell/assets/resize.js";
import { showToast } from "../../../plexus/src/dashboard/shell/assets/toasts.js";
import { Icon, Slot } from "../board/parts.tsx";
import { type Loader, useLoader } from "../loader.tsx";
import type { ViewContext } from "../types.ts";
import type { Host } from "./lists.tsx";
import { Prose } from "./parts.tsx";

type To = "worker" | "job_orchestrator" | "orchestrator" | "quick";
type Target = { to: To; session: string | null; name: string | null };
type Item = {
  id: string;
  /** For an answer, the question it answers. */
  question: string | null;
  to: To;
  session: string | null;
  body: string;
  created: string;
  state: "waiting" | "answered" | "closed" | null;
};
export type Talk = { targets: Target[]; items: Item[] };

const WHO: Record<To, { name: string; help: string }> = {
  worker: {
    name: "Interactive worker",
    help: "Working on this job now. It may finish its current step first.",
  },
  job_orchestrator: {
    name: "Job orchestrator",
    help: "Runs this job and reads its workers' reports.",
  },
  orchestrator: {
    name: "Plexus orchestrator",
    help: "Knows every job, with less detail on each.",
  },
  quick: {
    name: "Read-only session",
    help: "Reads the card and the code. Interrupts nobody.",
  },
};

const targetName = (target: Target) =>
  target.to === "quick" && !target.session
    ? "New read-only session"
    : WHO[target.to].name;

const inSentence = (to: To) =>
  WHO[to].name.toLowerCase().replace("plexus", "Plexus");

/** The top edge of the box, which sets its height. The popup's bottom edge can
    be the window's, with no room to drag a corner down. */
const boxBorder = () => {
  const border: HTMLElement = createResize({
    panel: () =>
      border.closest(".px-ask-box")?.querySelector("textarea") ?? border,
    side: "height",
    label: "Question height",
    className: "px-ask-resize",
    key: "px.ask.height",
    property: "--px-ask-set",
    min: 44,
    max: 1000,
    usual: 44,
  });
  return border;
};

function Message({ item }: { item: Item }) {
  if (item.question) {
    return (
      <div className="px-ask-message">
        <small className="px-muted">{WHO[item.to].name}</small>
        <Prose text={item.body} />
      </div>
    );
  }
  return (
    <>
      <div className="px-ask-message" data-mine="">
        {item.body}
      </div>
      {item.state !== "answered" && (
        <p className="px-muted px-ask-state">
          {item.state === "closed"
            ? "The session ended without answering."
            : `Waiting for the ${inSentence(item.to)}…`}
        </p>
      )}
    </>
  );
}

export function Conversation(props: {
  job: string;
  ctx: ViewContext;
  talk: Loader<Talk>;
  frame: HTMLElement;
  host: Host;
}) {
  const { job, ctx, frame, host } = props;
  const talk = useLoader(props.talk);
  const { targets, items } = talk.data ?? { targets: [], items: [] };
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  /** The user's pick, kept while it can be asked. */
  const [picked, setPicked] = useState<To | null>(null);
  /** The last message the user has seen; null until the first load. */
  const [seen, setSeen] = useState<string | null>(null);
  const area = useRef<HTMLElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  const who = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const target = targets.find((t) => t.to === picked) ?? targets[0] ?? null;
  const newest = items.at(-1);
  const newestId = newest?.id ?? "";
  const isNew =
    !open && seen !== null && !!newest?.question && newestId !== seen;

  useEffect(() => {
    if (talk.data && (open || seen === null)) setSeen(newestId);
  }, [talk.data, open, seen, newestId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: each new message
  useLayoutEffect(() => {
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight;
  }, [open, talk.data]);

  useEffect(() => {
    if (takeAsk(job)) box.current?.focus();
  }, [job]);

  // A click elsewhere in the popup folds it down.
  useEffect(() => {
    const click = (e: Event) => {
      const at = e.target as Node;
      // A menu item or a redrawn button is gone from the page by now.
      if (!at.isConnected || area.current?.contains(at)) return;
      setOpen(false);
      if (area.current?.contains(document.activeElement)) box.current?.blur();
    };
    frame.addEventListener("click", click);
    return () => frame.removeEventListener("click", click);
  }, [frame]);

  const choose = () => {
    const at = who.current?.getBoundingClientRect();
    if (!at) return;
    showMenu({
      x: at.left,
      y: at.bottom + 2,
      label: "Who to ask",
      returnFocus: () => who.current,
      items: targets.map((t) => ({
        label: `${targetName(t)}${t === target ? " ✓" : ""}`,
        write: false,
        run: () => setPicked(t.to),
      })),
    });
  };

  const send = async () => {
    const question = box.current?.value.trim();
    if (!question || sending) return;
    setSending(true);
    const res = await ctx.run(
      "job.ask",
      { id: job, question, ...(target ? { to: target.to } : {}) },
      { thing: `the question about ${job}` },
    );
    setSending(false);
    // A failure shows as a toast; the question stays to try again.
    if (res && box.current?.value.trim() === question) box.current.value = "";
    if (res?.instructions) showToast(res.instructions);
    await talk.refetch();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: focusing the box does the same
    // biome-ignore lint/a11y/useKeyWithClickEvents: focusing the box does the same
    <section
      ref={area}
      className="px-ask"
      aria-label="Ask about this job"
      data-open={open ? "" : undefined}
      onClick={() => setOpen(true)}
    >
      <button
        type="button"
        className="px-ask-last"
        aria-label="Show the conversation"
        hidden={open || !newest}
        onClick={() => box.current?.focus()}
      >
        <Icon name="chat" size={18} />
        <span>{newest?.body.split("\n", 1)[0]}</span>
        <b className="px-ask-new" hidden={!isNew}>
          New answer
        </b>
        <Icon name="up" size={18} />
      </button>
      <div ref={thread} className="px-ask-thread" aria-live="polite">
        {items.map((item) => (
          <Message key={item.id} item={item} />
        ))}
      </div>
      <div className="px-ask-to">
        Ask
        <button
          ref={who}
          type="button"
          className="px-ask-who"
          aria-haspopup="menu"
          onClick={choose}
        >
          <span>{target && targetName(target)}</span>
          <Icon name="open" size={16} />
        </button>
        <span className="px-muted px-ask-help">
          {target && WHO[target.to].help}
        </span>
        <button
          type="button"
          className="px-part-button px-ask-go"
          hidden={!target?.session}
          onClick={() => {
            if (!target?.session) return;
            const thing = `${targetName(target)} of ${job}`;
            void openSession(ctx, target.session, thing);
          }}
        >
          <Icon name="session" size={16} />
          <span>{openLabel(host)}</span>
        </button>
        <button
          type="button"
          className="px-icon-button"
          aria-label="Minimise the conversation"
          title="Minimise"
          onClick={(e) => {
            // It is inside the area whose click opens it.
            e.stopPropagation();
            setOpen(false);
          }}
        >
          <Icon name="open" size={18} />
        </button>
      </div>
      <div className="px-ask-box">
        <Slot of="border" make={boxBorder} className="px-inline-slot" />
        <textarea
          ref={box}
          rows={1}
          maxLength={8000}
          placeholder="Where is this up to?"
          aria-label={`Question about ${job}`}
          data-px-draft=""
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) {
              return;
            }
            e.preventDefault();
            void send();
          }}
        />
        <button
          type="button"
          className="px-ask-send"
          data-px-write=""
          disabled={sending}
          onClick={() => void send()}
        >
          Ask
        </button>
      </div>
    </section>
  );
}

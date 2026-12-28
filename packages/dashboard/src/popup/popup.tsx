// The popup over the board, `#/card/<id>`: a job or an inbox item.

import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { readHost } from "../../../plexus/src/dashboard/shell/assets/board/focus.js";
import { rememberUrls } from "../../../plexus/src/dashboard/shell/assets/card/links.js";
import { Loader } from "../loader.tsx";
import type { ViewContext } from "../types.ts";
import type { Talk } from "./conversation.tsx";
import { type InboxItem, ItemPopup } from "./item.tsx";
import { JobPopup, type JobState } from "./job.tsx";
import type { Job, JobData } from "./types.ts";
import "./popup.css";

// Drafts are not listed: the server discards one nobody submitted.
const OPEN_ACTIONS = ["submitted", "sending", "failed"];
const JOB_EVENTS = /^(job|message|action|reminder|session)\./;

type Event = { type: string; job: string | null };

/** Draws the popup of `id` in `el`, the body of the page's popup frame. */
export function mount(el: HTMLElement, id: string, ctx: ViewContext) {
  const at = id.indexOf(":");
  const show = id.slice(0, at) === "job" ? jobPopup : itemPopup;
  const { popup, refetch, events } = show(el, id.slice(at + 1), ctx);
  const frame = el.closest(".px-popup") ?? el;
  const root = createRoot(el);
  root.render(popup);
  refetch();
  return {
    refetch,
    events,
    /** Whether closing the popup would lose typed text. */
    unsaved: () =>
      [
        ...frame.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
          "[data-px-edit], [data-px-draft]",
        ),
      ].some((field) => field.value !== field.defaultValue),
    unmount: () => root.unmount(),
  };
}

type Shown = {
  popup: ReactNode;
  refetch: () => void;
  events: (events: Event[]) => void;
};

function itemPopup(_el: HTMLElement, id: string, ctx: ViewContext): Shown {
  const loader = new Loader<InboxItem>(() =>
    ctx.api.read("inbox.show", { id }),
  );
  return {
    popup: <ItemPopup id={id} ctx={ctx} loader={loader} />,
    refetch: () => void loader.refetch(),
    events(events) {
      if (events.some((e) => e.type.startsWith("inbox."))) {
        void loader.refetch();
      }
    },
  };
}

function jobPopup(el: HTMLElement, id: string, ctx: ViewContext): Shown {
  const state: JobState = {
    refreshing: false,
    host: { name: "the agent host", focus: "none" },
  };
  let refreshed = false;
  const loader = new Loader<JobData>(async () => {
    const reply = await ctx.api.read("job.show", { id });
    if (reply.result.type === "project" && !refreshed) {
      refreshed = true;
      state.refreshing = true;
      // The tracker's items only; the project's orchestrator is not asked.
      void ctx
        .run("project.refresh", { job: id, ask: false }, { thing: id })
        .then(() => {
          state.refreshing = false;
          loader.changed();
          void loader.refetch();
        });
    }
    return { ...reply, result: await withRest(ctx, reply.result) };
  });
  const talk = new Loader<Talk>(() => ctx.api.read("job.conversation", { id }));
  void readHost(ctx.api).then((host) => {
    state.host = host;
    loader.changed();
  });
  return {
    popup: (
      <JobPopup
        id={id}
        ctx={ctx}
        loader={loader}
        state={state}
        talk={talk}
        frame={el.closest<HTMLElement>(".px-popup") ?? el}
      />
    ),
    refetch() {
      void loader.refetch();
      void talk.refetch();
    },
    events(events) {
      // An answer may come without the job's name.
      if (events.some((e) => /^(message|session)\./.test(e.type))) {
        void talk.refetch();
      }
      if (events.some((e) => e.job === id && JOB_EVENTS.test(e.type))) {
        void loader.refetch();
      }
    },
  };
}

/** What the popup shows beside the job; a part that cannot be read is empty. */
async function withRest(ctx: ViewContext, job: Job): Promise<JobData> {
  const items = (name: string, args: Record<string, unknown>) =>
    ctx.api
      .read(name, args)
      .then((r) => r.result.items ?? [])
      .catch(() => []);
  const [refs, outbox, reminders, types] = await Promise.all([
    job.refs.length > 0 ? items("ref.get", { refs: job.refs }) : [],
    items("outbox.list", { job: job.id, state: OPEN_ACTIONS }),
    items("reminder.list", { job: job.id }),
    ctx.api
      .read("jobType.list")
      .then((r) => r.result.types.map((t: { name: string }) => t.name))
      .catch(() => []),
  ]);
  rememberUrls(refs);
  return { job, refs, outbox, reminders, types };
}

// src/popup/popup.tsx
import { createRoot } from "./react.js";
import { readHost } from "/assets/board/focus.js";
import { rememberUrls } from "/assets/card/links.js";

// src/loader.tsx
import { useSyncExternalStore } from "./react.js";
import {
  ApiError,
  NetworkError
} from "/assets/api.js";
import { Fragment, jsx, jsxs } from "./react.js";
var LOADING_AFTER_MS = 150;
var Loader = class {
  phase = "wait";
  data = null;
  error = null;
  #read;
  #rev = -1;
  #drawn = "";
  #seq = 0;
  #version = 0;
  #listeners = /* @__PURE__ */ new Set();
  constructor(read) {
    this.#read = read;
  }
  subscribe = (listener) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  version = () => this.#version;
  changed() {
    this.#version++;
    for (const listener of this.#listeners) listener();
  }
  /** Reads again; what is on screen stays until the answer is here. */
  refetch = async () => {
    const mine = ++this.#seq;
    const timer = setTimeout(() => {
      if (mine !== this.#seq || this.phase !== "wait") return;
      this.phase = "loading";
      this.changed();
    }, LOADING_AFTER_MS);
    try {
      const { result, rev } = await this.#read();
      if (mine !== this.#seq || rev < this.#rev) return;
      this.#rev = rev;
      const now = JSON.stringify(result);
      if (this.phase === "ready" && now === this.#drawn) return;
      this.#drawn = now;
      this.data = result;
      this.error = null;
      this.phase = "ready";
      this.changed();
    } catch (err) {
      if (mine === this.#seq) this.#fail(err);
    } finally {
      clearTimeout(timer);
    }
  };
  retry = () => {
    this.phase = "wait";
    this.changed();
    void this.refetch();
  };
  #fail(err) {
    if (err instanceof NetworkError) return;
    if (err instanceof ApiError && err.status === 401) return;
    const code = err instanceof ApiError ? err.code : void 0;
    if (this.phase === "ready" && code !== "not_found") return;
    this.phase = "error";
    this.error = {
      message: err instanceof ApiError ? err.message : String(err),
      code
    };
    this.changed();
  }
};
function useLoader(loader) {
  useSyncExternalStore(loader.subscribe, loader.version);
  return loader;
}
function Loaded(props) {
  const { phase, data, error, retry } = useLoader(props.loader);
  if (phase === "wait") return null;
  return /* @__PURE__ */ jsxs("div", { "data-state": phase, children: [
    phase === "loading" && /* @__PURE__ */ jsxs(Fragment, { children: [
      /* @__PURE__ */ jsx("span", { className: "px-sr", children: "Loading" }),
      /* @__PURE__ */ jsx("div", { className: "px-skeleton", "aria-hidden": "true" }),
      /* @__PURE__ */ jsx("div", { className: "px-skeleton", "aria-hidden": "true" }),
      /* @__PURE__ */ jsx("div", { className: "px-skeleton", "aria-hidden": "true" })
    ] }),
    phase === "error" && error?.code === "not_found" && /* @__PURE__ */ jsxs(Fragment, { children: [
      /* @__PURE__ */ jsx("p", { children: "Not found" }),
      /* @__PURE__ */ jsx("a", { href: "#/board", children: "Back to the Board" })
    ] }),
    phase === "error" && error?.code !== "not_found" && /* @__PURE__ */ jsxs(Fragment, { children: [
      /* @__PURE__ */ jsx("p", { className: "px-error-message", children: error?.message }),
      error?.code && /* @__PURE__ */ jsx("p", { className: "px-error-code", children: /* @__PURE__ */ jsx("code", { children: error.code }) }),
      /* @__PURE__ */ jsx("button", { type: "button", onClick: retry, children: "Try again" })
    ] }),
    phase === "ready" && data !== null && props.children(data)
  ] });
}

// src/popup/item.tsx
import { isPullRequest } from "/assets/board/start.js";
import { safeUrl } from "/assets/card/links.js";
import { itemActions } from "/assets/inbox.js";
import {
  clockText,
  timeText
} from "/assets/time.js";
import { Fragment as Fragment2, jsx as jsx2, jsxs as jsxs2 } from "./react.js";
var Time = ({ iso, text }) => /* @__PURE__ */ jsx2("time", { dateTime: iso, title: iso, children: text });
var Button = (props) => /* @__PURE__ */ jsx2(
  "button",
  {
    type: "button",
    className: props.primary ? "px-primary" : void 0,
    title: props.title,
    "data-px-write": "",
    onClick: props.onClick,
    children: props.label
  }
);
function Item(props) {
  const { item, ctx, refetch } = props;
  const actions = itemActions(ctx, () => void refetch());
  const [ref] = item.refs;
  const url = safeUrl(item.url);
  const review = isPullRequest(item);
  const boxTitle = `px-external-${item.id}`;
  return /* @__PURE__ */ jsxs2(Fragment2, { children: [
    /* @__PURE__ */ jsxs2("p", { className: "px-muted px-item-meta", children: [
      item.source,
      " \xB7",
      " ",
      ref && url ? /* @__PURE__ */ jsxs2(
        "a",
        {
          className: "px-ref",
          href: url,
          target: "_blank",
          rel: "noopener noreferrer",
          children: [
            ref.id,
            " \u2197"
          ]
        }
      ) : ref && /* @__PURE__ */ jsx2("span", { className: "px-ref", children: ref.id }),
      " ",
      "\xB7 ",
      item.status,
      " \xB7",
      " ",
      /* @__PURE__ */ jsx2(Time, { iso: item.received, text: timeText(item.received) })
    ] }),
    /* @__PURE__ */ jsxs2("div", { className: "px-row-actions", children: [
      item.status === "new" && /* @__PURE__ */ jsxs2(Fragment2, { children: [
        review && /* @__PURE__ */ jsx2(
          Button,
          {
            label: "Start review",
            primary: true,
            onClick: () => void actions.startReview(item)
          }
        ),
        /* @__PURE__ */ jsx2(
          Button,
          {
            label: "Create job\u2026",
            title: "Make a new job from this item",
            primary: !review,
            onClick: () => actions.accept(item)
          }
        ),
        /* @__PURE__ */ jsx2(
          Button,
          {
            label: "Link to job\u2026",
            title: "Add this item to an existing job",
            onClick: () => actions.linkToJob(item)
          }
        ),
        /* @__PURE__ */ jsx2(
          Button,
          {
            label: "Dismiss",
            onClick: () => void actions.dismiss(item)
          }
        ),
        /* @__PURE__ */ jsx2(
          Button,
          {
            label: "Ask orchestrator\u2026",
            onClick: () => actions.ask(item)
          }
        )
      ] }),
      item.status === "dismissed" && /* @__PURE__ */ jsx2(
        Button,
        {
          label: "Bring back",
          onClick: () => void actions.restore(item)
        }
      ),
      item.status === "accepted" && item.job && /* @__PURE__ */ jsx2("a", { href: `#/card/job:${item.job}`, children: "Open job" })
    ] }),
    item.status === "new" && /* @__PURE__ */ jsx2("p", { className: "px-muted px-helper", "data-testid": "inbox-help", children: "Create job\u2026 makes a new job from this item. Link to job\u2026 adds it to an existing job." }),
    /* @__PURE__ */ jsxs2(
      "section",
      {
        className: "px-external",
        "data-testid": "external",
        "aria-labelledby": boxTitle,
        children: [
          /* @__PURE__ */ jsxs2("h3", { id: boxTitle, children: [
            "External content from ",
            item.source
          ] }),
          item.summary && /* @__PURE__ */ jsx2("p", { children: item.summary }),
          item.body && /* @__PURE__ */ jsx2("div", { className: "px-external-body", children: item.body })
        ]
      }
    ),
    item.events.length > 0 && /* @__PURE__ */ jsxs2("section", { "aria-label": "Events", children: [
      /* @__PURE__ */ jsx2("h3", { children: "Events" }),
      /* @__PURE__ */ jsx2("ul", { className: "px-events", children: item.events.map((e) => /* @__PURE__ */ jsxs2("li", { children: [
        /* @__PURE__ */ jsx2(Time, { iso: e.at, text: clockText(e.at) }),
        " ",
        e.text
      ] }, `${e.at} ${e.text}`)) })
    ] })
  ] });
}
function ItemPopup(props) {
  const loader = useLoader(props.loader);
  const item = loader.phase === "ready" ? loader.data : null;
  const url = item && safeUrl(item.url);
  return /* @__PURE__ */ jsxs2(Fragment2, { children: [
    /* @__PURE__ */ jsx2("h2", { id: "px-popup-title", children: url ? /* @__PURE__ */ jsx2(
      "a",
      {
        className: "px-title-link",
        href: url,
        target: "_blank",
        rel: "noopener noreferrer",
        children: item.title
      }
    ) : item?.title ?? `inbox:${props.id}` }),
    /* @__PURE__ */ jsx2("div", { children: /* @__PURE__ */ jsx2(Loaded, { loader, children: (shown) => /* @__PURE__ */ jsx2(Item, { item: shown, ctx: props.ctx, refetch: loader.refetch }) }) })
  ] });
}

// src/popup/job.tsx
import {
  useEffect as useEffect3,
  useLayoutEffect as useLayoutEffect5,
  useMemo,
  useRef as useRef6,
  useState as useState5
} from "./react.js";
import { createPortal } from "./react.js";
import { askWaiting } from "/assets/board/ask.js";
import { labelEditor } from "/assets/board/labels.js";
import {
  buttonText,
  jobButtons,
  runTriage
} from "/assets/board/triage.js";
import {
  glanceLines,
  latestReportPath,
  partKey as partKey2,
  partOrder,
  popupSections,
  projectSections,
  summaryRest,
  viewUrl as viewUrl2
} from "/assets/card/model.js";
import {
  cardRef,
  moreTitle
} from "/assets/card/refs.js";
import {
  callRenderer,
  onRenderers,
  rendererFor
} from "/assets/card/renderers.js";
import {
  reportFields,
  saveFields
} from "/assets/conflict.js";
import {
  actionButtons,
  cardModel
} from "/assets/contributions.js";

// src/board/parts.tsx
import { useLayoutEffect, useRef } from "./react.js";
import { PATHS } from "/assets/icons.js";
import { jsx as jsx3 } from "./react.js";
var Icon = ({ name, size = 22 }) => /* @__PURE__ */ jsx3(
  "svg",
  {
    className: "px-icon",
    viewBox: "0 0 24 24",
    width: size,
    height: size,
    strokeWidth: name === "more" ? 4.5 : void 0,
    "aria-hidden": "true",
    children: /* @__PURE__ */ jsx3("path", { d: PATHS[name] })
  }
);
function Slot(props) {
  const box = useRef(null);
  const { make, of, className } = props;
  useLayoutEffect(() => {
    const made = make();
    box.current?.replaceChildren(...Array.isArray(made) ? made : [made]);
  }, [of]);
  return /* @__PURE__ */ jsx3("div", { ref: box, className: className ?? "px-slot" });
}

// src/popup/conversation.tsx
import { useEffect as useEffect2, useLayoutEffect as useLayoutEffect3, useRef as useRef3, useState as useState2 } from "./react.js";
import {
  openLabel,
  openSession
} from "/assets/board/focus.js";
import { showMenu } from "/assets/board/menu.js";
import { takeAsk } from "/assets/card/ask.js";
import { createResize } from "/assets/resize.js";
import { showToast as showToast2 } from "/assets/toasts.js";

// src/popup/parts.tsx
import {
  useEffect,
  useId,
  useLayoutEffect as useLayoutEffect2,
  useRef as useRef2,
  useState
} from "./react.js";
import { ApiError as ApiError2 } from "/assets/api.js";
import { fileLink } from "/assets/card/files.js";
import {
  limited,
  partKey,
  partOpen
} from "/assets/card/model.js";
import { renderMarkdown } from "/assets/chat/markdown.js";
import { saveEdit } from "/assets/conflict.js";
import { errorText } from "/assets/errors.js";
import { showToast } from "/assets/toasts.js";
import { Fragment as Fragment3, jsx as jsx4, jsxs as jsxs3 } from "./react.js";
var PARTS_KEY = "px.card.parts";
function stored(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value;
    }
  } catch {
  }
  return {};
}
function store(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
  }
}
function useFold(name, type) {
  const [open, setOpen] = useState(
    () => partOpen(name, stored(PARTS_KEY), type)
  );
  return {
    open,
    toggle() {
      setOpen(!open);
      store(PARTS_KEY, { ...stored(PARTS_KEY), [partKey(name, type)]: !open });
    },
    expand: () => setOpen(true)
  };
}
function Part(props) {
  const { name, fold, count, tools, children } = props;
  const id = useId();
  return /* @__PURE__ */ jsxs3(
    "section",
    {
      className: "px-card-part",
      "data-section": name,
      "data-open": fold.open ? "" : void 0,
      children: [
        /* @__PURE__ */ jsxs3("header", { children: [
          /* @__PURE__ */ jsx4("h3", { children: /* @__PURE__ */ jsxs3(
            "button",
            {
              type: "button",
              className: "px-part-toggle",
              "aria-expanded": fold.open,
              "aria-controls": id,
              onClick: fold.toggle,
              children: [
                /* @__PURE__ */ jsx4("span", { className: "px-part-mark", "aria-hidden": "true" }),
                name,
                count ? /* @__PURE__ */ jsxs3(Fragment3, { children: [
                  " ",
                  /* @__PURE__ */ jsx4("span", { className: "px-part-count", children: count })
                ] }) : null
              ]
            }
          ) }),
          tools
        ] }),
        /* @__PURE__ */ jsx4("div", { className: "px-part-body", id, hidden: !fold.open, children })
      ]
    }
  );
}
function ListPart(props) {
  const { type, ...rest } = props;
  return /* @__PURE__ */ jsx4(Part, { ...rest, fold: useFold(props.name, type) });
}
function PartButton(props) {
  return /* @__PURE__ */ jsxs3(
    "button",
    {
      type: "button",
      className: "px-part-button",
      title: props.title,
      "data-px-write": "",
      onClick: props.onClick,
      children: [
        /* @__PURE__ */ jsx4(Icon, { name: props.icon, size: 16 }),
        props.children
      ]
    }
  );
}
function useLimited(items, limit) {
  const [all, setAll] = useState(false);
  const { shown, hidden } = limited(items, limit, all);
  const more = hidden > 0 && /* @__PURE__ */ jsxs3("button", { type: "button", className: "px-more", onClick: () => setAll(true), children: [
    "Show all (",
    items.length,
    ")"
  ] });
  return { shown, more };
}
function Prose({ text }) {
  const ref = useRef2(null);
  useLayoutEffect2(() => {
    ref.current?.replaceChildren(
      ...renderMarkdown(text, { softBreaks: true }).childNodes
    );
  }, [text]);
  return /* @__PURE__ */ jsx4("div", { ref, className: "px-md" });
}
var FileLink = (props) => /* @__PURE__ */ jsx4(
  Slot,
  {
    className: "px-inline-slot",
    of: `${props.path} ${props.label}`,
    make: () => fileLink(props.path, props)
  }
);
function useFocus() {
  const ref = useRef2(null);
  useEffect(() => ref.current?.focus(), []);
  return ref;
}
function report(err) {
  if (!(err instanceof ApiError2) || err.status === 401) return;
  showToast(errorText({ ...err, message: err.message }), { error: true });
}
function TextEdit(props) {
  const { ctx, label, line, onDone } = props;
  const [{ job, text }] = useState(props);
  const box = useFocus();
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
        job: job.id
      },
      report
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
    onKeyDown(e) {
      if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey || line)) return;
      e.preventDefault();
      void save();
    }
  };
  return /* @__PURE__ */ jsxs3(Fragment3, { children: [
    line ? /* @__PURE__ */ jsx4("input", { type: "text", ...field }) : /* @__PURE__ */ jsx4("textarea", { rows: 8, ...field }),
    /* @__PURE__ */ jsxs3("div", { className: "px-actions", children: [
      /* @__PURE__ */ jsx4("button", { type: "button", onClick: () => void save(), children: "Save" }),
      /* @__PURE__ */ jsx4("button", { type: "button", onClick: onDone, children: "Cancel" })
    ] })
  ] });
}

// src/popup/conversation.tsx
import { Fragment as Fragment4, jsx as jsx5, jsxs as jsxs4 } from "./react.js";
var WHO = {
  worker: {
    name: "Interactive worker",
    help: "Working on this job now. It may finish its current step first."
  },
  job_orchestrator: {
    name: "Job orchestrator",
    help: "Runs this job and reads its workers' reports."
  },
  orchestrator: {
    name: "Plexus orchestrator",
    help: "Knows every job, with less detail on each."
  },
  quick: {
    name: "Read-only session",
    help: "Reads the card and the code. Interrupts nobody."
  }
};
var targetName = (target) => target.to === "quick" && !target.session ? "New read-only session" : WHO[target.to].name;
var inSentence = (to) => WHO[to].name.toLowerCase().replace("plexus", "Plexus");
var boxBorder = () => {
  const border = createResize({
    panel: () => border.closest(".px-ask-box")?.querySelector("textarea") ?? border,
    side: "height",
    label: "Question height",
    className: "px-ask-resize",
    key: "px.ask.height",
    property: "--px-ask-set",
    min: 44,
    max: 1e3,
    usual: 44
  });
  return border;
};
function Message({ item }) {
  if (item.question) {
    return /* @__PURE__ */ jsxs4("div", { className: "px-ask-message", children: [
      /* @__PURE__ */ jsx5("small", { className: "px-muted", children: WHO[item.to].name }),
      /* @__PURE__ */ jsx5(Prose, { text: item.body })
    ] });
  }
  return /* @__PURE__ */ jsxs4(Fragment4, { children: [
    /* @__PURE__ */ jsx5("div", { className: "px-ask-message", "data-mine": "", children: item.body }),
    item.state !== "answered" && /* @__PURE__ */ jsx5("p", { className: "px-muted px-ask-state", children: item.state === "closed" ? "The session ended without answering." : `Waiting for the ${inSentence(item.to)}\u2026` })
  ] });
}
function Conversation(props) {
  const { job, ctx, frame, host } = props;
  const talk = useLoader(props.talk);
  const { targets, items } = talk.data ?? { targets: [], items: [] };
  const [open, setOpen] = useState2(false);
  const [sending, setSending] = useState2(false);
  const [picked, setPicked] = useState2(null);
  const [seen, setSeen] = useState2(null);
  const area = useRef3(null);
  const thread = useRef3(null);
  const who = useRef3(null);
  const box = useRef3(null);
  const target = targets.find((t) => t.to === picked) ?? targets[0] ?? null;
  const newest = items.at(-1);
  const newestId = newest?.id ?? "";
  const isNew = !open && seen !== null && !!newest?.question && newestId !== seen;
  useEffect2(() => {
    if (talk.data && (open || seen === null)) setSeen(newestId);
  }, [talk.data, open, seen, newestId]);
  useLayoutEffect3(() => {
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight;
  }, [open, talk.data]);
  useEffect2(() => {
    if (takeAsk(job)) box.current?.focus();
  }, [job]);
  useEffect2(() => {
    const click = (e) => {
      const at = e.target;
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
        label: `${targetName(t)}${t === target ? " \u2713" : ""}`,
        write: false,
        run: () => setPicked(t.to)
      }))
    });
  };
  const send = async () => {
    const question = box.current?.value.trim();
    if (!question || sending) return;
    setSending(true);
    const res = await ctx.run(
      "job.ask",
      { id: job, question, ...target ? { to: target.to } : {} },
      { thing: `the question about ${job}` }
    );
    setSending(false);
    if (res && box.current?.value.trim() === question) box.current.value = "";
    if (res?.instructions) showToast2(res.instructions);
    await talk.refetch();
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: focusing the box does the same
    // biome-ignore lint/a11y/useKeyWithClickEvents: focusing the box does the same
    /* @__PURE__ */ jsxs4(
      "section",
      {
        ref: area,
        className: "px-ask",
        "aria-label": "Ask about this job",
        "data-open": open ? "" : void 0,
        onClick: () => setOpen(true),
        children: [
          /* @__PURE__ */ jsxs4(
            "button",
            {
              type: "button",
              className: "px-ask-last",
              "aria-label": "Show the conversation",
              hidden: open || !newest,
              onClick: () => box.current?.focus(),
              children: [
                /* @__PURE__ */ jsx5(Icon, { name: "chat", size: 18 }),
                /* @__PURE__ */ jsx5("span", { children: newest?.body.split("\n", 1)[0] }),
                /* @__PURE__ */ jsx5("b", { className: "px-ask-new", hidden: !isNew, children: "New answer" }),
                /* @__PURE__ */ jsx5(Icon, { name: "up", size: 18 })
              ]
            }
          ),
          /* @__PURE__ */ jsx5("div", { ref: thread, className: "px-ask-thread", "aria-live": "polite", children: items.map((item) => /* @__PURE__ */ jsx5(Message, { item }, item.id)) }),
          /* @__PURE__ */ jsxs4("div", { className: "px-ask-to", children: [
            "Ask",
            /* @__PURE__ */ jsxs4(
              "button",
              {
                ref: who,
                type: "button",
                className: "px-ask-who",
                "aria-haspopup": "menu",
                onClick: choose,
                children: [
                  /* @__PURE__ */ jsx5("span", { children: target && targetName(target) }),
                  /* @__PURE__ */ jsx5(Icon, { name: "open", size: 16 })
                ]
              }
            ),
            /* @__PURE__ */ jsx5("span", { className: "px-muted px-ask-help", children: target && WHO[target.to].help }),
            /* @__PURE__ */ jsxs4(
              "button",
              {
                type: "button",
                className: "px-part-button px-ask-go",
                hidden: !target?.session,
                onClick: () => {
                  if (!target?.session) return;
                  const thing = `${targetName(target)} of ${job}`;
                  void openSession(ctx, target.session, thing);
                },
                children: [
                  /* @__PURE__ */ jsx5(Icon, { name: "session", size: 16 }),
                  /* @__PURE__ */ jsx5("span", { children: openLabel(host) })
                ]
              }
            ),
            /* @__PURE__ */ jsx5(
              "button",
              {
                type: "button",
                className: "px-icon-button",
                "aria-label": "Minimise the conversation",
                title: "Minimise",
                onClick: (e) => {
                  e.stopPropagation();
                  setOpen(false);
                },
                children: /* @__PURE__ */ jsx5(Icon, { name: "open", size: 18 })
              }
            )
          ] }),
          /* @__PURE__ */ jsxs4("div", { className: "px-ask-box", children: [
            /* @__PURE__ */ jsx5(Slot, { of: "border", make: boxBorder, className: "px-inline-slot" }),
            /* @__PURE__ */ jsx5(
              "textarea",
              {
                ref: box,
                rows: 1,
                maxLength: 8e3,
                placeholder: "Where is this up to?",
                "aria-label": `Question about ${job}`,
                "data-px-draft": "",
                onFocus: () => setOpen(true),
                onKeyDown: (e) => {
                  if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) {
                    return;
                  }
                  e.preventDefault();
                  void send();
                }
              }
            ),
            /* @__PURE__ */ jsx5(
              "button",
              {
                type: "button",
                className: "px-ask-send",
                "data-px-write": "",
                disabled: sending,
                onClick: () => void send(),
                children: "Ask"
              }
            )
          ] })
        ]
      }
    )
  );
}

// src/popup/lists.tsx
import { useRef as useRef4, useState as useState3 } from "./react.js";
import {
  openLabel as openLabel2,
  openSession as openSession2
} from "/assets/board/focus.js";
import { showMenu as showMenu2 } from "/assets/board/menu.js";
import { openStartRun } from "/assets/board/start-run.js";
import { ZONE_HELP } from "/assets/card/files.js";
import {
  filesInOrder,
  relatedFiles,
  runFiles,
  viewUrl,
  wholeSeconds
} from "/assets/card/model.js";
import { shortId } from "/assets/dom.js";
import {
  modeParts,
  runModes
} from "/assets/run-mode.js";
import {
  clockText as clockText2,
  timeText as timeText2
} from "/assets/time.js";
import { Fragment as Fragment5, jsx as jsx6, jsxs as jsxs5 } from "./react.js";
var FILES_SHOWN = 8;
var RUNS_SHOWN = 5;
var NOTES_SHOWN = 8;
function Files({ job }) {
  const all = filesInOrder(relatedFiles(job));
  const { shown, more } = useLimited(all, FILES_SHOWN);
  return /* @__PURE__ */ jsxs5(ListPart, { name: "Files", type: job.type, count: all.length, children: [
    /* @__PURE__ */ jsx6("ul", { className: "px-files", children: shown.map((f) => /* @__PURE__ */ jsxs5("li", { className: "px-file-row", "data-file-row": f.path, children: [
      /* @__PURE__ */ jsx6("span", { className: "px-file-label", title: f.label, children: f.label }),
      f.view && /* @__PURE__ */ jsxs5(
        "a",
        {
          className: "px-file-view px-file-btn",
          href: viewUrl(f.path) ?? void 0,
          target: "_blank",
          rel: "noopener noreferrer",
          "aria-label": `View ${f.label}`,
          children: [
            /* @__PURE__ */ jsx6(Icon, { name: "view", size: 16 }),
            "View"
          ]
        }
      ),
      /* @__PURE__ */ jsx6(
        FileLink,
        {
          path: f.path,
          label: "Edit",
          icon: "edit",
          missing: "Not written yet"
        }
      )
    ] }, f.path)) }),
    more,
    /* @__PURE__ */ jsxs5("p", { className: "px-muted px-zone-legend", "data-testid": "zone-legend", children: [
      "View opens the file here, in a new tab. Edit opens it in your editor.",
      " ",
      /* @__PURE__ */ jsx6("span", { className: "px-chip px-zone", children: "server" }),
      " ",
      ZONE_HELP.server
    ] })
  ] });
}
function GoButton(props) {
  const { job, ctx, live, host } = props;
  const button = useRef4(null);
  const go = (s) => void openSession2(ctx, s.id, `Session ${s.name ?? s.role} of ${job.id}`);
  const choose = () => {
    const at = button.current?.getBoundingClientRect();
    if (live.length === 1 || !at) return go(live[0]);
    showMenu2({
      x: at.left,
      y: at.bottom + 2,
      label: `Sessions of ${job.id}`,
      returnFocus: () => button.current,
      items: live.map((s) => ({
        label: s.name ?? s.role,
        write: false,
        run: () => go(s)
      }))
    });
  };
  return /* @__PURE__ */ jsxs5(
    "button",
    {
      ref: button,
      type: "button",
      className: "px-part-button",
      "data-testid": "go-to-session",
      title: openLabel2(host),
      onClick: choose,
      children: [
        /* @__PURE__ */ jsx6(Icon, { name: "session", size: 16 }),
        "Go to"
      ]
    }
  );
}
function Sessions(props) {
  const { job, ctx, host } = props;
  const [all, setAll] = useState3(false);
  const rows = job.sessions ?? [];
  const open = rows.filter((s) => s.state !== "ended");
  const ended = rows.filter((s) => s.state === "ended");
  const modes = runModes(job.runs ?? [], job.id);
  const start = (label) => /* @__PURE__ */ jsx6(
    PartButton,
    {
      icon: "add",
      title: "Start a session you talk to",
      onClick: () => openStartRun(ctx, job.id, "interactive"),
      children: label
    }
  );
  const text = (s) => [
    s.role,
    s.run && `run ${s.run}`,
    ...modeParts(s, modes),
    s.state,
    s.host,
    s.started && `since ${clockText2(s.started)}`
  ].filter(Boolean).join(" \xB7 ");
  return /* @__PURE__ */ jsxs5(
    Part,
    {
      name: "Sessions",
      fold: useFold("Sessions", job.type),
      count: open.length > 0 ? `${open.length} live` : null,
      tools: open.length > 0 ? /* @__PURE__ */ jsx6(GoButton, { job, ctx, live: open, host }) : start("Start"),
      children: [
        open.length === 0 && !all && /* @__PURE__ */ jsx6("p", { className: "px-muted", children: "No live sessions" }),
        /* @__PURE__ */ jsx6("ul", { className: "px-files", children: (all ? [...open, ...ended] : open).map((s) => /* @__PURE__ */ jsxs5("li", { className: "px-part-row", children: [
          /* @__PURE__ */ jsx6("span", { children: text(s) }),
          s.state !== "ended" && /* @__PURE__ */ jsx6(GoButton, { job, ctx, live: [s], host })
        ] }, s.id)) }),
        open.length > 0 && /* @__PURE__ */ jsxs5("p", { className: "px-part-row", children: [
          /* @__PURE__ */ jsx6("span", { className: "px-muted", children: "Need a second session?" }),
          start("Another")
        ] }),
        /* @__PURE__ */ jsxs5("p", { className: "px-part-foot", children: [
          !all && ended.length > 0 && /* @__PURE__ */ jsxs5(
            "button",
            {
              type: "button",
              className: "px-more",
              onClick: () => setAll(true),
              children: [
                "Show ended (",
                ended.length,
                ")"
              ]
            }
          ),
          /* @__PURE__ */ jsx6("a", { href: `#/sessions?job=${job.id}`, children: "Sessions \u2197" })
        ] })
      ]
    }
  );
}
var sameRef = (a, b) => a?.system === b?.system && a?.kind === b?.kind && a?.id === b?.id;
function Links({ job, refs }) {
  if (job.refs.length === 0) return null;
  return /* @__PURE__ */ jsx6(ListPart, { name: "Links", type: job.type, count: job.refs.length, children: /* @__PURE__ */ jsx6("ul", { className: "px-rows", children: job.refs.map((ref) => {
    const info = refs.find((i) => sameRef(i.ref, ref));
    return /* @__PURE__ */ jsxs5("li", { children: [
      /* @__PURE__ */ jsxs5("span", { className: "px-muted", children: [
        ref.kind,
        " "
      ] }),
      info?.url ? /* @__PURE__ */ jsxs5("a", { href: info.url, target: "_blank", rel: "noopener", children: [
        ref.id,
        " \u2197"
      ] }) : /* @__PURE__ */ jsx6("b", { children: ref.id }),
      info?.title && ` ${info.title}`,
      [info?.state, ref.role].filter(Boolean).map((x) => /* @__PURE__ */ jsx6("span", { className: "px-chip", children: x }, x))
    ] }, `${ref.system}:${ref.kind}:${ref.id}`);
  }) }) });
}
function Outbox({ job, outbox }) {
  if (outbox.length === 0) return null;
  return /* @__PURE__ */ jsx6(ListPart, { name: "Outbox", type: job.type, count: outbox.length, children: /* @__PURE__ */ jsx6("ul", { className: "px-rows", children: outbox.map((a) => /* @__PURE__ */ jsxs5("li", { children: [
    `${a.summary ?? `${a.integration} ${a.action}`} \xB7 ${a.state} \xB7 ${clockText2(a.updated)} \xB7 ${shortId(a.id)} `,
    /* @__PURE__ */ jsx6("a", { href: `#/approvals/action:${a.id}`, children: "Review" })
  ] }, a.id)) }) });
}
function RunRow({ job, ctx, run }) {
  const [shown, setShown] = useState3(
    null
  );
  const folder = `jobs/${job.id}/runs/${run.run}`;
  const show = async (what) => {
    if (shown?.what === what) return setShown(null);
    const full = await ctx.run(
      "run.show",
      { job: job.id, run: run.run },
      { read: true }
    );
    if (full) setShown({ what, run: full });
  };
  const button = (what) => /* @__PURE__ */ jsx6(
    "button",
    {
      type: "button",
      "aria-expanded": shown?.what === what,
      onClick: () => void show(what),
      children: what
    }
  );
  const time = run.started && `${timeText2(run.started)}\u2013${run.ended ? clockText2(run.ended) : ""}`;
  return /* @__PURE__ */ jsxs5("div", { className: "px-run", "data-run": run.run, children: [
    /* @__PURE__ */ jsxs5("p", { className: "px-run-line", children: [
      /* @__PURE__ */ jsxs5("b", { children: [
        "Run ",
        run.run
      ] }),
      ` \xB7 ${[run.status, time, run.tier].filter(Boolean).join(" \xB7 ")} `,
      button("Brief"),
      run.status !== "running" && button("Report"),
      button("Files")
    ] }),
    /* @__PURE__ */ jsxs5("div", { className: "px-run-detail", children: [
      shown?.what === "Brief" && /* @__PURE__ */ jsxs5(Fragment5, { children: [
        /* @__PURE__ */ jsx6(Prose, { text: shown.run.brief ?? "" }),
        /* @__PURE__ */ jsx6(FileLink, { path: `${folder}/brief.md` })
      ] }),
      shown?.what === "Report" && (shown.run.report ? /* @__PURE__ */ jsxs5(Fragment5, { children: [
        /* @__PURE__ */ jsxs5("p", { children: [
          "Report: ",
          shown.run.report.result
        ] }),
        /* @__PURE__ */ jsx6(Prose, { text: shown.run.report.body ?? "" }),
        /* @__PURE__ */ jsx6(FileLink, { path: `${folder}/report.md` })
      ] }) : /* @__PURE__ */ jsx6("p", { className: "px-muted", children: "No report yet" })),
      shown?.what === "Files" && /* @__PURE__ */ jsx6("ul", { children: runFiles(job.id, shown.run).map((f) => /* @__PURE__ */ jsxs5("li", { children: [
        f.name,
        " ",
        f.path && /* @__PURE__ */ jsx6(FileLink, { path: f.path })
      ] }, f.path ?? f.name)) })
    ] })
  ] });
}
function Runs({ job, ctx }) {
  const all = job.runs ?? [];
  const { shown, more } = useLimited(all, RUNS_SHOWN);
  if (all.length === 0) return null;
  return /* @__PURE__ */ jsxs5(ListPart, { name: "Runs", type: job.type, count: all.length, children: [
    /* @__PURE__ */ jsx6("div", { className: "px-runs", children: shown.map((run) => /* @__PURE__ */ jsx6(RunRow, { job, ctx, run }, run.run)) }),
    more
  ] });
}
function Notes({ job, ctx }) {
  const names = job.notes ?? [];
  const { shown, more } = useLimited(names, NOTES_SHOWN);
  const [note, setNote] = useState3(null);
  if (names.length === 0) return null;
  const read = async (name) => {
    const reply = await ctx.run(
      "job.show",
      { id: job.id, note: name },
      { read: true }
    );
    if (reply?.note) setNote(reply.note);
  };
  return /* @__PURE__ */ jsxs5(ListPart, { name: "Notes", type: job.type, count: names.length, children: [
    /* @__PURE__ */ jsx6("ul", { className: "px-files", children: shown.map((name) => /* @__PURE__ */ jsxs5("li", { className: "px-note-row", children: [
      /* @__PURE__ */ jsx6("span", { className: "px-file-label", title: name, children: name }),
      /* @__PURE__ */ jsx6("button", { type: "button", onClick: () => void read(name), children: "Read" }),
      /* @__PURE__ */ jsx6(FileLink, { path: `jobs/${job.id}/notes/${name}` })
    ] }, name)) }),
    more,
    /* @__PURE__ */ jsx6("div", { className: "px-note", children: note && /* @__PURE__ */ jsxs5(Fragment5, { children: [
      /* @__PURE__ */ jsx6("h4", { children: note.name }),
      /* @__PURE__ */ jsx6(Prose, { text: note.text })
    ] }) })
  ] });
}
var AddForm = (props) => /* @__PURE__ */ jsxs5("div", { className: "px-field", children: [
  props.children,
  /* @__PURE__ */ jsx6("button", { type: "button", onClick: props.onAdd, children: "Add" }),
  /* @__PURE__ */ jsx6("button", { type: "button", onClick: props.onCancel, children: "Cancel" })
] });
function Reminders(props) {
  const { job, ctx, reminders, refetch } = props;
  const fold = useFold("Reminders", job.type);
  const [adding, setAdding] = useState3(false);
  return /* @__PURE__ */ jsxs5(
    Part,
    {
      name: "Reminders",
      fold,
      count: reminders.length,
      tools: /* @__PURE__ */ jsx6(
        PartButton,
        {
          icon: "add",
          onClick: () => {
            fold.expand();
            setAdding(true);
          },
          children: "Add"
        }
      ),
      children: [
        /* @__PURE__ */ jsx6("ul", { children: reminders.map((r) => /* @__PURE__ */ jsxs5("li", { children: [
          `${timeText2(r.at)}  ${r.text}  `,
          /* @__PURE__ */ jsx6(
            "button",
            {
              type: "button",
              "data-px-write": "",
              onClick: async () => {
                const done = await ctx.run("reminder.done", { id: r.id });
                if (done !== void 0) void refetch();
              },
              children: "Done"
            }
          )
        ] }, r.id)) }),
        adding && /* @__PURE__ */ jsx6(
          NewReminder,
          {
            job,
            ctx,
            refetch,
            onDone: () => setAdding(false)
          }
        )
      ]
    }
  );
}
function NewReminder(props) {
  const { job, ctx, refetch, onDone } = props;
  const at = useFocus();
  const text = useRef4(null);
  const add = async () => {
    const what = text.current?.value.trim();
    if (!at.current?.value || !what) return;
    const saved = await ctx.run("reminder.add", {
      job: job.id,
      at: wholeSeconds(new Date(at.current.value)),
      text: what
    });
    if (saved === void 0) return;
    onDone();
    void refetch();
  };
  return /* @__PURE__ */ jsxs5(AddForm, { onAdd: () => void add(), onCancel: onDone, children: [
    /* @__PURE__ */ jsx6("input", { ref: at, type: "datetime-local", "aria-label": "When", "data-px-edit": "" }),
    /* @__PURE__ */ jsx6("input", { ref: text, type: "text", "aria-label": "Reminder", "data-px-edit": "" })
  ] });
}
function InFlight(props) {
  const { job, refreshing } = props;
  const { jobs = [], watched = [], watch, items } = job.in_flight ?? {};
  const count = jobs.length + watched.length;
  const seen = refreshing ? "Refreshing\u2026" : watch?.refreshed ? `Tracker items refreshed ${timeText2(watch.refreshed, /* @__PURE__ */ new Date())}${watch.complete === false ? " (list cut short)" : ""}` : "Tracker items not refreshed yet";
  return /* @__PURE__ */ jsxs5(ListPart, { name: "In flight", type: job.type, count, children: [
    /* @__PURE__ */ jsx6("p", { className: "px-muted", "data-testid": "in-flight-seen", children: seen }),
    count === 0 && !items && /* @__PURE__ */ jsx6("p", { className: "px-muted", children: "Nothing in flight" }),
    jobs.length > 0 && /* @__PURE__ */ jsx6("ul", { "data-testid": "in-flight-jobs", children: jobs.map((j) => /* @__PURE__ */ jsxs5("li", { "data-needs-you": j.needs_you ? "" : void 0, children: [
      /* @__PURE__ */ jsx6("a", { href: `#/card/job:${j.id}`, children: j.title ?? j.id }),
      ` \xB7 ${j.status}`,
      j.status === "waiting" && j.waiting_on ? ` on ${j.waiting_on}` : j.line && ` \xB7 ${j.line}`,
      j.needs_you && " \u2691 Needs you"
    ] }, j.id)) }),
    watched.length > 0 && /* @__PURE__ */ jsx6("ul", { "data-testid": "in-flight-watched", children: watched.map((w) => /* @__PURE__ */ jsxs5(
      "li",
      {
        "data-blocked": w.blocked ? "" : void 0,
        children: [
          w.url ? /* @__PURE__ */ jsx6("a", { href: w.url, target: "_blank", rel: "noopener", children: w.ref?.id }) : w.ref?.id,
          w.title && ` ${w.title}`,
          ` \xB7 ${w.state_label ?? w.state ?? ""}`,
          w.assignee && ` \xB7 ${w.assignee}`,
          w.blocked && " \u2691 Blocked"
        ]
      },
      `${w.ref?.system}:${w.ref?.id}`
    )) }),
    items && /* @__PURE__ */ jsx6(Prose, { text: items })
  ] });
}

// src/popup/width.tsx
import { useLayoutEffect as useLayoutEffect4, useRef as useRef5, useState as useState4 } from "./react.js";
import { Fragment as Fragment6, jsx as jsx7, jsxs as jsxs6 } from "./react.js";
var WIDTH_KEY = "px.card.width";
var MIN_WIDTH = 480;
var WIDTH_STEP = 40;
function WidthControl({ frame }) {
  const handle = useRef5(null);
  const [size, setSize] = useState4(() => stored(WIDTH_KEY));
  const full = size.full === true;
  const { width } = size;
  const current = () => frame.getBoundingClientRect().width;
  const change = (next) => {
    store(WIDTH_KEY, next);
    setSize(next);
  };
  const setWidth = (to) => change({
    ...size,
    width: Math.max(
      MIN_WIDTH,
      Math.min(document.documentElement.clientWidth, to)
    )
  });
  useLayoutEffect4(() => {
    frame.toggleAttribute("data-full", full);
    if (typeof width === "number" && width >= MIN_WIDTH) {
      frame.style.setProperty("--px-card-width", `${Math.round(width)}px`);
    } else {
      frame.style.removeProperty("--px-card-width");
    }
    const now = Math.round(frame.getBoundingClientRect().width);
    handle.current?.setAttribute("aria-valuenow", String(now));
  }, [frame, full, width]);
  const drag = (e) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const centre = document.documentElement.clientWidth / 2;
    const to = Math.round(2 * Math.abs(e.clientX - centre));
    frame.style.setProperty("--px-card-width", `${Math.max(MIN_WIDTH, to)}px`);
  };
  const label = full ? "Exit full screen" : "Full screen";
  return /* @__PURE__ */ jsxs6(Fragment6, { children: [
    /* @__PURE__ */ jsx7(
      "button",
      {
        type: "button",
        className: "px-popup-full px-icon-button",
        "data-testid": "popup-full",
        "aria-pressed": full,
        "aria-label": label,
        title: label,
        onClick: () => change({ ...size, full: !full }),
        children: /* @__PURE__ */ jsx7(Icon, { name: full ? "shrink" : "full", size: 20 })
      }
    ),
    /* @__PURE__ */ jsx7(
      "hr",
      {
        ref: handle,
        className: "px-popup-handle",
        tabIndex: 0,
        "aria-orientation": "vertical",
        "aria-label": "Popup width",
        "aria-valuemin": MIN_WIDTH,
        "aria-valuenow": MIN_WIDTH,
        title: "Drag to change the width",
        "data-testid": "popup-width",
        hidden: full,
        onKeyDown: (e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          setWidth(current() + (e.key === "ArrowRight" ? 2 : -2) * WIDTH_STEP);
        },
        onPointerDown: (e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
        },
        onPointerMove: drag,
        onLostPointerCapture: () => setWidth(current())
      }
    )
  ] });
}

// src/popup/job.tsx
import { Fragment as Fragment7, jsx as jsx8, jsxs as jsxs7 } from "./react.js";
var MOVES = [
  {
    label: "Status",
    places: [
      { icon: "todo", label: "To do", status: "todo" },
      { icon: "active", label: "Active", status: "active" },
      { icon: "waiting", label: "Waiting", status: "waiting" }
    ]
  },
  {
    label: "Finish or park",
    places: [
      {
        icon: "complete",
        label: "Completed",
        status: "done",
        outcome: "completed"
      },
      {
        icon: "cancel",
        label: "Cancelled",
        status: "done",
        outcome: "cancelled"
      },
      {
        icon: "dismiss",
        label: "Dismissed",
        status: "done",
        outcome: "dismissed"
      },
      { icon: "park", label: "Parked", status: "parked" }
    ]
  }
];
function Moves({ job, ctx, refetch }) {
  const move = async ({ status, outcome }) => {
    const args = { id: job.id, status };
    if (outcome) args.outcome = outcome;
    if (status === "waiting") {
      const on = await askWaiting();
      if (on === null) return;
      args.waiting_on = on;
    }
    await ctx.run("job.move", args, { thing: `Job ${job.id}` });
    void refetch();
  };
  return /* @__PURE__ */ jsx8("div", { className: "px-moves", children: MOVES.map((group) => (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset draws a frame
    /* @__PURE__ */ jsx8(
      "div",
      {
        className: "px-move-group",
        role: "group",
        "aria-label": group.label,
        children: group.places.map((to) => {
          const here = to.status === job.status && (!to.outcome || to.outcome === job.outcome);
          return /* @__PURE__ */ jsxs7(
            "button",
            {
              type: "button",
              className: "px-move",
              "data-status": to.outcome ?? to.status,
              "aria-pressed": here,
              "data-px-write": "",
              onClick: () => {
                if (!here) void move(to);
              },
              children: [
                /* @__PURE__ */ jsx8(Icon, { name: to.icon, size: 18 }),
                to.label
              ]
            },
            to.label
          );
        })
      },
      group.label
    )
  )) });
}
function TypeSelect({ job, ctx, refetch, types }) {
  const [saving, setSaving] = useState5(null);
  if (types.length === 0) return job.type;
  const change = async (type) => {
    setSaving(type);
    const out = await saveFields({
      command: "job.setFields",
      job,
      build: (j) => j.type === type ? null : { id: job.id, type },
      reload: async () => (await ctx.api.read("job.show", { id: job.id })).result
    });
    reportFields(out, `Job ${job.id}`);
    await refetch();
    setSaving(null);
  };
  return /* @__PURE__ */ jsx8(
    "select",
    {
      className: "px-type-select",
      "aria-label": "Type",
      "data-px-write": "",
      value: saving ?? job.type,
      onChange: (e) => void change(e.target.value),
      children: [
        .../* @__PURE__ */ new Set([...types.includes(job.type) ? [] : [job.type], ...types])
      ].map((name) => /* @__PURE__ */ jsx8("option", { children: name }, name))
    }
  );
}
function Labels({ job, ctx, refetch }) {
  const box = useRef6(null);
  useLayoutEffect5(() => {
    if (box.current?.querySelector("input")?.value) return;
    const editor = labelEditor(job, ctx, () => void refetch());
    const focused = box.current?.contains(document.activeElement);
    box.current?.replaceChildren(editor);
    if (focused) editor.querySelector("input")?.focus();
  }, [job.rev]);
  return /* @__PURE__ */ jsx8("div", { ref: box, className: "px-inline-slot" });
}
function ReviewPill({ job }) {
  const report2 = latestReportPath(job);
  const url = report2 && viewUrl2(report2);
  return url ? /* @__PURE__ */ jsxs7(
    "a",
    {
      className: "px-pill-link",
      href: url,
      target: "_blank",
      rel: "noopener noreferrer",
      title: "Open the review report in a new tab",
      children: [
        /* @__PURE__ */ jsx8(Icon, { name: "view", size: 16 }),
        "Review"
      ]
    }
  ) : /* @__PURE__ */ jsx8("span", { className: "px-pill-link px-muted", title: "No review report yet", children: "Review: no report yet" });
}
var modelOf = (job) => cardModel(`job:${job.id}`) ?? {
  ...job,
  kind: `job:${job.type}`,
  id: `job:${job.id}`
};
function Actions({ job, ctx, refetch }) {
  const buttons = jobButtons(job).filter((b) => b !== "dismiss-job");
  const card = {
    id: `job:${job.id}`,
    title: job.title,
    kind: `job:${job.type}`
  };
  const model = modelOf(job);
  const contributed = actionButtons(model);
  if (job.type !== "review" && buttons.length + contributed.length === 0) {
    return null;
  }
  return /* @__PURE__ */ jsxs7("div", { className: "px-card-actions", children: [
    job.type === "review" && /* @__PURE__ */ jsx8(ReviewPill, { job }),
    buttons.map((button) => /* @__PURE__ */ jsx8(
      "button",
      {
        type: "button",
        className: button === "start" ? "px-primary" : "",
        "data-action": button,
        "data-px-write": "",
        onClick: () => void runTriage(ctx, button, card, refetch),
        children: buttonText(button, card)
      },
      button
    )),
    /* @__PURE__ */ jsx8(
      Slot,
      {
        className: "px-inline-slot",
        of: JSON.stringify(model) + contributed.length,
        make: () => contributed
      }
    )
  ] });
}
function Approve({ outbox }) {
  const [first] = outbox.filter((a) => a.state === "submitted").sort((a, b) => a.created.localeCompare(b.created));
  return first ? /* @__PURE__ */ jsxs7("p", { className: "px-card-attention", children: [
    "\u2691 Approve: ",
    first.summary
  ] }) : null;
}
function SectionText({ job, section: s }) {
  const text = s.name === "Summary" ? summaryRest(s.text) : s.text;
  return /* @__PURE__ */ jsxs7(Fragment7, { children: [
    text ? /* @__PURE__ */ jsx8(Prose, { text }) : /* @__PURE__ */ jsx8("p", { className: "px-muted", children: s.text ? "Status and Next only, shown above" : "Not written yet" }),
    s.cut && /* @__PURE__ */ jsx8(
      FileLink,
      {
        path: `jobs/${job.id}/job.md`,
        label: "Show the rest in the file"
      }
    )
  ] });
}
function SectionEdit(props) {
  const { job, section: s } = props;
  return /* @__PURE__ */ jsx8(
    TextEdit,
    {
      ...props,
      label: s.name,
      text: s.text,
      line: s.edit === "line",
      command: "job.setSection",
      args: { section: s.name, mode: "replace" },
      read: (j) => j.sections?.[s.name],
      what: `"${s.name}" on ${job.id}`
    }
  );
}
function CardLine(props) {
  const [editing, setEditing] = useState5(false);
  return /* @__PURE__ */ jsxs7("div", { className: "px-glance-card", "data-section": props.section.name, children: [
    /* @__PURE__ */ jsx8("div", { className: "px-section-text", children: editing ? /* @__PURE__ */ jsx8(SectionEdit, { ...props, onDone: () => setEditing(false) }) : /* @__PURE__ */ jsx8(SectionText, { ...props }) }),
    props.section.edit && /* @__PURE__ */ jsx8(PartButton, { icon: "edit", onClick: () => setEditing(true), children: "Edit" })
  ] });
}
function Glance(props) {
  const { job } = props;
  const lines = glanceLines(job);
  const card = popupSections(job).find((s) => s.name === "Card");
  const rows = [
    ["Status", lines.status],
    ["Next", lines.next],
    ["Waiting on", job.waiting_on]
  ].filter((row) => row[1]);
  if (!card && rows.length === 0) return null;
  return /* @__PURE__ */ jsxs7("div", { className: "px-card-glance", "data-testid": "popup-glance", children: [
    card && /* @__PURE__ */ jsx8(CardLine, { ...props, section: card }),
    rows.map(([name, text]) => /* @__PURE__ */ jsxs7("p", { className: "px-glance-line", "data-glance": name, children: [
      /* @__PURE__ */ jsxs7("b", { children: [
        name,
        ": "
      ] }),
      text
    ] }, name))
  ] });
}
function NewDecision({
  job,
  ctx,
  refetch,
  onDone
}) {
  const box = useFocus();
  const add = async () => {
    const text = box.current?.value.trim();
    if (!text) return;
    const saved = await ctx.run("job.decide", { id: job.id, text });
    if (saved === void 0) return;
    onDone();
    void refetch();
  };
  return /* @__PURE__ */ jsx8(AddForm, { onAdd: () => void add(), onCancel: onDone, children: /* @__PURE__ */ jsx8(
    "input",
    {
      ref: box,
      type: "text",
      "aria-label": "Decision",
      "data-px-edit": "",
      onKeyDown: (e) => {
        if (e.key === "Enter") void add();
      }
    }
  ) });
}
function countOf({ name, text }) {
  if (name !== "Decisions" && name !== "Log") return null;
  const n = text.split("\n").filter((l) => /^\s*[-*]\s/.test(l)).length;
  return n > 0 && name === "Log" ? `last ${n}` : n;
}
function Section(props) {
  const { job, section: s } = props;
  const fold = useFold(s.name, job.type);
  const [editing, setEditing] = useState5(false);
  const done = () => setEditing(false);
  const edit = () => {
    fold.expand();
    setEditing(true);
  };
  const decide = s.edit === "decide";
  let tools = null;
  if (s.edit) {
    tools = /* @__PURE__ */ jsx8(PartButton, { icon: decide ? "add" : "edit", onClick: edit, children: decide ? "Add" : "Edit" });
  } else if (s.name === "Log") {
    tools = /* @__PURE__ */ jsx8(
      FileLink,
      {
        path: `jobs/${job.id}/history.md`,
        label: "History",
        missing: "No older history yet: entries move here once the card Log is long."
      }
    );
  }
  return /* @__PURE__ */ jsx8(Part, { name: s.name, fold, count: countOf(s), tools, children: /* @__PURE__ */ jsxs7("div", { className: "px-section-text", children: [
    editing && !decide ? /* @__PURE__ */ jsx8(SectionEdit, { ...props, onDone: done }) : /* @__PURE__ */ jsx8(SectionText, { ...props }),
    editing && decide && /* @__PURE__ */ jsx8(NewDecision, { ...props, onDone: done })
  ] }) });
}
function Charter(props) {
  const { job } = props;
  const fold = useFold("Charter", job.type);
  const [editing, setEditing] = useState5(false);
  if (job.charter === null || job.charter === void 0) return null;
  return /* @__PURE__ */ jsx8(
    Part,
    {
      name: "Charter",
      fold,
      tools: /* @__PURE__ */ jsxs7(Fragment7, { children: [
        /* @__PURE__ */ jsx8(
          PartButton,
          {
            icon: "edit",
            onClick: () => {
              fold.expand();
              setEditing(true);
            },
            children: "Edit"
          }
        ),
        /* @__PURE__ */ jsx8(FileLink, { path: `jobs/${job.id}/charter.md` })
      ] }),
      children: editing ? /* @__PURE__ */ jsx8(
        TextEdit,
        {
          ...props,
          label: "Charter",
          text: job.charter,
          command: "job.setCharter",
          args: {},
          read: (j) => j.charter,
          what: `The charter of ${job.id}`,
          onDone: () => setEditing(false)
        }
      ) : /* @__PURE__ */ jsx8(Prose, { text: job.charter })
    }
  );
}
function useContributed(job) {
  const [renderers, setRenderers] = useState5(0);
  useEffect3(() => onRenderers(() => setRenderers((n) => n + 1)), []);
  const model = job.type === "project" ? null : modelOf(job);
  const key = JSON.stringify(model);
  return useMemo(() => {
    const draw = model && rendererFor(String(model.kind))?.popup;
    return draw ? callRenderer(draw, model) : null;
  }, [key, renderers]);
}
function Body(props) {
  const { job, ctx, refetch, data, host, refreshing } = props;
  const own = useContributed(job);
  const sessions = /* @__PURE__ */ jsx8(Sessions, { job, ctx, host });
  const drawn = {
    "In flight": /* @__PURE__ */ jsx8(InFlight, { job, refreshing }),
    Links: /* @__PURE__ */ jsx8(Links, { job, refs: data.refs }),
    Outbox: /* @__PURE__ */ jsx8(Outbox, { job, outbox: data.outbox }),
    Runs: /* @__PURE__ */ jsx8(Runs, { job, ctx }),
    Notes: /* @__PURE__ */ jsx8(Notes, { job, ctx }),
    Reminders: /* @__PURE__ */ jsx8(
      Reminders,
      {
        job,
        ctx,
        reminders: data.reminders,
        refetch
      }
    ),
    Files: /* @__PURE__ */ jsx8(Files, { job }),
    Charter: /* @__PURE__ */ jsx8(Charter, { ...props }),
    Sessions: sessions
  };
  const sections = job.type === "project" ? projectSections(job) : popupSections(job);
  const part = (name) => {
    if (name in drawn) return drawn[name];
    const section = sections.find((s) => s.name === name);
    return section && /* @__PURE__ */ jsx8(Section, { ...props, section });
  };
  const names = own && "node" in own ? [
    ...sections.map((s) => s.name).filter((n) => n === "Sessions"),
    "Outbox",
    "Runs",
    "Files"
  ] : partOrder(job);
  return /* @__PURE__ */ jsxs7(Fragment7, { children: [
    own && "error" in own && /* @__PURE__ */ jsx8("span", { className: "px-tile-error", title: `Renderer error: ${own.error}`, children: "\u26A0" }),
    /* @__PURE__ */ jsxs7("div", { className: "px-card-head", children: [
      /* @__PURE__ */ jsx8(Moves, { job, ctx, refetch }),
      /* @__PURE__ */ jsxs7("div", { className: "px-card-meta", children: [
        /* @__PURE__ */ jsx8(
          TypeSelect,
          {
            job,
            ctx,
            refetch,
            types: data.types
          }
        ),
        /* @__PURE__ */ jsx8(Labels, { job, ctx, refetch })
      ] })
    ] }),
    /* @__PURE__ */ jsx8(Actions, { job, ctx, refetch }),
    /* @__PURE__ */ jsx8(Approve, { outbox: data.outbox }),
    /* @__PURE__ */ jsx8(Glance, { job, ctx, refetch }),
    own && "node" in own && /* @__PURE__ */ jsx8(Slot, { of: own, make: () => own.node }),
    names.map((name) => (
      // A part the type leads with is open or closed on its own account.
      /* @__PURE__ */ jsx8(PartSlot, { children: part(name) }, partKey2(name, job.type))
    ))
  ] });
}
var PartSlot = ({ children }) => children;
function About({ job }) {
  const { icon, text, title, url, ref, more } = cardRef({
    ...job,
    kind: `job:${job.type}`
  });
  const inside = /* @__PURE__ */ jsxs7(Fragment7, { children: [
    /* @__PURE__ */ jsx8(Icon, { name: icon, size: 16 }),
    /* @__PURE__ */ jsx8("span", { children: text })
  ] });
  return /* @__PURE__ */ jsxs7(Fragment7, { children: [
    url ? /* @__PURE__ */ jsx8(
      "a",
      {
        className: "px-ref",
        href: url,
        title,
        target: "_blank",
        rel: "noopener noreferrer",
        children: inside
      }
    ) : /* @__PURE__ */ jsx8(
      "span",
      {
        className: "px-ref",
        title,
        "data-plain": ref ? void 0 : "",
        children: inside
      }
    ),
    more.length > 0 && /* @__PURE__ */ jsxs7("span", { className: "px-muted", title: moreTitle(more), children: [
      "+",
      more.length
    ] }),
    /* @__PURE__ */ jsx8("span", { className: "px-muted px-card-id", children: job.id })
  ] });
}
function JobPopup(props) {
  const { id, ctx, state, talk, frame } = props;
  const loader = useLoader(props.loader);
  const job = loader.phase === "ready" ? loader.data?.job : null;
  return /* @__PURE__ */ jsxs7(Fragment7, { children: [
    /* @__PURE__ */ jsx8("div", { className: "px-card-about", children: job && /* @__PURE__ */ jsx8(About, { job }) }),
    /* @__PURE__ */ jsx8("h2", { id: "px-popup-title", children: job?.title ?? `job:${id}` }),
    /* @__PURE__ */ jsx8("div", { className: "px-card", children: /* @__PURE__ */ jsx8(Loaded, { loader, children: (data) => /* @__PURE__ */ jsx8(
      Body,
      {
        job: data.job,
        data,
        ctx,
        refetch: loader.refetch,
        ...state
      }
    ) }) }),
    createPortal(
      /* @__PURE__ */ jsxs7(Fragment7, { children: [
        /* @__PURE__ */ jsx8(WidthControl, { frame }),
        /* @__PURE__ */ jsx8(
          Conversation,
          {
            job: id,
            ctx,
            talk,
            frame,
            host: state.host
          }
        )
      ] }),
      frame
    )
  ] });
}

// src/popup/popup.tsx
import { jsx as jsx9 } from "./react.js";
var OPEN_ACTIONS = ["submitted", "sending", "failed"];
var JOB_EVENTS = /^(job|message|action|reminder|session)\./;
function mount(el, id, ctx) {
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
    unsaved: () => [
      ...frame.querySelectorAll(
        "[data-px-edit], [data-px-draft]"
      )
    ].some((field) => field.value !== field.defaultValue),
    unmount: () => root.unmount()
  };
}
function itemPopup(_el, id, ctx) {
  const loader = new Loader(
    () => ctx.api.read("inbox.show", { id })
  );
  return {
    popup: /* @__PURE__ */ jsx9(ItemPopup, { id, ctx, loader }),
    refetch: () => void loader.refetch(),
    events(events) {
      if (events.some((e) => e.type.startsWith("inbox."))) {
        void loader.refetch();
      }
    }
  };
}
function jobPopup(el, id, ctx) {
  const state = {
    refreshing: false,
    host: { name: "the agent host", focus: "none" }
  };
  let refreshed = false;
  const loader = new Loader(async () => {
    const reply = await ctx.api.read("job.show", { id });
    if (reply.result.type === "project" && !refreshed) {
      refreshed = true;
      state.refreshing = true;
      void ctx.run("project.refresh", { job: id, ask: false }, { thing: id }).then(() => {
        state.refreshing = false;
        loader.changed();
        void loader.refetch();
      });
    }
    return { ...reply, result: await withRest(ctx, reply.result) };
  });
  const talk = new Loader(() => ctx.api.read("job.conversation", { id }));
  void readHost(ctx.api).then((host) => {
    state.host = host;
    loader.changed();
  });
  return {
    popup: /* @__PURE__ */ jsx9(
      JobPopup,
      {
        id,
        ctx,
        loader,
        state,
        talk,
        frame: el.closest(".px-popup") ?? el
      }
    ),
    refetch() {
      void loader.refetch();
      void talk.refetch();
    },
    events(events) {
      if (events.some((e) => /^(message|session)\./.test(e.type))) {
        void talk.refetch();
      }
      if (events.some((e) => e.job === id && JOB_EVENTS.test(e.type))) {
        void loader.refetch();
      }
    }
  };
}
async function withRest(ctx, job) {
  const items = (name, args) => ctx.api.read(name, args).then((r) => r.result.items ?? []).catch(() => []);
  const [refs, outbox, reminders, types] = await Promise.all([
    job.refs.length > 0 ? items("ref.get", { refs: job.refs }) : [],
    items("outbox.list", { job: job.id, state: OPEN_ACTIONS }),
    items("reminder.list", { job: job.id }),
    ctx.api.read("jobType.list").then((r) => r.result.types.map((t) => t.name)).catch(() => [])
  ]);
  rememberUrls(refs);
  return { job, refs, outbox, reminders, types };
}
export {
  mount
};

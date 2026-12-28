// The orchestrator chat panel (ux/sessions-chat.md section 2): a side panel
// toggled by the header Chat button or `c`. The user's `chat` messages are
// in the box `role:orchestrator`; replies, questions and notices are in the
// box `user`. Opening the panel acknowledges nothing. A question closes by
// its own reply, dismissal or withdrawal, not by the box's cursor moving.

import { openButton, openLabel } from "../board/focus.js";
import { confirmDialog } from "../board/labels.js";
import { openDismiss } from "../dismiss.js";
import { h, shortId } from "../dom.js";
import { createScreen } from "../screen.js";
import { clockText } from "../time.js";
import {
  CHAT_BOX,
  counterText,
  DRAFT_KEY,
  dismissAllText,
  holderText,
  isSendKey,
  lastSeq,
  MAX_CHARS,
  mergeMessages,
  OPEN_KEY,
  openQuestions,
  replyArgs,
  resolutionText,
  sendArgs,
  statusText,
  subjectOf,
  USER_BOX,
} from "./chat-data.js";
import { renderMarkdown } from "./markdown.js";
import { createReplaceOrchestrator } from "./replace-orchestrator.js";
import { createResize } from "./resize.js";
import { createStartOrchestrator } from "./start-orchestrator.js";

/** @typedef {import("./chat-data.js").Message} Message */

const PAGE = 50;
const MAX_PAGES = 20;
const EMPTY =
  "No messages yet. Ask the orchestrator to start, check or explain work.";
const NOTE =
  "Words here do not approve actions unless chat approval is on for that outlet.";
const REFETCH_ON = ["message.", "session.", "lease."];

/** @param {string} key */
function stored(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** @param {string} key @param {string | null} value */
function store(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {}
}

function addStyles() {
  if (document.querySelector('link[href="/assets/chat/chat.css"]')) return;
  document.head.append(
    h("link", { rel: "stylesheet", href: "/assets/chat/chat.css" }),
  );
}

/**
 * @param {{ id: string, lease: string | null }[]} leases
 * @param {string} from
 */
function senderName(leases, from) {
  if (from === "server") return "Plexus";
  const id = from.startsWith("session:") ? from.slice(8) : from;
  const lease = leases.find((s) => s.id === id)?.lease;
  if (lease === "orchestrator") return "Orchestrator";
  if (lease) return `Job orchestrator ${lease.slice(lease.indexOf(":") + 1)}`;
  return `Session ${shortId(id)}`;
}

/**
 * @param {{ api: typeof import("../api.js"),
 *   run: (name: string, args?: Record<string, unknown>) => Promise<any> }} deps
 */
export function createChat({ api, run }) {
  let open = false;
  let shown = PAGE;
  /** @type {import("../api.js").Reply | null} */
  let last = null;
  /** @type {Map<string, string>} Open reply boxes: message id to text. */
  const replies = new Map();
  /** @type {Map<string, Message>} Questions fetched by id, past the loaded pages. */
  const fetched = new Map();
  /** @type {string | null} A question whose reply box to focus once drawn. */
  let focusId = null;

  const holder = h("span", { class: "px-chat-holder" });
  const starter = createStartOrchestrator({
    api,
    onDone: () => void refresh(),
  });
  starter.el.hidden = true;
  const opener = h("span", { class: "px-chat-open" });
  const replacer = createReplaceOrchestrator({
    api,
    onDone: () => void refresh(),
  });
  const wake = h("span", { class: "px-chat-wake", hidden: true });
  const list = h("div", { class: "px-chat-list" });
  const log = h("div", { class: "px-chat-log" }, list);
  const newer = h(
    "button",
    {
      type: "button",
      class: "px-chat-newer",
      hidden: true,
      onclick: () => toBottom(),
    },
    "New messages ↓",
  );
  const box = /** @type {HTMLTextAreaElement} */ (
    h("textarea", {
      "aria-label": "Message the orchestrator",
      placeholder: "Message the orchestrator…",
      maxlength: MAX_CHARS,
      rows: 3,
    })
  );
  box.value = stored(DRAFT_KEY) ?? "";
  const counter = h("span", { class: "px-chat-counter", hidden: true });
  const send = h(
    "button",
    {
      type: "button",
      class: "px-primary",
      "data-px-write": "",
      onclick: () => void sendChat(),
    },
    "Send",
  );
  const markRead = h(
    "button",
    { type: "button", "data-px-write": "", onclick: () => void markAllRead() },
    "Mark all read",
  );
  const el = h(
    "aside",
    {
      class: "px-chat",
      "data-testid": "chat-panel",
      "aria-label": "Chat with the orchestrator",
      hidden: true,
    },
    h(
      "div",
      { class: "px-chat-head" },
      h("h2", {}, "Chat with the orchestrator"),
      holder,
      wake,
      h(
        "button",
        {
          type: "button",
          class: "px-close",
          "aria-label": "Close chat",
          onclick: () => toggle(false),
        },
        "×",
      ),
    ),
    starter.el,
    h("div", { class: "px-chat-tools" }, opener, replacer.el),
    log,
    newer,
    h(
      "div",
      { class: "px-chat-composer", "data-testid": "chat-composer" },
      box,
      h("p", { class: "px-chat-note" }, NOTE),
      h("div", { class: "px-chat-actions" }, counter, markRead, send),
    ),
  );

  el.prepend(createResize({ panel: el, read: stored, store }));

  function showCounter() {
    const text = counterText(box.value.length);
    counter.hidden = text === null;
    counter.textContent = text ?? "";
  }
  showCounter();
  box.addEventListener("input", () => {
    store(DRAFT_KEY, box.value === "" ? null : box.value);
    showCounter();
  });
  box.addEventListener("keydown", (e) => {
    if (!isSendKey(e)) return;
    e.preventDefault();
    void sendChat();
  });
  log.addEventListener("scroll", () => {
    if (atBottom()) newer.hidden = true;
  });

  function atBottom() {
    return log.scrollHeight - log.scrollTop - log.clientHeight < 8;
  }

  function toBottom() {
    log.scrollTop = log.scrollHeight;
    newer.hidden = true;
  }

  /** @param {string} box */
  async function readBox(box) {
    /** @type {Message[]} */
    const items = [];
    let rev = 0;
    /** @type {string | null} */
    let cursor = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const reply = await api.read("mail.read", {
        box,
        include_acked: true,
        limit: PAGE,
        ...(cursor ? { cursor } : {}),
      });
      items.push(...reply.result.items);
      rev = Math.max(rev, reply.rev);
      cursor = reply.result.next_cursor;
      if (!cursor) break;
    }
    return { items, rev };
  }

  async function load() {
    const [orch, user, leases, host, config] = await Promise.all([
      readBox(CHAT_BOX),
      readBox(USER_BOX),
      api.read("session.list", { lease: true }),
      api.read("host.status").catch(() => null),
      api
        .read("config.show", { key: "delivery.overdue_after" })
        .catch(() => null),
    ]);
    const overdue = config?.result.values?.["delivery.overdue_after"]?.value;
    const loaded = new Set(user.items.map((m) => m.id));
    const more = [...fetched.values()].filter((m) => !loaded.has(m.id));
    return {
      rev: Math.max(orch.rev, user.rev, leases.rev),
      result: {
        messages: mergeMessages(orch.items, [...more, ...user.items]),
        userSeq: lastSeq(user.items),
        leases: leases.result.items,
        wakeNone: host?.result.capabilities?.wake === "none",
        host: {
          name: host?.result.name ?? "the agent host",
          focus: host?.result.capabilities?.focus ?? "none",
        },
        overdueAfter: typeof overdue === "string" ? overdue : "15m",
      },
    };
  }

  /** @param {Message} m */
  function question(m) {
    const where = m.job ? ` · ${m.job}${m.run ? ` run ${m.run}` : ""}` : "";
    const from = m.from.startsWith("session:")
      ? `session ${shortId(m.from.slice(8))}`
      : m.from;
    const item = h(
      "div",
      {
        class: "px-chat-question",
        "data-testid": "chat-question",
        "data-id": m.id,
      },
      h("p", { class: "px-chat-meta" }, `Question from ${from}${where}`),
      renderMarkdown(m.body),
    );
    const resolved = resolutionText(m, last?.result.messages ?? []);
    if (resolved) {
      item.append(
        h(
          "p",
          { class: "px-chat-meta", "data-testid": "chat-resolution" },
          resolved,
        ),
      );
      return item;
    }
    if (m.acked || !m.from.startsWith("session:")) return item;
    const dismiss = h(
      "button",
      {
        type: "button",
        "data-px-write": "",
        onclick: () =>
          openDismiss(run, {
            id: m.id,
            subject: subjectOf(m),
            done: () => void refresh(),
          }),
      },
      "Dismiss",
    );
    if (!replies.has(m.id)) {
      item.append(
        h(
          "div",
          { class: "px-chat-actions" },
          h(
            "button",
            {
              type: "button",
              "data-px-write": "",
              onclick: () => {
                replies.set(m.id, "");
                focusId = m.id;
                screen.apply(/** @type {any} */ (last));
                focusReply();
              },
            },
            "Reply…",
          ),
          dismiss,
        ),
      );
      return item;
    }
    const text = /** @type {HTMLTextAreaElement} */ (
      h("textarea", {
        "aria-label": `Re: ${subjectOf(m)}`,
        maxlength: MAX_CHARS,
        rows: 2,
      })
    );
    text.value = replies.get(m.id) ?? "";
    text.addEventListener("input", () => replies.set(m.id, text.value));
    const answer = async () => {
      if (text.value.trim() === "") return;
      const sent = await run("mail.send", replyArgs(m, text.value));
      if (sent === undefined) return;
      replies.delete(m.id);
      void refresh();
    };
    text.addEventListener("keydown", (e) => {
      if (!isSendKey(e)) return;
      e.preventDefault();
      void answer();
    });
    item.append(
      text,
      h(
        "div",
        { class: "px-chat-actions" },
        dismiss,
        h(
          "button",
          {
            type: "button",
            class: "px-primary",
            "data-px-write": "",
            onclick: () => void answer(),
          },
          "Send",
        ),
      ),
    );
    return item;
  }

  /** Scrolls to the question in `focusId` and focuses its reply box. */
  function focusReply() {
    if (!focusId) return;
    const item = list.querySelector(`[data-id="${CSS.escape(focusId)}"]`);
    if (!item) return;
    focusId = null;
    item.scrollIntoView({ block: "nearest" });
    /** @type {HTMLTextAreaElement | null} */ (
      item.querySelector("textarea")
    )?.focus();
  }

  /**
   * Opens the panel at a question with its reply box open. A question past
   * the loaded pages is fetched from the unacknowledged part of the box.
   * @param {string} id
   */
  async function openQuestion(id) {
    toggle(true, false);
    await refresh();
    /** @param {Message[]} ms */
    const at = (ms) => ms.findIndex((m) => m.id === id);
    if (last && at(last.result.messages) < 0) {
      /** @type {string | null} */
      let cursor = null;
      for (let page = 0; page < MAX_PAGES; page++) {
        const reply = await api.read("mail.read", {
          box: USER_BOX,
          limit: PAGE,
          ...(cursor ? { cursor } : {}),
        });
        const found = reply.result.items.find(
          (/** @type {Message} */ m) => m.id === id,
        );
        if (found) {
          fetched.set(id, found);
          break;
        }
        cursor = reply.result.next_cursor;
        if (!cursor) break;
      }
      await refresh();
    }
    const messages = last?.result.messages ?? [];
    const index = at(messages);
    if (index < 0) return;
    shown = Math.max(shown, messages.length - index);
    if (!replies.has(id)) replies.set(id, "");
    focusId = id;
    screen.apply(/** @type {any} */ (last));
    focusReply();
  }

  /** The header line, drawn even when there are no messages. @param {any} result */
  function showHead(result) {
    const head = holderText(result.leases);
    holder.textContent = head.text;
    holder.className = `px-chat-holder${head.live ? "" : " px-chat-warn"}`;
    starter.el.hidden = head.live;
    replacer.update(head.holder?.id ?? null);
    opener.replaceChildren(
      ...(head.live && head.holder
        ? [
            openButton(
              { run },
              head.holder.id,
              "The orchestrator",
              openLabel(result.host),
            ),
          ]
        : []),
    );
    wake.hidden = !result.wakeNone;
    wake.textContent = "Read on the orchestrator's next turn";
  }

  /** @param {any} result */
  function render(result) {
    const head = holderText(result.leases);
    const overdue = head.holder?.delivery_overdue ? result.overdueAfter : null;

    /** @type {Message[]} */
    const messages = result.messages;
    const out = [];
    if (messages.length > shown) {
      out.push(
        h(
          "button",
          {
            type: "button",
            class: "px-chat-earlier",
            onclick: () => {
              shown += PAGE;
              screen.apply(/** @type {any} */ (last));
            },
          },
          "Load earlier",
        ),
      );
    }
    for (const m of messages.slice(-shown)) {
      if (m.kind === "question") {
        out.push(question(m));
      } else if (m.kind === "chat") {
        const status = statusText(m, overdue);
        out.push(
          h(
            "div",
            {
              class: "px-chat-msg px-chat-mine",
              "data-testid": "chat-message",
            },
            h("p", { class: "px-chat-meta" }, `You · ${clockText(m.created)}`),
            h("p", { class: "px-chat-text" }, m.body),
            h(
              "p",
              {
                class: `px-chat-status${status.startsWith("✕") ? " px-chat-danger" : ""}`,
              },
              status,
            ),
          ),
        );
      } else {
        out.push(
          h(
            "div",
            { class: "px-chat-msg", "data-testid": "chat-message" },
            h(
              "p",
              { class: "px-chat-meta" },
              `${senderName(result.leases, m.from)} · ${clockText(m.created)}`,
            ),
            renderMarkdown(m.body),
          ),
        );
      }
    }
    return out;
  }

  const screen = createScreen({
    container: list,
    load: async () => {
      last = await load();
      showHead(last.result);
      return last;
    },
    render,
    isEmpty: (result) => result.messages.length === 0,
    emptyText: EMPTY,
    skeletonRows: 3,
  });

  let first = true;
  async function refresh(bottom = false) {
    const stay = first || bottom || atBottom();
    const before = last?.result.messages.length ?? 0;
    await screen.refetch();
    const grew = (last?.result.messages.length ?? 0) > before;
    if (last) first = false;
    if (stay) toBottom();
    else if (grew) newer.hidden = false;
  }

  async function sendChat() {
    const body = box.value;
    if (body.trim() === "") return;
    const sent = await run("mail.send", sendArgs(body));
    if (sent === undefined) return;
    if (box.value === body) box.value = "";
    store(DRAFT_KEY, box.value === "" ? null : box.value);
    showCounter();
    void refresh(true);
  }

  async function markAllRead() {
    const upto = last?.result.userSeq;
    if (typeof upto !== "number") return;
    const open = openQuestions(last?.result.messages ?? []);
    const ask = dismissAllText(open);
    if (ask) {
      if (!(await confirmDialog(ask, "Dismiss and mark read"))) return;
      for (const m of open) {
        if ((await run("mail.dismiss", { id: m.id })) === undefined) {
          void refresh();
          return;
        }
      }
    }
    await run("mail.ack", { box: USER_BOX, upto });
    void refresh();
  }

  /** @param {boolean} [next] @param {boolean} [focus] */
  function toggle(next = !open, focus = true) {
    open = next;
    el.hidden = !open;
    document.documentElement.toggleAttribute("data-px-chat", open);
    store(OPEN_KEY, open ? "1" : null);
    if (open) {
      addStyles();
      first = true;
      void refresh();
      if (focus) box.focus();
    }
  }

  return {
    el,
    toggle,
    /**
     * Opens the panel with `text` added to the message box, as a card
     * reference to ask about.
     * @param {string} text
     */
    compose(text) {
      toggle(true, false);
      const draft = box.value.trimEnd();
      box.value = draft === "" ? text : `${draft}\n${text}`;
      store(DRAFT_KEY, box.value);
      showCounter();
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    },
    openQuestion,
    isOpen: () => open,
    /** Opens the panel if it was open when the page was last used. */
    restore() {
      if (stored(OPEN_KEY) === "1") toggle(true, false);
    },
    refetch() {
      if (open) void refresh();
    },
    /** @param {{ type: string }[]} events */
    events(events) {
      if (!open) return;
      if (events.some((e) => REFETCH_ON.some((p) => e.type.startsWith(p)))) {
        void refresh();
      }
    },
  };
}

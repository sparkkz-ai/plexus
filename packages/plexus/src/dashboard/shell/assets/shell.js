// The page shell (ux/README.md sections 2, 3, 5 to 10): header, hash routes,
// needs-you, banners, toasts, error mapping, offline state, live updates and
// stale-revision conflicts. A view registers itself for a route with
// `registerView`; the module boots once the document has loaded.

import { mountAnnouncer } from "./announce.js";
import * as api from "./api.js";
import { approvalsView } from "./approvals.js";
import { attentionView } from "./attention.js";
import { confirmDialog } from "./board/labels.js";
import { createChat } from "./chat/chat.js";
import { cmdView } from "./cmd.js";
import { saveEdit as saveWithConflicts } from "./conflict.js";
import { loadContributions } from "./contributions.js";
import { closeTop, openDialog, trapFocus } from "./dialog.js";
import { h } from "./dom.js";
import { errorText } from "./errors.js";
import { createHeader } from "./header.js";
import { icon } from "./icons.js";
import { inboxView } from "./inbox.js";
import { globalAction, isTextField, SHORTCUTS } from "./keys.js";
import { createLive } from "./live.js";
import { mailboxView } from "./mailbox.js";
import { outboxView } from "./outbox.js";
import { parseRoute } from "./routes.js";
import { createScreen } from "./screen.js";
import { sessionsView } from "./sessions.js";
import { settingsView } from "./settings.js";
import { maybeOpenSetup, setupView } from "./setup.js";
import { applyTheme, reloadColours } from "./theme.js";
import { throttle } from "./timing.js";
import { mountToasts, showToast } from "./toasts.js";
import { boardView, cardView, placeholderView } from "./views.js";

/**
 * @typedef {import("./views.js").View} View
 * @typedef {import("./views.js").Mounted} Mounted
 * @typedef {import("./api.js").Reply} Reply
 */

export { setTheme } from "./theme.js";
export { api, showToast };

const OFFLINE_TIP = "Plexus server is not reachable";
const BOARD_EVERY_MS = 1000;

/** @type {Map<string, View>} */
const views = new Map([
  ["board", boardView],
  ["card", cardView],
  ["approvals", approvalsView],
  ["inbox", inboxView],
  ["outbox", outboxView],
  ["sessions", sessionsView],
  ["attention", attentionView],
  ["settings", settingsView],
  ["cmd", cmdView],
  ["mailbox", mailboxView],
  ["setup", setupView],
]);
const TITLES = /** @type {Record<string, string>} */ ({
  inbox: "Inbox",
  outbox: "Outbox history",
  sessions: "Sessions",
  attention: "Attention",
  settings: "Settings",
  proposal: "Config proposal",
  mailbox: "Mailbox",
  cmd: "Command",
  setup: "Setup",
});

/** @type {ReturnType<typeof createHeader> | null} */
let header = null;
/** @type {ReturnType<typeof createChat> | null} */
let chat = null;
/** @type {HTMLElement | null} */
let main = null;
/** @type {{ key: string, mounted: Mounted } | null} */
let current = null;
/** @type {{ el: HTMLElement, mounted: Mounted, opener: HTMLElement | null } | null} */
let overlay = null;
let mainHash = "#/board";
let offline = false;
/** @type {number | null} */
let pageApi = null;

/**
 * Registers the view for a route name (`board`, `inbox`, `card`, ...).
 * A later registration replaces the shell's own view.
 * @param {string} name
 * @param {View} view
 */
export function registerView(name, view) {
  views.set(name, view);
  if (current) {
    current = null;
    render();
  }
}

/**
 * Shows a failure as section 8 says.
 * @param {unknown} err
 * @param {{ thing?: string }} [options]
 */
function report(err, options = {}) {
  if (err instanceof api.NetworkError) return;
  if (!(err instanceof api.ApiError)) {
    showToast(String(err), { error: true });
    return;
  }
  if (err.status === 401) return;
  showToast(
    errorText(
      { ...err, message: err.message },
      { thing: options.thing, retryAfter: err.retryAfter },
    ),
    { error: true },
  );
  if (err.code === "not_found" || err.code === "conflict") refetchOpen();
}

/**
 * Runs a command (a write unless `read`), and shows a failure as a toast.
 * Resolves with the result, or undefined after a failure.
 * @param {string} name
 * @param {Record<string, unknown>} [args]
 * @param {{ thing?: string, read?: boolean }} [options]
 */
export async function run(name, args = {}, options = {}) {
  try {
    const reply = await (options.read ? api.read : api.write)(name, args);
    return reply.result;
  } catch (err) {
    report(err, options);
    return undefined;
  }
}

/**
 * Sends an edit that carries `expect_rev`; a conflict opens the dialog.
 * @param {import("./conflict.js").EditOptions} options
 */
export function saveEdit(options) {
  return saveWithConflicts(options, (err) => report(err));
}

/** @type {Set<(reply: Reply) => void>} */
const boardListeners = new Set();
boardListeners.add((reply) => void loadContributions(reply.result));
/** @type {Promise<Reply> | null} */
let boardInFlight = null;
/** @type {Promise<Reply> | null} */
let boardNext = null;

/**
 * `board.show`, shared by the header and the open screen. A call while one
 * is in flight gets the next fetch, which starts when that one ends, so a
 * board fetched after a write never predates it.
 * @returns {Promise<Reply>}
 */
function fetchBoard() {
  if (boardInFlight) {
    boardNext ??= boardInFlight
      .catch(() => {})
      .then(() => {
        boardNext = null;
        return fetchBoard();
      });
    return boardNext;
  }
  boardInFlight = api
    .read("board.show")
    .then((reply) => {
      for (const listener of boardListeners) listener(reply);
      return reply;
    })
    .finally(() => {
      boardInFlight = null;
    });
  return boardInFlight;
}

const refreshBoard = throttle(() => {
  fetchBoard().catch(() => {});
}, BOARD_EVERY_MS);

async function refreshCounts() {
  if (!header) return;
  const h1 = header;
  await Promise.all([
    api
      .read("inbox.list", { status: ["new"], limit: 500 })
      .then((r) => h1.count("inbox", r.result.items.length))
      .catch(() => {}),
  ]);
}

/** @type {import("./views.js").ViewContext} */
const context = {
  api,
  screen: createScreen,
  board: fetchBoard,
  onBoard(listener) {
    boardListeners.add(listener);
    return () => boardListeners.delete(listener);
  },
  run,
  chatAbout(text) {
    chat?.compose(text);
  },
  openChat(question) {
    if (question) void chat?.openQuestion(question);
    else chat?.toggle(true);
  },
  closePopup() {
    if (overlay) location.hash = mainHash;
  },
  replaceHash(hash) {
    history.replaceState(null, "", hash);
    mainHash = hash;
    if (current) current.key = keyOf(parseRoute(hash));
  },
};

/** @param {import("./routes.js").Route} route */
function keyOf(route) {
  return `${route.name}/${route.param}?${JSON.stringify(route.query)}`;
}

function refetchOpen() {
  current?.mounted.refetch();
  overlay?.mounted.refetch();
}

function refetchAll() {
  refreshBoard();
  void refreshCounts();
  refetchOpen();
  chat?.refetch();
}

const POLL_WAIT_MS = 130000;

/**
 * The header's Refresh: reloads everything, then runs every enabled
 * integration's poll (`schedule.run poll:<id>`, as the command does), skipping
 * one that is already running. Resolves when those polls have ended, after
 * toasting the error of each that failed.
 */
async function refreshAndPoll() {
  refetchAll();
  /** @type {string[]} */
  let started = [];
  try {
    const [plugins, schedules] = await Promise.all([
      api.read("plugin.list"),
      api.read("schedule.list"),
    ]);
    const off = new Set(
      plugins.result.plugins
        .filter((/** @type {any} */ p) => p.state === "disabled")
        .map((/** @type {any} */ p) => `poll:${p.id}`),
    );
    const due = schedules.result.schedules.filter(
      (/** @type {any} */ s) =>
        s.id.startsWith("poll:") && !s.running && !off.has(s.id),
    );
    const runs = await Promise.all(
      due.map((/** @type {any} */ s) =>
        api.write("schedule.run", { id: s.id }).then(
          () => s.id,
          () => null,
        ),
      ),
    );
    started = runs.filter((id) => id !== null);
    const until = Date.now() + POLL_WAIT_MS;
    /** @type {any[]} */
    let list = [];
    while (started.length > 0) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      list = (await api.read("schedule.list")).result.schedules;
      const busy = list.some(
        (/** @type {any} */ s) => started.includes(s.id) && s.running,
      );
      if (!busy || Date.now() > until) break;
    }
    for (const s of list) {
      if (!started.includes(s.id) || s.last_exit === "ok") continue;
      const why = s.last_error ?? s.last_reason ?? s.last_exit ?? "failed";
      showToast(`${s.id}: ${why}`, { error: true });
    }
  } catch (err) {
    if (!(err instanceof api.NetworkError))
      showToast(String(err), { error: true });
  }
  if (started.length > 0) refetchAll();
}

/** @param {string} name */
function viewFor(name) {
  return views.get(name) ?? placeholderView(TITLES[name] ?? name);
}

/**
 * @param {import("./routes.js").Route} route
 * @param {string} hash
 */
function mountMain(route, hash) {
  if (!main) return;
  current?.mounted.unmount?.();
  const view = viewFor(route.name);
  main.replaceChildren();
  main.dataset.view = route.name;
  mainHash = hash;
  current = {
    key: `${route.name}/${route.param}?${JSON.stringify(route.query)}`,
    mounted: view.mount(main, route, context),
  };
  document.title = `${view.title} · Plexus`;
}

/** Closes the popup for the user, asking first when typed text would be lost. */
async function leaveOverlay() {
  const leaving = overlay;
  if (!leaving) return;
  if (
    leaving.mounted.unsaved?.() &&
    !(await confirmDialog("Discard what you typed?", "Discard"))
  ) {
    return;
  }
  if (overlay === leaving) location.hash = mainHash;
}

function closeOverlay() {
  if (!overlay) return;
  const { opener } = overlay;
  overlay.mounted.unmount?.();
  overlay.el.remove();
  overlay = null;
  if (opener?.isConnected) opener.focus();
}

/**
 * @param {View} view
 * @param {import("./routes.js").Route} route
 */
function openOverlay(view, route) {
  closeOverlay();
  const content = h("div", { class: "px-popup-body" });
  const dialog = h(
    "div",
    {
      class: "px-dialog px-popup",
      role: "dialog",
      "aria-modal": "true",
      "aria-labelledby": "px-popup-title",
      "data-testid": "popup",
    },
    h(
      "button",
      {
        type: "button",
        class: "px-close",
        "aria-label": "Close",
        onclick: () => void leaveOverlay(),
      },
      icon("cancel", 20),
    ),
    content,
  );
  const el = h(
    "div",
    {
      class: "px-overlay",
      onclick: (/** @type {MouseEvent} */ e) => {
        if (e.target === el) void leaveOverlay();
      },
    },
    dialog,
  );
  trapFocus(dialog);
  const opener = /** @type {HTMLElement | null} */ (document.activeElement);
  document.body.append(el);
  overlay = { el, mounted: view.mount(content, route, context), opener };
  /** @type {HTMLElement} */ (dialog.querySelector(".px-close")).focus();
}

function render() {
  // The Needs-you page is the For your attention row (ux/README.md section 2).
  if (parseRoute(location.hash).name === "needs-you") {
    history.replaceState(null, "", "#/board?attention=1");
  }
  const route = parseRoute(location.hash);
  if (route.unknown) showToast("Page not found");
  const view = viewFor(route.name);
  if (typeof view.overlay === "function" ? view.overlay(route) : view.overlay) {
    if (!current) mountMain(parseRoute("#/board"), "#/board");
    openOverlay(view, route);
    return;
  }
  closeOverlay();
  const key = `${route.name}/${route.param}?${JSON.stringify(route.query)}`;
  if (current?.key !== key) {
    mountMain(route, route.unknown ? "#/board" : location.hash || "#/board");
  }
}

/** Disables or restores every write control (section 5, Offline). */
function applyOffline() {
  for (const el of document.querySelectorAll("[data-px-write]")) {
    const control = /** @type {HTMLButtonElement} */ (el);
    if (offline) {
      if (control.hasAttribute("data-px-offline-title")) continue;
      control.setAttribute("data-px-offline-title", control.title);
      control.disabled = true;
      control.title = OFFLINE_TIP;
    } else if (control.hasAttribute("data-px-offline-title")) {
      const title = control.getAttribute("data-px-offline-title");
      control.removeAttribute("data-px-offline-title");
      control.disabled = false;
      if (title) control.title = title;
      else control.removeAttribute("title");
    }
  }
}

/** @param {boolean} on */
function setOffline(on) {
  offline = on;
  document.documentElement.toggleAttribute("data-px-offline", on);
  applyOffline();
}

/** @param {unknown} value */
function seenApi(value) {
  if (typeof value !== "number") return;
  if (pageApi === null) pageApi = value;
  else if (value !== pageApi) header?.versionBanner();
}

/**
 * Runs a page-wide shortcut (ux/README.md section 12.1).
 * @param {string | null} action
 */
function shortcut(action) {
  if (!action) return;
  if (action.startsWith("go:")) {
    location.hash = `#/${action.slice(3)}`;
  } else if (action === "filter") {
    /** @type {HTMLElement | null} */ (
      document.querySelector('[data-px-filter][aria-expanded="false"]')
    )?.click();
  } else if (action === "needs-you") {
    location.hash = "#/board?attention=1";
  } else if (action === "help") {
    openDialog({
      title: "Keyboard shortcuts",
      content: [
        h(
          "dl",
          { class: "px-keys" },
          SHORTCUTS.flatMap(([keys, what]) => [
            h("dt", {}, h("kbd", {}, keys)),
            h("dd", {}, what),
          ]),
        ),
      ],
    });
  } else if (action === "chat") chat?.toggle();
}

function boot() {
  applyTheme();
  const top = h("div", { class: "px-top" });
  main = h("main", { class: "px-screen", "data-testid": "screen" });
  document.body.replaceChildren(top, main);
  mountToasts(document.body);
  mountAnnouncer(document.body);
  chat = createChat({ api, run });
  const panel = chat;
  document.body.append(panel.el);
  const hdr = createHeader(top, {
    run: (command) => run(command),
    toggleChat: () => panel.toggle(),
    refresh: refreshAndPoll,
  });
  header = hdr;
  boardListeners.add((reply) => hdr.board(reply.result));

  new MutationObserver(() => {
    if (offline) applyOffline();
  }).observe(document.body, { childList: true, subtree: true });
  window.addEventListener("hashchange", render);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") refetchOpen();
  });
  /** @type {string | null} */
  let pending = null;
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (closeTop()) return;
      if (overlay) void leaveOverlay();
      else if (panel.isOpen()) panel.toggle(false);
      return;
    }
    if (e.defaultPrevented) return;
    const step = globalAction(pending, {
      key: e.key,
      altKey: e.altKey,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      inText: isTextField(e.target),
    });
    pending = step.pending;
    if (step.action) e.preventDefault();
    shortcut(step.action);
  });

  render();
  void maybeOpenSetup(context);
  panel.restore();
  refreshBoard();
  void refreshCounts();

  const live = createLive({
    hello: (data) => seenApi(data?.api),
    change(data) {
      refreshBoard();
      /** @type {{ type: string, job: string | null, id: string }[]} */
      const events = Array.isArray(data?.events) ? data.events : [];
      if (
        events.some(
          (e) => e.type.startsWith("inbox.") || e.type === "action.state",
        )
      ) {
        void refreshCounts();
      }
      if (events.some((e) => e.type === "config.changed")) reloadColours();
      current?.mounted.events?.(events);
      overlay?.mounted.events?.(events);
      panel.events(events);
    },
    reset: refetchAll,
    back: refetchAll,
    state(state) {
      hdr.connection(state);
      setOffline(state === "offline");
    },
  });
  fetch("/health", { cache: "no-store" })
    .then((res) => res.json())
    .then((body) => seenApi(body?.api))
    .catch(() => {})
    .finally(() => live.start());
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
}

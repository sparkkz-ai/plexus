// The header (ux/README.md section 3): tabs with counts, the needs-you flag
// and drawer, the connection dot and the banners.

import { filterHash, readFilters } from "./board/model.js";
import { h } from "./dom.js";
import {
  bannerItem,
  dismissKey,
  flagState,
  itemRoute,
  severity,
  sortItems,
  today,
} from "./needs-you.js";
import { setTheme, storedTheme } from "./theme.js";

/** @typedef {import("./needs-you.js").NeedsYouItem} NeedsYouItem */

const DOT = {
  live: "● Live",
  reconnecting: "◌ Reconnecting",
  offline: "○ Offline",
};

/** @param {string} kind */
function dismissed(kind) {
  try {
    return localStorage.getItem(dismissKey(kind)) === today(new Date());
  } catch {
    return false;
  }
}

/**
 * @param {HTMLElement} container
 * @param {{ run: (command: string) => Promise<unknown>,
 *   chat?: () => void, toggleChat?: () => void,
 *   refresh?: () => unknown }} actions
 */
export function createHeader(container, actions) {
  /** @type {NeedsYouItem[]} */
  let items = [];

  const count = (/** @type {string} */ label) =>
    h("span", { class: "px-count", "aria-label": `${label}`, hidden: true });
  const inboxCount = count("new inbox items");
  const outboxCount = count("open outbox actions");
  const flag = h("button", {
    type: "button",
    class: "px-flag",
    "data-testid": "needs-you-flag",
    hidden: true,
    onclick: () => toggleDrawer(),
  });
  const refresh = h(
    "button",
    {
      type: "button",
      class: "px-refresh",
      onclick: async () => {
        if (refresh.dataset.polling) return;
        refresh.dataset.polling = "1";
        refresh.textContent = "Polling…";
        refresh.setAttribute("aria-busy", "true");
        try {
          await actions.refresh?.();
        } finally {
          delete refresh.dataset.polling;
          refresh.removeAttribute("aria-busy");
          refresh.textContent = "Refresh";
        }
      },
    },
    "Refresh",
  );
  const dot = h("span", {
    class: "px-dot",
    "data-testid": "connection",
    role: "status",
  });
  const updated = h("span", {
    class: "px-updated",
    "data-testid": "last-updated",
  });
  const theme = h(
    "select",
    {
      "aria-label": "Theme",
      onchange: () =>
        setTheme(
          /** @type {"system" | "light" | "dark"} */ (
            /** @type {HTMLSelectElement} */ (theme).value
          ),
        ),
    },
    [
      ["system", "System"],
      ["light", "Light"],
      ["dark", "Dark"],
    ].map(([value, label]) =>
      h("option", { value, selected: value === storedTheme() }, label),
    ),
  );
  /** @type {string[]} */
  let projects = [];
  const project = h("select", {
    "aria-label": "Project",
    onchange: () => {
      const query = Object.fromEntries(
        new URLSearchParams(location.hash.split("?")[1] ?? ""),
      );
      const value = /** @type {HTMLSelectElement} */ (project).value;
      location.hash = filterHash({ ...readFilters(query), label: value });
    },
  });
  const projectBox = h(
    "label",
    { class: "px-project", hidden: true },
    "Project ",
    project,
  );
  const banners = h("div", { class: "px-banners" });
  const versionSlot = h("div");
  const bannerSlot = h("div");
  banners.append(versionSlot, bannerSlot);

  const menu = h(
    "button",
    {
      type: "button",
      class: "px-menu-button",
      "aria-label": "Menu",
      "aria-expanded": "false",
      "aria-controls": "px-tabs",
      onclick: () => toggleMenu(),
    },
    "☰",
  );
  const header = h(
    "header",
    { class: "px-header" },
    h("a", { class: "px-logo", href: "#/board" }, "Plexus"),
    updated,
    menu,
    h(
      "nav",
      {
        class: "px-tabs",
        id: "px-tabs",
        "aria-label": "Screens",
        onclick: () => toggleMenu(false),
      },
      h("a", { href: "#/board" }, "Board"),
      h("a", { href: "#/inbox" }, "Inbox", inboxCount),
      h("a", { href: "#/outbox" }, "Outbox", outboxCount),
      h("a", { href: "#/sessions" }, "Sessions"),
    ),
    h(
      "div",
      { class: "px-header-end" },
      flag,
      projectBox,
      theme,
      refresh,
      h(
        "button",
        {
          type: "button",
          class: "px-chat-button",
          onclick: () => actions.toggleChat?.(),
        },
        "Chat",
      ),
      h("a", { href: "#/settings/policy", "aria-label": "Settings" }, "⚙"),
      dot,
    ),
  );
  const drawer = h("div", {
    class: "px-drawer",
    role: "dialog",
    "aria-label": "Needs you",
    "data-testid": "needs-you-drawer",
    hidden: true,
  });
  container.append(header, banners, drawer);

  /** Marks the tab of the open screen. */
  function markTab() {
    const name = location.hash.split(/[/?]/)[1] || "board";
    for (const a of header.querySelectorAll(".px-tabs a")) {
      const on = a.getAttribute("href") === `#/${name}`;
      if (on) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    }
  }
  /** The project selector: on the board, with the project label in the hash. */
  function drawProject() {
    const onBoard = (location.hash.split(/[/?]/)[1] || "board") === "board";
    const current =
      new URLSearchParams(location.hash.split("?")[1] ?? "").get("label") ?? "";
    const chosen = current.startsWith("project:") ? current : "";
    const names = [...new Set([...projects, ...(chosen ? [chosen] : [])])];
    projectBox.hidden = !onBoard || names.length === 0;
    project.replaceChildren(
      h("option", { value: "" }, "All"),
      ...names.map((n) =>
        h("option", { value: n, selected: n === chosen }, n.slice(8)),
      ),
    );
  }
  window.addEventListener("hashchange", () => {
    markTab();
    drawProject();
  });
  markTab();

  /** On phones the tabs are in the menu (ux/README.md section 11). @param {boolean} [open] */
  function toggleMenu(open = !header.hasAttribute("data-menu-open")) {
    header.toggleAttribute("data-menu-open", open);
    menu.setAttribute("aria-expanded", String(open));
  }

  function renderDrawer() {
    const close = h(
      "button",
      {
        type: "button",
        class: "px-close",
        "aria-label": "Close",
        onclick: () => toggleDrawer(false),
      },
      "×",
    );
    const rows = sortItems(items).map((item) => {
      const target = itemRoute(item);
      return h(
        "li",
        { class: `px-needs px-needs-${severity(item.kind)}` },
        h(
          "a",
          {
            href: target ?? "#",
            onclick: (/** @type {Event} */ e) => {
              if (!target) {
                e.preventDefault();
                actions.chat?.();
              }
              toggleDrawer(false);
            },
          },
          item.text,
        ),
      );
    });
    drawer.replaceChildren(
      h("h2", {}, "Needs you"),
      close,
      rows.length > 0 ? h("ul", {}, rows) : h("p", {}, "Nothing needs you."),
    );
  }

  /** @param {boolean} [open] */
  function toggleDrawer(open = drawer.hidden) {
    drawer.hidden = !open;
    if (open) {
      renderDrawer();
      /** @type {HTMLElement | null} */ (
        drawer.querySelector("a, button")
      )?.focus();
    }
  }

  function renderBanner() {
    const item = bannerItem(items, dismissed);
    if (!item) {
      bannerSlot.replaceChildren();
      return;
    }
    const act =
      item.kind === "backup" && item.command
        ? h(
            "button",
            {
              type: "button",
              "data-px-write": "",
              onclick: () =>
                void actions.run(/** @type {string} */ (item.command)),
            },
            "Back up now",
          )
        : h("a", { href: itemRoute(item) ?? "#/board" }, "Open settings");
    const dismiss = h(
      "button",
      {
        type: "button",
        onclick: () => {
          try {
            localStorage.setItem(dismissKey(item.kind), today(new Date()));
          } catch {}
          renderBanner();
        },
      },
      "Dismiss for today",
    );
    bannerSlot.replaceChildren(
      h(
        "div",
        { class: "px-banner", role: "status", "data-testid": "banner" },
        h("span", {}, `⚠ ${item.text}`),
        act,
        dismiss,
      ),
    );
  }

  return {
    /** @param {{ needs_you?: NeedsYouItem[], columns?: any[] }} board `board.show`'s result. */
    board(board) {
      items = board.needs_you ?? [];
      projects = [
        ...new Set(
          (board.columns ?? []).flatMap((/** @type {any} */ c) =>
            (c.cards ?? []).flatMap((/** @type {any} */ card) =>
              (card.labels ?? []).filter((/** @type {string} */ l) =>
                l.startsWith("project:"),
              ),
            ),
          ),
        ),
      ].sort();
      drawProject();
      updated.textContent = `Last updated ${new Date().toLocaleTimeString([], { hour12: false })}`;
      const state = flagState(items);
      flag.hidden = state.count === 0;
      flag.textContent = `⚑ ${state.count}`;
      flag.setAttribute(
        "aria-label",
        `Needs you: ${state.count} ${state.count === 1 ? "item" : "items"}${state.severity === "error" ? ", with errors" : ""}`,
      );
      flag.className = `px-flag px-flag-${state.severity ?? "none"}`;
      renderBanner();
      if (!drawer.hidden) renderDrawer();
    },
    /** @param {"inbox" | "outbox"} which @param {number} n */
    count(which, n) {
      const el = which === "inbox" ? inboxCount : outboxCount;
      el.hidden = n === 0;
      el.textContent = n === 0 ? "" : `(${n})`;
    },
    /** @param {"live" | "reconnecting" | "offline"} state */
    connection(state) {
      dot.textContent = DOT[state];
      dot.className = `px-dot px-dot-${state}`;
    },
    versionBanner() {
      if (versionSlot.firstChild) return;
      versionSlot.append(
        h(
          "div",
          {
            class: "px-banner",
            role: "status",
            "data-testid": "version-banner",
          },
          h("span", {}, "Plexus was updated."),
          h(
            "button",
            { type: "button", onclick: () => location.reload() },
            "Reload",
          ),
        ),
      );
    },
    closeDrawer: () => toggleDrawer(false),
    openDrawer: () => toggleDrawer(true),
    drawerOpen: () => !drawer.hidden,
  };
}

// The header: tabs with counts, the needs-you flag (a link to the For your
// attention row on the Board), the themes, the connection dot and the
// banners.

import { boardProjects, filterHash, readFilters } from "./board/model.js";
import { h } from "./dom.js";
import { icon, mark } from "./icons.js";
import {
  bannerItem,
  dismissKey,
  flagState,
  itemRoute,
  today,
} from "./needs-you.js";
import { setTheme, shownTheme, THEME_EVENT, THEMES } from "./theme.js";

/** @typedef {import("./needs-you.js").NeedsYouItem} NeedsYouItem */

const DOT = {
  live: ["●", "Live"],
  reconnecting: ["◌", "Reconnecting"],
  offline: ["○", "Offline"],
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
 *   toggleChat?: () => void, refresh?: () => unknown }} actions
 */
export function createHeader(container, actions) {
  /** @type {NeedsYouItem[]} */
  let items = [];

  const count = (/** @type {string} */ label) =>
    h("span", { class: "px-count", "aria-label": `${label}`, hidden: true });
  const inboxCount = count("new inbox items");
  const flag = h("a", {
    href: "#/board?attention=1",
    class: "px-flag",
    "data-testid": "needs-you-flag",
    hidden: true,
  });
  const refresh = h(
    "button",
    {
      type: "button",
      class: "px-refresh px-icon-button",
      "aria-label": "Refresh",
      title: "Refresh, and check the integrations now",
      onclick: async () => {
        if (refresh.dataset.polling) return;
        refresh.dataset.polling = "1";
        refresh.setAttribute("aria-label", "Polling…");
        refresh.setAttribute("aria-busy", "true");
        try {
          await actions.refresh?.();
        } finally {
          delete refresh.dataset.polling;
          refresh.removeAttribute("aria-busy");
          refresh.setAttribute("aria-label", "Refresh");
        }
      },
    },
    icon("sync"),
  );
  const dot = h("span", {
    class: "px-dot",
    "data-testid": "connection",
    role: "status",
  });
  const swatches = [...THEMES].map(([value, label]) =>
    h(
      "button",
      {
        type: "button",
        class: "px-theme-button",
        "aria-label": label,
        title: label,
        "data-theme-choice": value,
        onclick: () => setTheme(value),
      },
      h("span", { class: "px-swatch", "data-swatch": value }),
    ),
  );
  const theme = h(
    "div",
    { class: "px-themes", role: "group", "aria-label": "Theme" },
    swatches,
  );
  function markTheme() {
    const now = shownTheme();
    for (const b of swatches) {
      b.setAttribute("aria-pressed", String(b.dataset.themeChoice === now));
    }
  }
  markTheme();
  window.addEventListener(THEME_EVENT, markTheme);
  window
    .matchMedia("(prefers-color-scheme: dark)")
    .addEventListener("change", markTheme);
  /** @type {string[]} */
  let projects = [];
  const project = h("select", {
    "aria-label": "Project",
    onchange: () => {
      const query = Object.fromEntries(
        new URLSearchParams(location.hash.split("?")[1] ?? ""),
      );
      const value = /** @type {HTMLSelectElement} */ (project).value;
      location.hash = filterHash({ ...readFilters(query), project: value });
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
      class: "px-menu-button px-icon-button",
      "aria-label": "Menu",
      "aria-expanded": "false",
      "aria-controls": "px-tabs",
      onclick: () => toggleMenu(),
    },
    icon("menu"),
  );
  const header = h(
    "header",
    { class: "px-header" },
    h("a", { class: "px-logo", href: "#/board" }, mark(), "Plexus"),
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
        icon("chat", 20),
        "Chat",
      ),
      h(
        "a",
        {
          class: "px-icon-button",
          href: "#/settings/policy",
          "aria-label": "Settings",
          title: "Settings",
        },
        icon("settings", 24),
      ),
      dot,
    ),
  );
  container.append(header, banners);

  /** Marks the tab of the open screen. */
  function markTab() {
    const name = location.hash.split(/[/?]/)[1] || "board";
    for (const a of header.querySelectorAll(".px-tabs a")) {
      const on = a.getAttribute("href") === `#/${name}`;
      if (on) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    }
  }
  /** The project selector: on the board, with the project id in the hash. */
  function drawProject() {
    const onBoard = (location.hash.split(/[/?]/)[1] || "board") === "board";
    const current =
      new URLSearchParams(location.hash.split("?")[1] ?? "").get("project") ??
      "";
    const chosen = current;
    const names = [...new Set([...projects, ...(chosen ? [chosen] : [])])];
    projectBox.hidden = !onBoard || names.length === 0;
    project.replaceChildren(
      h("option", { value: "" }, "All"),
      ...names.map((n) => h("option", { value: n, selected: n === chosen }, n)),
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
      projects = boardProjects(board.columns ?? []);
      drawProject();
      dot.title = `Last updated ${new Date().toLocaleTimeString([], { hour12: false })}`;
      const state = flagState(items);
      flag.hidden = state.count === 0;
      flag.textContent = `⚑ ${state.count}`;
      flag.setAttribute(
        "aria-label",
        `Needs you: ${state.count} ${state.count === 1 ? "item" : "items"}${state.severity === "error" ? ", with errors" : ""}`,
      );
      flag.className = `px-flag px-flag-${state.severity ?? "none"}`;
      renderBanner();
    },
    /** @param {"inbox"} _which @param {number} n */
    count(_which, n) {
      inboxCount.hidden = n === 0;
      inboxCount.textContent = n === 0 ? "" : `(${n})`;
    },
    /** @param {"live" | "reconnecting" | "offline"} state */
    connection(state) {
      // While all is well the dot is enough; its word stays for screen readers.
      const [sign, word] = DOT[state];
      dot.replaceChildren(
        `${sign} `,
        h("span", { class: state === "live" ? "px-sr" : null }, word),
      );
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
  };
}

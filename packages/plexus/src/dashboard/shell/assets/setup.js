// First-run setup (ux/settings.md section 4): route `#/setup`, a checklist
// built from existing commands only. The first load in a browser opens it
// when any check is not ok, until the user chooses Done or Skip
// (`localStorage` key `px.setup.seen`).

import { openBackup } from "./backup.js";
import { h } from "./dom.js";
import {
  canFinishSetup,
  needsSetup,
  SETUP_SEEN,
  setupChecks,
} from "./upkeep-data.js";

/**
 * @typedef {import("./views.js").ViewContext} ViewContext
 * @typedef {import("./upkeep-data.js").SetupCheck} SetupCheck
 */

const MARK = { ok: "✓", warn: "⚠", error: "✕" };

/**
 * Fetches the checklist's inputs and builds its rows.
 * @param {ViewContext} ctx
 * @returns {Promise<{ result: SetupCheck[], rev: number }>}
 */
async function loadChecks(ctx) {
  const [status, plugins, secrets, board, policy, doctor] = await Promise.all([
    ctx.api.read("host.status"),
    ctx.api.read("plugin.list"),
    ctx.api.read("secret.list"),
    ctx.board(),
    ctx.api.read("policy.show"),
    ctx.api.read("doctor.run"),
  ]);
  const replies = [status, plugins, secrets, board, policy, doctor];
  return {
    result: setupChecks({
      status: status.result,
      plugins: plugins.result.plugins,
      secrets: secrets.result.secrets,
      backup: board.result.backup ?? { last: null, warn: true },
      policy: policy.result,
      doctor: doctor.result,
    }),
    rev: Math.max(...replies.map((r) => r.rev)),
  };
}

/** Marks setup as seen and goes to the Board. */
function leave() {
  localStorage.setItem(SETUP_SEEN, "1");
  location.hash = "#/board";
}

/**
 * The inline `secret.set` form of a missing secret.
 * @param {string} name
 * @param {ViewContext} ctx
 * @param {() => void} refetch
 */
function secretForm(name, ctx, refetch) {
  const value = /** @type {HTMLInputElement} */ (
    h("input", {
      type: "password",
      autocomplete: "off",
      "aria-label": `Value for ${name}`,
    })
  );
  return h(
    "form",
    {
      class: "px-field",
      onsubmit: async (/** @type {Event} */ e) => {
        e.preventDefault();
        if (value.value === "") return;
        const args = { name, value: value.value };
        try {
          await ctx.run("secret.set", args, { thing: `Secret ${name}` });
        } finally {
          value.value = "";
          args.value = "";
        }
        refetch();
      },
    },
    value,
    h("button", { type: "submit", "data-px-write": true }, "Save"),
  );
}

/**
 * @param {SetupCheck} row
 * @param {ViewContext} ctx
 * @param {() => void} refetch
 * @param {HTMLElement} extra Where an inline form opens.
 */
function action(row, ctx, refetch, extra) {
  /** @param {string} hash @param {string} text */
  const link = (hash, text) => h("a", { href: hash }, text);
  if (row.action === "policy")
    return link("#/settings/policy", "Review policy");
  if (row.action === "doctor") return link("#/settings/doctor", "Open Doctor");
  if (row.state === "ok") return null;
  if (row.action === "plugins")
    return link("#/settings/plugins", "Open Plugins");
  if (row.action === "backup") {
    return h(
      "button",
      {
        type: "button",
        "data-px-write": true,
        onclick: () => openBackup(ctx, refetch),
      },
      "Back up now",
    );
  }
  const name = row.id.slice("secret:".length);
  return h(
    "button",
    {
      type: "button",
      onclick: () => extra.replaceChildren(secretForm(name, ctx, refetch)),
    },
    "Set secret",
  );
}

/** @type {import("./views.js").View} */
export const setupView = {
  title: "Setup",
  mount(el, _route, ctx) {
    if (!document.querySelector('link[href="/assets/settings.css"]')) {
      document.head.append(
        h("link", { rel: "stylesheet", href: "/assets/settings.css" }),
      );
    }
    const body = h("div");
    const done = /** @type {HTMLButtonElement} */ (
      h("button", { type: "button", disabled: true, onclick: leave }, "Done")
    );
    const screen = ctx.screen({
      container: body,
      load: () => loadChecks(ctx),
      render: (/** @type {SetupCheck[]} */ rows) => {
        done.disabled = !canFinishSetup(rows);
        const refetch = () => void screen.refetch();
        return [
          h(
            "ul",
            { class: "px-setup-checks" },
            rows.map((row) => {
              const extra = h("div");
              return h(
                "li",
                { "data-check": row.state },
                h(
                  "span",
                  { class: `px-setup-mark px-setup-${row.state}` },
                  MARK[row.state],
                ),
                " ",
                h("span", { class: "px-setup-label" }, row.label),
                " ",
                h("span", {}, row.text),
                " ",
                action(row, ctx, refetch, extra),
                extra,
              );
            }),
          ),
        ];
      },
    });
    el.append(
      h(
        "section",
        { class: "px-setup", "aria-label": "Set up Plexus" },
        h("h1", {}, "Set up Plexus"),
        body,
        h(
          "div",
          { class: "px-dialog-actions" },
          h("button", { type: "button", onclick: leave }, "Skip for now"),
          done,
        ),
      ),
    );
    void screen.refetch();
    return { refetch: () => {} };
  },
};

/**
 * On the first load in a browser, opens `#/setup` when any check is not ok.
 * Only from the Board, so a link to another screen is followed.
 * @param {ViewContext} ctx
 */
export async function maybeOpenSetup(ctx) {
  const onBoard = () => ["", "#", "#/", "#/board"].includes(location.hash);
  if (localStorage.getItem(SETUP_SEEN) !== null || !onBoard()) return;
  let rows;
  try {
    rows = (await loadChecks(ctx)).result;
  } catch {
    return;
  }
  if (needsSetup(rows) && onBoard()) location.hash = "#/setup";
}

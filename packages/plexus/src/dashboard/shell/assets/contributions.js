// Package contributions on the page (ux/contributions.md): loads the
// `cardRenderer` modules that `board.show` lists, keeps the import failures
// for Settings > Plugins, and runs `action` contributions. A renderer only
// draws; an action calls its one command with the user's sign-in, which the
// server checks as for any other call.

import * as api from "./api.js";
import { confirmDialog } from "./board/labels.js";
import { replaceRenderers } from "./card/renderers.js";
import {
  actionsFor,
  askList,
  buildArgs,
  missingFrom,
} from "./contributions-model.js";
import { openDialog } from "./dialog.js";
import { h } from "./dom.js";
import { errorText } from "./errors.js";
import { showToast } from "./toasts.js";

const NOT_AVAILABLE = "Not available for this card";
const MISSING_ARGUMENT =
  "This action is missing an argument; tell the package author.";

/**
 * @typedef {import("./contributions-model.js").ActionEntry} ActionEntry
 * @typedef {{ module: string, package: string, message: string }} LoadError
 */

/** @type {any[]} */
let entries = [];
/** @type {Map<string, any>} */
const cards = new Map();
/** Module URLs already imported or tried. @type {Set<string>} */
const tried = new Set();
/** Imported modules by URL. @type {Map<string, any>} */
const loadedModules = new Map();
/** The renderers registered from the last board. @type {[string, any][]} */
let applied = [];
/** @type {LoadError[]} */
const failures = [];
/** @type {Set<() => void>} */
const failureListeners = new Set();

/**
 * A `cardRenderer` entry whose URL is the one the server serves its module
 * at; the page imports no other URL.
 * @param {any} c
 */
function isRenderer(c) {
  return (
    c?.type === "cardRenderer" &&
    typeof c.url === "string" &&
    c.url === `/ext/${c.package}/${c.module}`
  );
}

/**
 * Takes a `board.show` result: keeps its card models and contributions, and
 * imports each renderer module not tried yet. Modules load in parallel and
 * register in list order, so of equal kinds the later (higher layer) wins.
 * Renderers the board no longer lists are dropped.
 * @param {{ columns?: { cards?: any[] }[], contributions?: any[] }} board
 */
export async function loadContributions(board) {
  cards.clear();
  for (const col of board.columns ?? []) {
    for (const c of col.cards ?? []) cards.set(String(c.id), c);
  }
  entries = board.contributions ?? [];
  const listed = entries.filter(isRenderer);
  const fresh = listed.filter((c) => !tried.has(c.url));
  for (const c of fresh) tried.add(c.url);
  const loaded = await Promise.allSettled(fresh.map((c) => import(c.url)));
  let failed = false;
  loaded.forEach((res, i) => {
    const c = fresh[i];
    if (res.status === "fulfilled") {
      loadedModules.set(c.url, res.value);
      return;
    }
    failed = true;
    const message =
      res.reason instanceof Error ? res.reason.message : String(res.reason);
    console.error(
      `Renderer ${c.module} from ${c.package} failed to load:`,
      res.reason,
    );
    failures.push({ module: c.module, package: c.package, message });
  });
  /** @type {[string, any][]} */
  const next = listed
    .filter((c) => loadedModules.has(c.url))
    .map((c) => [String(c.kind), loadedModules.get(c.url)]);
  const same =
    next.length === applied.length &&
    next.every(([k, m], i) => applied[i][0] === k && applied[i][1] === m);
  if (!same) {
    replaceRenderers(
      applied.map(([k]) => k),
      next,
    );
    applied = next;
  }
  if (failed) for (const listener of failureListeners) listener();
}

/** The renderer modules that failed to load. @returns {LoadError[]} */
export function loadErrors() {
  return [...failures];
}

/**
 * A list of the load failures for Settings > Plugins, kept up to date while
 * it is on the page.
 * @returns {HTMLElement}
 */
export function loadErrorList() {
  const list = h("ul", { class: "px-renderer-errors" });
  let shown = false;
  const draw = () => {
    if (list.isConnected) shown = true;
    else if (shown) {
      failureListeners.delete(draw);
      return;
    }
    list.replaceChildren(
      ...failures.map((f) =>
        h(
          "li",
          { class: "px-warn", "data-renderer-error": "" },
          `Renderer ${f.module} from ${f.package} failed to load: ${f.message}`,
        ),
      ),
    );
  };
  failureListeners.add(draw);
  draw();
  return list;
}

/**
 * The card model of `id` from the last board, or null.
 * @param {string} id
 */
export function cardModel(id) {
  return cards.get(id) ?? null;
}

/**
 * Asks one `$ask` value; null on Cancel.
 * @param {string} title
 * @param {{ label: string, multiline: boolean }} ask
 * @returns {Promise<string | null>}
 */
function askValue(title, ask) {
  return new Promise((resolve) => {
    /** @type {string | null} */
    let answer = null;
    const field = /** @type {HTMLInputElement} */ (
      ask.multiline ? h("textarea", { rows: 5 }) : h("input", { type: "text" })
    );
    const ok = () => {
      answer = field.value;
      dialog.close();
    };
    if (!ask.multiline) {
      field.addEventListener("keydown", (e) => {
        if (e.key === "Enter") ok();
      });
    }
    const dialog = openDialog({
      title,
      onClose: () => resolve(answer),
      content: [
        h("label", { class: "px-field" }, h("span", {}, ask.label), field),
        h(
          "div",
          { class: "px-actions" },
          h("button", { type: "button", onclick: ok }, "Run"),
          h(
            "button",
            { type: "button", onclick: () => dialog.close() },
            "Cancel",
          ),
        ),
      ],
    });
    field.focus();
  });
}

/**
 * Runs an action for a card: the `$ask` dialogs, the confirm, then the
 * command; the result's message or the error is a toast.
 * @param {ActionEntry} entry
 * @param {any} model
 */
export async function runAction(entry, model) {
  /** @type {string[]} */
  const answers = [];
  for (const ask of askList(entry.params)) {
    const value = await askValue(entry.label, ask);
    if (value === null) return;
    answers.push(value);
  }
  if (entry.confirm === true) {
    if (!(await confirmDialog(`Run ${entry.label}?`, "Run"))) return;
  }
  const args = buildArgs(entry.params, model, answers);
  try {
    const reply = await api.write(entry.command, args);
    const message = reply.result?.message;
    if (typeof message === "string" && message) showToast(message);
  } catch (err) {
    const e = /** @type {any} */ (err);
    if (e?.status === 401) return;
    showToast(e?.code === "usage" ? MISSING_ARGUMENT : errorText(e), {
      error: true,
    });
  }
}

/**
 * Buttons for the contributed actions that apply to a card. An action whose
 * `$from` resolves to nothing is disabled with the reason as its title.
 * @param {any} model
 * @param {{ role?: string, after?: () => void }} [options] `role`: the
 *   buttons' role (`menuitem` in a menu); `after`: called once chosen.
 * @returns {HTMLElement[]}
 */
export function actionButtons(model, options = {}) {
  return actionsFor(String(model?.kind ?? ""), entries).map((entry) => {
    const off = missingFrom(entry.params, model);
    return h(
      "button",
      {
        type: "button",
        role: options.role ?? null,
        // Not a write control when off, so going online leaves it disabled.
        "data-px-write": off ? null : "",
        "data-contribution": entry.package ?? "",
        disabled: off,
        title: off ? NOT_AVAILABLE : null,
        onclick: () => {
          options.after?.();
          void runAction(entry, model);
        },
      },
      entry.label,
    );
  });
}

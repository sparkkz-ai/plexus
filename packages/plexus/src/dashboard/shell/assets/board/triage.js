// The buttons on the board's triage tiles (BD-1): Create job and Dismiss on
// a raw inbox item, Done on a reminder, and Dismiss and Start work on a
// triaged job in the Incoming row. Each button runs a command the page
// already has; the item menu of the Inbox screen is unchanged.

import { openDialog } from "../dialog.js";
import { h } from "../dom.js";
import { acceptForm } from "../inbox.js";
import { showToast } from "../toasts.js";
import { confirmDialog } from "./labels.js";
import { isPullRequest, startJob, startLabel, startReview } from "./start.js";

/** @typedef {import("../views.js").ViewContext} ViewContext */

/** Id of the row whose jobs are triaged work the owner decides on. */
export const INCOMING_ROW = "incoming";

/**
 * Ids of the job cards the last board showed in the Incoming row, so the
 * card popup offers the same buttons.
 * @type {Set<string>}
 */
const incoming = new Set();

/**
 * Remembers the Incoming cards of a board.
 * @param {{ row?: string, cards?: { id: string }[] }[]} columns
 */
export function noteIncoming(columns) {
  incoming.clear();
  for (const col of columns) {
    if (col.row !== INCOMING_ROW) continue;
    for (const c of col.cards ?? []) incoming.add(String(c.id));
  }
}

/** Without a board, the default Incoming row's rule. */
const INCOMING_TYPES = ["fyi", "alert", "review"];

/**
 * The buttons of a triaged job in the card popup: Dismiss and Start work, as
 * on its tile in the Incoming row; none for other jobs.
 * @param {{ id: string, type: string, status: string }} job
 * @returns {("dismiss-job" | "start")[]}
 */
export function jobButtons(job) {
  const id = `job:${job.id}`;
  const shown =
    incoming.size > 0 || incoming.has(id)
      ? incoming.has(id)
      : job.status === "todo" && INCOMING_TYPES.includes(job.type);
  return shown ? ["dismiss-job", "start"] : [];
}

/** Jobs of this type are dismissed without a confirm. */
const NO_CONFIRM_TYPE = "fyi";

/**
 * The buttons a card has on the board, in order.
 * @param {{ id: string, kind?: string, itemKind?: string | null }} card
 * @param {{ id: string, row?: string }} column The column that shows it.
 * @returns {("create" | "review-pr" | "dismiss-item" | "reminder-done" | "dismiss-job" | "start")[]}
 */
export function triageButtons(card, column) {
  const id = String(card.id);
  if (id.startsWith("inbox:")) {
    return [isPullRequest(card) ? "review-pr" : "create", "dismiss-item"];
  }
  if (id.startsWith("reminder:")) return ["reminder-done"];
  if (id.startsWith("job:") && column.row === INCOMING_ROW) {
    return ["dismiss-job", "start"];
  }
  return [];
}

/**
 * The job type of a job card, from its kind.
 * @param {{ kind?: string }} card
 */
export const jobTypeOf = (card) => String(card.kind ?? "").replace(/^job:/, "");

/**
 * Asks for a short, optional reason; null on Cancel.
 * @param {string} title What is being dismissed.
 * @returns {Promise<string | null>}
 */
function askReason(title) {
  return new Promise((resolve) => {
    /** @type {string | null} */
    let answer = null;
    const input = /** @type {HTMLInputElement} */ (
      h("input", {
        type: "text",
        "aria-label": "Reason",
        placeholder: "Why (optional)",
        maxlength: "500",
      })
    );
    const ok = () => {
      answer = input.value.trim();
      dialog.close();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") ok();
    });
    const dialog = openDialog({
      title: `Dismiss ${title}`,
      onClose: () => resolve(answer),
      content: [
        input,
        h(
          "div",
          { class: "px-actions" },
          h("button", { type: "button", onclick: ok }, "Dismiss"),
          h(
            "button",
            { type: "button", onclick: () => dialog.close() },
            "Cancel",
          ),
        ),
      ],
    });
    input.focus();
  });
}

/**
 * Runs one triage button.
 * @param {ViewContext} ctx
 * @param {ReturnType<typeof triageButtons>[number]} button
 * @param {{ id: string, title: string, kind?: string, key?: string }} card
 * @param {() => Promise<void> | void} changed Called after a change, to load
 *   the board and the inbox again.
 */
export async function runTriage(ctx, button, card, changed) {
  const id = String(card.id).replace(/^[a-z]+:/, "");
  if (button === "create") {
    acceptForm(ctx, { id, title: card.title }, { done: () => void changed() });
  } else if (button === "review-pr") {
    if (await startReview(ctx, { id, key: card.key, title: card.title })) {
      await changed();
    }
  } else if (button === "dismiss-item") {
    const reason = await askReason(card.title);
    if (reason === null) return;
    const done = await ctx.run("inbox.dismiss", {
      id,
      ...(reason ? { reason } : {}),
    });
    if (done === undefined) return;
    await changed();
    showToast(`Dismissed: ${card.title}`, {
      action: {
        label: "Undo",
        run: async () => {
          await ctx.run("inbox.restore", { id });
          await changed();
        },
      },
    });
  } else if (button === "reminder-done") {
    if ((await ctx.run("reminder.done", { id })) !== undefined) await changed();
  } else if (button === "start") {
    if (await startJob(ctx, id, jobTypeOf(card))) await changed();
  } else if (button === "dismiss-job") {
    if (jobTypeOf(card) !== NO_CONFIRM_TYPE) {
      const sure = await confirmDialog(`Dismiss ${id}?`, "Dismiss");
      if (!sure) return;
    }
    const moved = await ctx.run(
      "job.move",
      { id, status: "done", outcome: "dismissed" },
      { thing: id },
    );
    if (moved === undefined) return;
    await changed();
    showToast(`Dismissed: ${card.title}`, {
      action: {
        label: "Undo",
        run: async () => {
          await ctx.run("job.move", { id, status: "todo" }, { thing: id });
          await changed();
        },
      },
    });
  }
}

/** Button texts and the labels read out for them. */
const TEXT = {
  create: "Create job",
  "review-pr": "Start review",
  "dismiss-item": "Dismiss",
  "reminder-done": "Done",
  "dismiss-job": "Dismiss",
  start: "Start work",
};

/**
 * The text of a button on a card.
 * @param {ReturnType<typeof triageButtons>[number]} button
 * @param {{ kind?: string }} card
 */
export const buttonText = (button, card) =>
  button === "start" ? startLabel(jobTypeOf(card)) : TEXT[button];

/**
 * The row of buttons under a tile; null when the card has none.
 * @param {ViewContext} ctx
 * @param {{ id: string, title: string, kind?: string, key?: string }} card
 * @param {{ id: string, row?: string }} column
 * @param {() => Promise<void> | void} changed
 * @returns {HTMLElement | null}
 */
export function triageRow(ctx, card, column, changed) {
  const buttons = triageButtons(card, column);
  if (buttons.length === 0) return null;
  return h(
    "div",
    { class: "px-tile-actions" },
    buttons.map((button) =>
      h(
        "button",
        {
          type: "button",
          class: `px-tile-action${button === "create" || button === "review-pr" || button === "start" ? " px-primary" : ""}`,
          "data-action": button,
          "data-px-write": "",
          "aria-label": `${buttonText(button, card)}: ${card.title}`,
          onclick: () => void runTriage(ctx, button, card, changed),
        },
        buttonText(button, card),
      ),
    ),
  );
}

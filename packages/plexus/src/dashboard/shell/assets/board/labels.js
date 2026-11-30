// The label editor (ux/board.md section 1.6): the project and the other
// labels as chips with ×, and an input with the board's labels as
// suggestions. Each change is one `job.setFields` with `expect_rev`; a
// second project replaces the first after a confirm.

import { ApiError } from "../api.js";
import { openDialog } from "../dialog.js";
import { h } from "../dom.js";
import { errorText } from "../errors.js";
import { showToast } from "../toasts.js";
import { boardLabels, labelChange, projectOf } from "./model.js";

const PROJECT = "project:";
let seq = 0;

/**
 * Asks a yes/no question; resolves true for the confirm button.
 * @param {string} title
 * @param {string} yes
 * @returns {Promise<boolean>}
 */
export function confirmDialog(title, yes) {
  return new Promise((resolve) => {
    let answer = false;
    const dialog = openDialog({
      title,
      className: "px-confirm",
      onClose: () => resolve(answer),
      content: [
        h(
          "div",
          { class: "px-actions" },
          h(
            "button",
            {
              type: "button",
              onclick: () => {
                answer = true;
                dialog.close();
              },
            },
            yes,
          ),
          h(
            "button",
            { type: "button", onclick: () => dialog.close() },
            "Cancel",
          ),
        ),
      ],
    });
  });
}

/**
 * The label editor for a job from `job.show`.
 * @param {{ id: string, labels: string[], rev: number }} job
 * @param {import("../views.js").ViewContext} ctx
 * @param {() => void} changed Called after a change is saved.
 */
export function labelEditor(job, ctx, changed) {
  const listId = `px-labels-${++seq}`;
  const list = h("datalist", { id: listId });
  const error = h("p", {
    class: "px-field-error",
    "data-label-error": "",
    "aria-live": "polite",
  });
  const input = /** @type {HTMLInputElement} */ (
    h("input", {
      type: "text",
      list: listId,
      "aria-label": "Add label",
      placeholder: "Add label",
      "data-px-write": "",
      onkeydown: (/** @type {KeyboardEvent} */ e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        void add(input.value);
      },
    })
  );
  ctx
    .board()
    .then((reply) =>
      list.replaceChildren(
        ...boardLabels(reply.result?.columns ?? []).map((l) =>
          h("option", { value: l }),
        ),
      ),
    )
    .catch(() => {});

  /** @param {Record<string, unknown>} change */
  async function save(change) {
    error.textContent = "";
    try {
      await ctx.api.write("job.setFields", {
        id: job.id,
        ...change,
        expect_rev: job.rev,
      });
    } catch (err) {
      if (
        err instanceof ApiError &&
        (err.code === "invalid" || err.code === "usage")
      ) {
        error.textContent = err.message;
      } else if (err instanceof ApiError && err.status !== 401) {
        showToast(
          errorText({ ...err, message: err.message }, { thing: job.id }),
          {
            error: true,
          },
        );
        changed();
      }
      return;
    }
    changed();
  }

  /** @param {string} value */
  async function add(value) {
    const change = labelChange(job.labels, value);
    if (!change) {
      input.value = "";
      return;
    }
    if (change.replaces !== null) {
      const to = change.add_labels[0].slice(PROJECT.length);
      const yes = await confirmDialog(
        `Move ${job.id} from project ${change.replaces} to project ${to}?`,
        "Move",
      );
      if (!yes) return;
    }
    /** @type {Record<string, string[]>} */
    const args = { add_labels: change.add_labels };
    if (change.remove_labels.length > 0) {
      args.remove_labels = change.remove_labels;
    }
    await save(args);
  }

  /** @param {string} label @param {string} text */
  const chip = (label, text) =>
    h(
      "span",
      { class: "px-chip" },
      text,
      h(
        "button",
        {
          type: "button",
          "aria-label": `Remove label ${label}`,
          "data-px-write": "",
          onclick: () => void save({ remove_labels: [label] }),
        },
        "×",
      ),
    );

  const project = projectOf(job.labels);
  const others = job.labels.filter((l) => !l.startsWith(PROJECT));
  return h(
    "div",
    { class: "px-labels" },
    h(
      "span",
      { class: "px-label-group" },
      "Project: ",
      project === null ? "none" : chip(`${PROJECT}${project}`, project),
    ),
    h(
      "span",
      { class: "px-label-group" },
      "Labels: ",
      others.map((l) => chip(l, l)),
      input,
      list,
    ),
    error,
  );
}

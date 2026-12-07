// The label editor (ux/board.md section 1.6): the project and the other
// labels as chips with ×, and an input with the board's labels as
// suggestions. Each change is one `job.setFields` with `expect_rev`; a
// second project replaces the first after a confirm.

import { ApiError } from "../api.js";
import { reportFields, saveFields } from "../conflict.js";
import { openDialog } from "../dialog.js";
import { h } from "../dom.js";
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

  /**
   * Saves a label change built for the job's labels; after a conflict the
   * job is reloaded and the change is built again for its current labels.
   * @param {(labels: string[]) => Record<string, unknown> | null} build
   */
  async function save(build) {
    error.textContent = "";
    const out = await saveFields({
      command: "job.setFields",
      job,
      build: (j) => {
        const change = build(j.labels ?? []);
        return change === null ? null : { id: job.id, ...change };
      },
      reload: async () =>
        (await ctx.api.read("job.show", { id: job.id })).result,
    });
    if (
      out.status === "failed" &&
      out.err instanceof ApiError &&
      (out.err.code === "invalid" || out.err.code === "usage")
    ) {
      error.textContent = out.err.message;
      return;
    }
    reportFields(out, job.id);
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
    await save((labels) => {
      const fresh = labelChange(labels, value);
      if (!fresh) return null;
      /** @type {Record<string, string[]>} */
      const args = { add_labels: fresh.add_labels };
      if (fresh.remove_labels.length > 0) {
        args.remove_labels = fresh.remove_labels;
      }
      return args;
    });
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
          onclick: () =>
            void save((labels) =>
              labels.includes(label) ? { remove_labels: [label] } : null,
            ),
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

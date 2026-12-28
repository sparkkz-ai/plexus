// The label editor (ux/board.md section 1.6): the job's project id, when it
// has one, and its labels as chips with ×, and an input with the board's
// labels as suggestions. Each change is one `job.setFields` with
// `expect_rev`.

import { ApiError } from "../api.js";
import { reportFields, saveFields } from "../conflict.js";
import { openDialog } from "../dialog.js";
import { h } from "../dom.js";
import { boardLabels, labelChange } from "./model.js";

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
 * @param {{ id: string, labels: string[], project?: string, rev: number | string }} job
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
      "data-px-draft": "",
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
    if (out.status !== "failed") input.value = "";
    changed();
  }

  /** @param {string} value */
  async function add(value) {
    const change = labelChange(job.labels, value);
    if (!change) {
      input.value = "";
      return;
    }
    await save((labels) => {
      const fresh = labelChange(labels, value);
      if (!fresh) return null;
      return { add_labels: fresh.add_labels };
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

  return h(
    "div",
    { class: "px-labels" },
    job.project
      ? h("span", { class: "px-label-group" }, `Project: ${job.project}`)
      : null,
    h(
      "span",
      { class: "px-label-group" },
      "Labels: ",
      job.labels.map((l) => chip(l, l)),
      input,
      list,
    ),
    error,
  );
}

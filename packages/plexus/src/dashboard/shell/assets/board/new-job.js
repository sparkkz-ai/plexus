// The New job form (ux/board.md section 1.7), opened by the + in the To do
// header. The id follows the title until the user edits it; Create calls
// `job.create` and opens the new card's popup.

import { ApiError } from "../api.js";
import { openDialog } from "../dialog.js";
import { h } from "../dom.js";
import { errorText } from "../errors.js";
import { showToast } from "../toasts.js";
import { inFlight } from "../write.js";
import { jobIdFromTitle } from "./model.js";

let seq = 0;

/**
 * A labelled field.
 * @param {string} label
 * @param {HTMLElement} control
 * @param {...HTMLElement} after
 */
function field(label, control, ...after) {
  const id = `px-new-job-${++seq}`;
  control.id = id;
  return h(
    "div",
    { class: "px-field" },
    h("label", { for: id }, label),
    control,
    ...after,
  );
}

/** @param {string} name */
const errorFor = (name) =>
  h("p", {
    class: "px-field-error",
    "data-field-error": name,
    "aria-live": "polite",
  });

/**
 * Opens the New job form.
 * @param {import("../views.js").ViewContext} ctx
 */
export function openNewJob(ctx) {
  let idEdited = false;
  /** @type {string[]} */
  const labels = [];

  const title = /** @type {HTMLInputElement} */ (
    h("input", {
      type: "text",
      required: true,
      maxlength: 200,
      oninput: () => {
        if (!idEdited) id.value = jobIdFromTitle(title.value);
      },
    })
  );
  const id = /** @type {HTMLInputElement} */ (
    h("input", {
      type: "text",
      required: true,
      maxlength: 64,
      oninput: () => {
        idEdited = true;
      },
    })
  );
  const type = /** @type {HTMLSelectElement} */ (
    h("select", {}, h("option", { value: "task" }, "task"))
  );
  const chips = h("span", { class: "px-chips" });
  const labelInput = /** @type {HTMLInputElement} */ (
    h("input", {
      type: "text",
      placeholder: "Add label",
      onkeydown: (/** @type {KeyboardEvent} */ e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        const label = labelInput.value.trim();
        if (label && !labels.includes(label)) labels.push(label);
        labelInput.value = "";
        drawChips();
      },
    })
  );
  const link = /** @type {HTMLInputElement} */ (
    h("input", { type: "url", placeholder: "https://…" })
  );
  const idError = errorFor("id");
  const formError = errorFor("form");

  function drawChips() {
    chips.replaceChildren(
      ...labels.map((l) =>
        h(
          "span",
          { class: "px-chip" },
          l,
          h(
            "button",
            {
              type: "button",
              "aria-label": `Remove label ${l}`,
              onclick: () => {
                labels.splice(labels.indexOf(l), 1);
                drawChips();
              },
            },
            "×",
          ),
        ),
      ),
    );
  }

  ctx.api
    .read("jobType.list")
    .then((reply) => {
      const names = (reply.result?.types ?? []).map(
        (/** @type {{ name: string }} */ t) => t.name,
      );
      if (names.length === 0) return;
      const was = type.value;
      type.replaceChildren(...names.map((n) => h("option", { value: n }, n)));
      type.value = names.includes(was) ? was : names[0];
    })
    .catch(() => {});

  const submit = inFlight(async () => {
    idError.textContent = "";
    formError.textContent = "";
    try {
      /** @type {Record<string, unknown>[]} */
      let refs = [];
      if (link.value.trim()) {
        const parsed = await ctx.api.read("ref.parse", {
          text: link.value.trim(),
        });
        const first = parsed.result?.refs?.[0];
        if (first) refs = [{ ...first, role: "primary" }];
      }
      await ctx.api.write("job.create", {
        id: id.value.trim(),
        title: title.value.trim(),
        type: type.value,
        labels: [...labels],
        refs,
        status: "todo",
      });
    } catch (err) {
      if (!(err instanceof ApiError) || err.status === 401) return;
      if (err.code === "conflict") idError.textContent = err.message;
      else if (err.code === "invalid" || err.code === "usage") {
        formError.textContent = err.message;
      } else {
        showToast(errorText({ ...err, message: err.message }), { error: true });
      }
      return;
    }
    const created = id.value.trim();
    dialog.close();
    location.hash = `#/card/job:${created}`;
  });

  const form = h(
    "form",
    {
      class: "px-new-job-form",
      onsubmit: (/** @type {Event} */ e) => {
        e.preventDefault();
        void submit();
      },
    },
    field("Title", title),
    field("Id", id, idError),
    field("Type", type),
    field("Labels", labelInput, chips),
    field("Link", link),
    formError,
    h(
      "div",
      { class: "px-actions" },
      h("button", { type: "button", onclick: () => dialog.close() }, "Cancel"),
      h(
        "button",
        { type: "submit", class: "px-primary", "data-px-write": "" },
        "Create",
      ),
    ),
  );
  const dialog = openDialog({ title: "New job", content: [form] });
  title.focus();
  return dialog;
}

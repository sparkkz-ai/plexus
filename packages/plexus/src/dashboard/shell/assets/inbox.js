// What the user can do with an inbox item, from the board or its popup
// (`#/card/inbox:<ulid>`): Create job, Link to job, Dismiss, Ask orchestrator
// and Bring back; and the form that makes a job of an item.

import { ApiError } from "./api.js";
import { startReview } from "./board/start.js";
import { openDialog } from "./dialog.js";
import { h } from "./dom.js";
import { showToast } from "./toasts.js";

/**
 * @typedef {import("./views.js").ViewContext} ViewContext
 *
 * @typedef {object} InboxItem
 * @property {string} id
 * @property {string} source
 * @property {string} title
 * @property {string | null} url
 * @property {string | null} summary
 * @property {string | null} [body]
 * @property {"new" | "accepted" | "dismissed"} status
 * @property {string | null} job
 * @property {{ system: string, kind: string, id: string }[]} refs
 * @property {string} received
 * @property {string} updated
 * @property {{ at: string, text: string }[]} events
 */

/** Statuses of the jobs the Link to job picker offers. */
const OPEN_STATUSES = ["todo", "active", "waiting", "parked"];

/** A job id from a title (ux/board.md section 1.7). @param {string} title */
function slug(title) {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
}

/**
 * The Accept form (inbox-outbox.md section 1.3): a New job form prefilled
 * from the item, and `labels` and `type` when a board drop opened it.
 * @param {ViewContext} ctx
 * @param {{ id: string, title: string }} item
 * @param {{ labels?: string[], type?: string, done: (result: any) => void }} options
 *   `done` gets the `inbox.accept` result.
 */
export function acceptForm(ctx, item, options) {
  let edited = false;
  const title = h("input", { type: "text", value: item.title });
  const id = h("input", { type: "text", value: slug(item.title) });
  const type = /** @type {HTMLSelectElement} */ (
    h(
      "select",
      {},
      h("option", { value: options.type ?? "task" }, options.type ?? "task"),
    )
  );
  // The job types the server knows, core and custom, once they arrive.
  ctx.api
    .read("jobType.list")
    .then((r) => {
      const keep = type.value;
      const names = new Set([
        keep,
        ...r.result.types.map((/** @type {any} */ t) => t.name),
      ]);
      type.replaceChildren(
        ...[...names].map((name) =>
          h("option", { value: name, selected: name === keep }, name),
        ),
      );
    })
    .catch(() => {});
  const labels = h("input", {
    type: "text",
    placeholder: "a, b",
    value: (options.labels ?? []).join(", "),
  });
  const problem = h("p", { class: "px-form-error", role: "alert" });
  const field = (
    /** @type {string} */ label,
    /** @type {HTMLElement} */ input,
  ) => h("label", { class: "px-field" }, h("span", {}, label), input);
  const value = (/** @type {HTMLElement} */ el) =>
    /** @type {HTMLInputElement} */ (el).value.trim();
  title.addEventListener("input", () => {
    if (!edited)
      /** @type {HTMLInputElement} */ (id).value = slug(value(title));
  });
  id.addEventListener("input", () => {
    edited = true;
  });
  const create = h(
    "button",
    {
      type: "button",
      class: "px-primary",
      "data-px-write": "",
      onclick: async () => {
        create.toggleAttribute("disabled", true);
        try {
          const reply = await ctx.api.write("inbox.accept", {
            id: item.id,
            create: {
              id: value(id),
              title: value(title),
              type: value(type) || "task",
              labels: value(labels)
                .split(",")
                .map((l) => l.trim())
                .filter(Boolean),
            },
          });
          dialog.close();
          options.done(reply.result);
        } catch (err) {
          problem.textContent =
            err instanceof ApiError ? err.message : String(err);
          create.toggleAttribute("disabled", false);
        }
      },
    },
    "Create",
  );
  const dialog = openDialog({
    title: "Create job",
    content: [
      field("Title", title),
      field("Id", id),
      field("Type", type),
      field("Labels", labels),
      problem,
      h(
        "div",
        { class: "px-actions" },
        h(
          "button",
          { type: "button", onclick: () => dialog.close() },
          "Cancel",
        ),
        create,
      ),
    ],
  });
}

/**
 * The actions on an item.
 * @param {ViewContext} ctx
 * @param {() => void} changed Called after a change, to load again.
 */
export function itemActions(ctx, changed) {
  return {
    /** @param {InboxItem} item */
    async dismiss(item) {
      const done = await ctx.run("inbox.dismiss", { id: item.id });
      if (done === undefined) return;
      changed();
      showToast(`Dismissed: ${item.title}`, {
        action: {
          label: "Undo",
          run: async () => {
            await ctx.run("inbox.restore", { id: item.id });
            changed();
          },
        },
      });
    },
    /** @param {InboxItem} item */
    async restore(item) {
      if ((await ctx.run("inbox.restore", { id: item.id })) !== undefined) {
        changed();
      }
    },
    /** Start review: a review job from a GitHub PR item, and the request to start it. @param {InboxItem} item */
    async startReview(item) {
      if (await startReview(ctx, item)) changed();
    },
    /** Create job…: a New job form prefilled from the item. @param {InboxItem} item */
    accept(item) {
      acceptForm(ctx, item, { done: changed });
    },
    /** Link to job…: a searchable picker over open jobs. @param {InboxItem} item */
    linkToJob(item) {
      /** @type {{ id: string, title: string }[]} */
      let jobs = [];
      let busy = false;
      const list = h(
        "div",
        { class: "px-picker" },
        h("p", { class: "px-muted" }, "Loading"),
      );
      const search = h("input", {
        type: "search",
        "aria-label": "Search jobs",
        placeholder: "Search jobs",
        oninput: () => draw(),
      });
      function draw() {
        const needle = /** @type {HTMLInputElement} */ (search).value
          .trim()
          .toLowerCase();
        const shown = jobs.filter(
          (j) =>
            !needle ||
            j.id.toLowerCase().includes(needle) ||
            j.title.toLowerCase().includes(needle),
        );
        list.replaceChildren(
          ...(shown.length
            ? shown.map((j) =>
                h(
                  "button",
                  {
                    type: "button",
                    class: "px-picker-job",
                    "data-px-write": "",
                    onclick: async () => {
                      if (busy) return;
                      busy = true;
                      const done = await ctx.run("inbox.accept", {
                        id: item.id,
                        job: j.id,
                      });
                      busy = false;
                      if (done === undefined) return;
                      dialog.close();
                      changed();
                    },
                  },
                  `${j.title} (${j.id})`,
                ),
              )
            : [h("p", { class: "px-muted" }, "No open jobs match.")]),
        );
      }
      const dialog = openDialog({
        title: "Link to job",
        content: [search, list],
      });
      void ctx
        .run("job.list", { status: OPEN_STATUSES, limit: 500 }, { read: true })
        .then((result) => {
          jobs = result?.items ?? [];
          draw();
        });
    },
    /** Ask orchestrator…: a request to the orchestrator. @param {InboxItem} item */
    ask(item) {
      const body = h("textarea", { rows: "5", "aria-label": "Message" });
      const send = h(
        "button",
        {
          type: "button",
          "data-px-write": "",
          onclick: async () => {
            const text = /** @type {HTMLTextAreaElement} */ (body).value.trim();
            if (!text) return;
            const done = await ctx.run("mail.send", {
              to: "role:orchestrator",
              kind: "request",
              subject: `inbox:${item.id}`,
              body: text,
            });
            if (done !== undefined) dialog.close();
          },
        },
        "Send",
      );
      const dialog = openDialog({
        title: "Ask the orchestrator",
        content: [
          body,
          h(
            "div",
            { class: "px-dialog-actions" },
            h(
              "button",
              { type: "button", onclick: () => dialog.close() },
              "Cancel",
            ),
            send,
          ),
        ],
      });
    },
  };
}

// The inbox (ux/inbox-outbox.md section 1): the list at `#/inbox` with its
// New, Accepted and Dismissed tabs, and the item detail opened as a card
// (`#/card/inbox:<ulid>`) with Create job, Link to job, Dismiss, Ask
// orchestrator and Restore.

import { ApiError } from "./api.js";
import { isPullRequest, startReview } from "./board/start.js";
import { linkNode } from "./card/links.js";
import { openDialog } from "./dialog.js";
import { h } from "./dom.js";
import { tabBar } from "./tabs.js";
import { clockText, timeText } from "./time.js";
import { showToast } from "./toasts.js";

/**
 * @typedef {import("./views.js").View} View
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
 *
 * @typedef {{ id: string, last_run: string | null }} Schedule
 */

/** Statuses of the jobs the Link to job picker offers. */
const OPEN_STATUSES = ["todo", "active", "waiting", "parked"];

/**
 * Newest `updated` first.
 * @template {{ updated: string }} T
 * @param {T[]} items
 */
export function sortInbox(items) {
  return [...items].sort(
    (a, b) => Date.parse(b.updated) - Date.parse(a.updated),
  );
}

/**
 * The page's text filter over the loaded items.
 * @template {Pick<InboxItem, "title" | "source" | "refs" | "job">} T
 * @param {T[]} items
 * @param {string} text
 */
export function filterInbox(items, text) {
  const needle = text.trim().toLowerCase();
  if (!needle) return items;
  return items.filter((i) =>
    [i.title, i.source, i.refs[0]?.id, i.job]
      .filter(Boolean)
      .some((v) => String(v).toLowerCase().includes(needle)),
  );
}

/**
 * `received`, or "updated …" when the item changed later.
 * @param {Pick<InboxItem, "received" | "updated">} item
 * @param {Date} [now]
 */
export function ageText(item, now = new Date()) {
  return Date.parse(item.updated) > Date.parse(item.received)
    ? `updated ${timeText(item.updated, now)}`
    : timeText(item.received, now);
}

/**
 * The most recent `last_run` of a `poll:` or `source:` schedule.
 * @param {Schedule[]} schedules
 * @returns {string | null}
 */
export function lastPoll(schedules) {
  let best = null;
  for (const s of schedules) {
    if (!/^(poll|source):/.test(s.id) || !s.last_run) continue;
    if (!best || Date.parse(s.last_run) > Date.parse(best)) best = s.last_run;
  }
  return best;
}

/**
 * The empty New tab's text.
 * @param {Schedule[]} schedules
 * @param {Date} [now]
 */
export function emptyNewText(schedules, now = new Date()) {
  const last = lastPoll(schedules);
  return last
    ? `Nothing new. Polls last ran ${timeText(last, now)}.`
    : "Nothing new.";
}

/** A job id from a title (ux/board.md section 1.7). @param {string} title */
function slug(title) {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
}

/** @param {string} url */
const safeUrl = (url) => (/^https?:\/\//i.test(url) ? url : null);

/** @param {string} iso @param {string} text */
const timeEl = (iso, text) => h("time", { datetime: iso, title: iso }, text);

/** The first ref, its id linked to the item's url. @param {InboxItem} item */
function refEl(item) {
  const ref = item.refs[0];
  if (!ref) return null;
  const href = item.url ? safeUrl(item.url) : null;
  return href
    ? h(
        "a",
        { href, target: "_blank", rel: "noopener noreferrer", class: "px-ref" },
        `${ref.id} ↗`,
      )
    : h("span", { class: "px-ref" }, ref.id);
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
 * The item actions shared by the list and the detail.
 * @param {ViewContext} ctx
 * @param {() => void} changed Called after a change, to load again.
 */
function itemActions(ctx, changed) {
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

/**
 * @param {string} label
 * @param {() => void} onclick
 * @param {Record<string, string>} [extra] More attributes, such as `title`.
 */
const writeButton = (label, onclick, extra = {}) =>
  h(
    "button",
    { type: "button", "data-px-write": "", onclick, ...extra },
    label,
  );

/** @type {View} */
export const inboxView = {
  title: "Inbox",
  mount(el, _route, ctx) {
    /** @type {"new" | "accepted" | "dismissed"} */
    let status = "new";
    /** @type {InboxItem[]} */
    let items = [];
    /** @type {Schedule[]} */
    let schedules = [];
    const rows = h("div", { class: "px-rows" });
    const body = h("div");
    const actions = itemActions(ctx, () => void screen.refetch());
    const tabs = tabBar(
      [
        ["new", "New"],
        ["accepted", "Accepted"],
        ["dismissed", "Dismissed"],
      ],
      (key) => {
        status = /** @type {typeof status} */ (key);
        void screen.refetch(true);
      },
    );
    const filter = h("input", {
      type: "search",
      placeholder: "Filter",
      "aria-label": "Filter",
      "data-px-filter": "",
      oninput: () => draw(),
    });
    el.append(
      h(
        "section",
        { class: "px-list", "aria-label": "Inbox" },
        h(
          "div",
          { class: "px-list-head" },
          h("h1", {}, "Inbox"),
          tabs.el,
          filter,
        ),
        body,
      ),
    );

    /** @param {InboxItem} item */
    function row(item) {
      const now = new Date();
      return h(
        "div",
        { class: "px-row", "data-inbox-row": item.id },
        h(
          "div",
          { class: "px-row-line" },
          h("span", { class: "px-source" }, item.source),
          h(
            "a",
            { href: `#/card/inbox:${item.id}`, class: "px-row-title" },
            item.title,
          ),
          refEl(item),
          timeEl(
            Date.parse(item.updated) > Date.parse(item.received)
              ? item.updated
              : item.received,
            ageText(item, now),
          ),
        ),
        h(
          "div",
          { class: "px-row-line px-muted" },
          item.events.length > 0 &&
            h(
              "span",
              {},
              `${item.events.length} ${item.events.length === 1 ? "event" : "events"}`,
            ),
          item.job &&
            h(
              "span",
              {},
              "→ linked to job ",
              h("a", { href: `#/card/job:${item.job}` }, item.job),
            ),
          h(
            "span",
            { class: "px-row-actions" },
            item.status === "new" && [
              writeButton("Create job…", () => actions.accept(item)),
              writeButton("Dismiss", () => void actions.dismiss(item)),
              h(
                "a",
                {
                  href: `#/card/inbox:${item.id}`,
                  "aria-label": "Details",
                },
                "⋯",
              ),
            ],
            item.status === "dismissed" &&
              writeButton("Restore", () => void actions.restore(item)),
          ),
        ),
      );
    }

    function draw() {
      const shown = filterInbox(
        items,
        /** @type {HTMLInputElement} */ (filter).value,
      );
      if (items.length === 0) {
        const text =
          status === "new"
            ? emptyNewText(schedules)
            : status === "accepted"
              ? "No accepted items."
              : "No dismissed items.";
        rows.replaceChildren(h("p", { class: "px-empty" }, text));
      } else if (shown.length === 0) {
        rows.replaceChildren(
          h("p", { class: "px-empty" }, "Nothing matches the filter."),
        );
      } else {
        rows.replaceChildren(...shown.map(row));
      }
    }

    const screen = ctx.screen({
      container: body,
      load: async () => {
        const reply = await ctx.api.read("inbox.list", {
          status: [status],
          limit: 500,
        });
        if (status === "new" && reply.result.items.length === 0) {
          schedules = await ctx.api
            .read("schedule.list")
            .then((r) => r.result.schedules)
            .catch(() => []);
        }
        return reply;
      },
      render(result) {
        items = sortInbox(/** @type {InboxItem[]} */ (result.items));
        if (status === "new") tabs.count("new", items.length);
        draw();
        return [rows];
      },
    });
    void screen.refetch();
    return {
      refetch: () => void screen.refetch(),
      events(events) {
        if (events.some((e) => e.type.startsWith("inbox.")))
          void screen.refetch();
      },
    };
  },
};

/** @type {View} */
export const inboxDetailView = {
  title: "Inbox item",
  overlay: true,
  mount(el, route, ctx) {
    const id = route.param.slice("inbox:".length);
    const heading = h("h2", { id: "px-popup-title" }, route.param);
    const body = h("div");
    el.append(heading, body);
    const actions = itemActions(ctx, () => void screen.refetch());
    const screen = ctx.screen({
      container: body,
      load: () => ctx.api.read("inbox.show", { id }),
      render(/** @type {InboxItem} */ item) {
        const href = safeUrl(item.url);
        heading.replaceChildren(href ? linkNode(item.title, href) : item.title);
        const boxTitle = `px-external-${item.id}`;
        return [
          h(
            "p",
            { class: "px-muted px-item-meta" },
            item.source,
            " · ",
            refEl(item),
            " · ",
            item.status,
            " · ",
            timeEl(item.received, timeText(item.received)),
          ),
          h(
            "div",
            { class: "px-row-actions" },
            item.status === "new" && [
              isPullRequest(item) &&
                writeButton(
                  "Start review",
                  () => void actions.startReview(item),
                  { class: "px-primary" },
                ),
              writeButton("Create job…", () => actions.accept(item), {
                ...(isPullRequest(item) ? {} : { class: "px-primary" }),
                title: "Make a new job from this item",
              }),
              writeButton("Link to job…", () => actions.linkToJob(item), {
                title: "Add this item to an existing job",
              }),
              writeButton("Dismiss", () => void actions.dismiss(item)),
              writeButton("Ask orchestrator…", () => actions.ask(item)),
            ],
            item.status === "dismissed" &&
              writeButton("Restore", () => void actions.restore(item)),
            item.status === "accepted" &&
              item.job &&
              h("a", { href: `#/card/job:${item.job}` }, "Open job"),
          ),
          item.status === "new" &&
            h(
              "p",
              { class: "px-muted px-helper", "data-testid": "inbox-help" },
              "Create job… makes a new job from this item. Link to job… adds it to an existing job.",
            ),
          h(
            "section",
            {
              class: "px-external",
              "data-testid": "external",
              "aria-labelledby": boxTitle,
            },
            h("h3", { id: boxTitle }, `External content from ${item.source}`),
            item.summary && h("p", {}, item.summary),
            item.body && h("div", { class: "px-external-body" }, item.body),
          ),
          item.events.length > 0 &&
            h(
              "section",
              { "aria-label": "Events" },
              h("h3", {}, "Events"),
              h(
                "ul",
                { class: "px-events" },
                item.events.map((e) =>
                  h("li", {}, timeEl(e.at, clockText(e.at)), " ", e.text),
                ),
              ),
            ),
        ].filter((n) => n instanceof Node);
      },
      failed: (err) =>
        err.code === "not_found"
          ? [
              h("p", {}, "Not found"),
              h("a", { href: "#/board" }, "Back to the Board"),
            ]
          : null,
    });
    void screen.refetch();
    return {
      refetch: () => void screen.refetch(),
      events(events) {
        if (events.some((e) => e.type.startsWith("inbox.")))
          void screen.refetch();
      },
    };
  },
};

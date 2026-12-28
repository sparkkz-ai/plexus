// The job card popup (ux/board.md section 3.2): header with the status
// select and the label editor, the action row, attention and pending rows,
// the job's sections with in-place edits, Links, Outbox, Runs, Notes,
// Sessions and Reminders. Files open through `file.open` (`files.js`).

import { ApiError } from "../api.js";
import { askWaiting } from "../board/ask.js";
import { openLabel, openSession, readHost } from "../board/focus.js";
import { labelEditor } from "../board/labels.js";
import { showMenu } from "../board/menu.js";
import { openStartRun } from "../board/start-run.js";
import { buttonText, jobButtons, runTriage } from "../board/triage.js";
import { renderMarkdown } from "../chat/markdown.js";
import { reportFields, saveEdit, saveFields } from "../conflict.js";
import { actionButtons, cardModel } from "../contributions.js";
import { h, shortId } from "../dom.js";
import { errorText } from "../errors.js";
import { icon } from "../icons.js";
import { modeParts, runModes } from "../run-mode.js";
import { clockText, timeText } from "../time.js";
import { showToast } from "../toasts.js";
import { conversation } from "./conversation.js";
import { fileLink, ZONE_HELP } from "./files.js";
import { rememberUrls } from "./links.js";
import {
  filesInOrder,
  glanceLines,
  latestReportPath,
  limited,
  partKey,
  partOpen,
  partOrder,
  popupSections,
  projectSections,
  relatedFiles,
  runFiles,
  summaryRest,
  viewUrl,
  wholeSeconds,
} from "./model.js";
import { refPill } from "./refs.js";
import { callRenderer, onRenderers, rendererFor } from "./renderers.js";

/** A job's Markdown: hard-wrapped lines join into one paragraph. @param {string} text */
const markdown = (text) => renderMarkdown(text, { softBreaks: true });

/**
 * Where a job can go from its popup: at work, then finished or set aside as
 * on the bar under the board.
 * @type {{ label: string, places: { icon: keyof typeof import("../icons.js").PATHS, label: string, status: string, outcome?: string }[] }[]}
 */
const MOVES = [
  {
    label: "Status",
    places: [
      { icon: "todo", label: "To do", status: "todo" },
      { icon: "active", label: "Active", status: "active" },
      { icon: "waiting", label: "Waiting", status: "waiting" },
    ],
  },
  {
    label: "Finish or park",
    places: [
      {
        icon: "complete",
        label: "Completed",
        status: "done",
        outcome: "completed",
      },
      {
        icon: "cancel",
        label: "Cancelled",
        status: "done",
        outcome: "cancelled",
      },
      {
        icon: "dismiss",
        label: "Dismissed",
        status: "done",
        outcome: "dismissed",
      },
      { icon: "park", label: "Parked", status: "parked" },
    ],
  },
];
// Drafts are not listed: the server discards one nobody submitted.
const OPEN_ACTIONS = ["submitted", "sending", "failed"];
/**
 * @typedef {import("../views.js").ViewContext} ViewContext
 * @typedef {import("../views.js").Mounted} Mounted
 */

/** The parts the user opened or closed: part name to open. */
const PARTS_KEY = "px.card.parts";
/** The popup's width in pixels, and whether it fills the window. */
const WIDTH_KEY = "px.card.width";
const MIN_WIDTH = 480;
const WIDTH_STEP = 40;
/** Rows a long list shows before "Show all". */
const FILES_SHOWN = 8;
const RUNS_SHOWN = 5;
const NOTES_SHOWN = 8;

/**
 * An object kept in `localStorage`, or `{}`; the page works without it.
 * @param {string} key
 * @returns {Record<string, any>}
 */
function stored(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value;
    }
  } catch {
    // The page works without localStorage.
  }
  return {};
}

/** @param {string} key @param {Record<string, any>} value */
function store(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // The page works without localStorage.
  }
}

let partSeq = 0;

/**
 * Shows or hides a part's body.
 * @param {Element} section
 * @param {boolean} open
 */
function setOpen(section, open) {
  section.toggleAttribute("data-open", open);
  section
    .querySelector(".px-part-toggle")
    ?.setAttribute("aria-expanded", String(open));
  const body = section.querySelector(":scope > .px-part-body");
  if (body instanceof HTMLElement) body.hidden = !open;
}

/**
 * The popup's width (section 3.2): a handle on its right edge drags the
 * width, and Full screen fills the window. Both are kept in `px.card.width`.
 * @param {HTMLElement} el The popup's body, inside the popup frame.
 */
function widthControl(el) {
  const dialog = el.closest(".px-popup");
  if (!(dialog instanceof HTMLElement)) return;
  dialog.setAttribute("data-card-popup", "");
  const apply = () => {
    const { width, full } = stored(WIDTH_KEY);
    dialog.toggleAttribute("data-full", full === true);
    if (typeof width === "number" && width >= MIN_WIDTH) {
      dialog.style.setProperty("--px-card-width", `${Math.round(width)}px`);
    } else {
      dialog.style.removeProperty("--px-card-width");
    }
    const on = full === true;
    full_.setAttribute("aria-pressed", String(on));
    full_.setAttribute("aria-label", on ? "Exit full screen" : "Full screen");
    full_.title = on ? "Exit full screen" : "Full screen";
    full_.replaceChildren(icon(on ? "shrink" : "full", 20));
    handle.hidden = on;
    handle.setAttribute("aria-valuenow", String(Math.round(current())));
  };
  const current = () => dialog.getBoundingClientRect().width;
  /** @param {number} width */
  const setWidth = (width) => {
    const max = document.documentElement.clientWidth;
    store(WIDTH_KEY, {
      ...stored(WIDTH_KEY),
      width: Math.max(MIN_WIDTH, Math.min(max, width)),
    });
    apply();
  };
  const full_ = h("button", {
    type: "button",
    class: "px-popup-full px-icon-button",
    "data-testid": "popup-full",
    onclick: () => {
      store(WIDTH_KEY, {
        ...stored(WIDTH_KEY),
        full: stored(WIDTH_KEY).full !== true,
      });
      apply();
    },
  });
  const handle = h("div", {
    class: "px-popup-handle",
    role: "separator",
    tabindex: "0",
    "aria-orientation": "vertical",
    "aria-label": "Popup width",
    "aria-valuemin": String(MIN_WIDTH),
    title: "Drag to change the width",
    "data-testid": "popup-width",
    onkeydown: (/** @type {KeyboardEvent} */ e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      setWidth(current() + (e.key === "ArrowRight" ? 2 : -2) * WIDTH_STEP);
    },
    onpointerdown: (/** @type {PointerEvent} */ e) => {
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      const centre = document.documentElement.clientWidth / 2;
      /** @param {PointerEvent} m */
      const move = (m) => {
        // The popup stays centred, so each side moves by the same amount.
        dialog.style.setProperty(
          "--px-card-width",
          `${Math.max(MIN_WIDTH, Math.round(2 * Math.abs(m.clientX - centre)))}px`,
        );
      };
      const up = () => {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        handle.removeEventListener("pointercancel", up);
        setWidth(current());
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
      handle.addEventListener("pointercancel", up);
    },
  });
  dialog.append(full_, handle);
  apply();
}

/** @param {unknown} err */
function report(err) {
  if (!(err instanceof ApiError) || err.status === 401) return;
  showToast(errorText({ ...err, message: err.message }), { error: true });
}

/**
 * A read that resolves with `fallback` on failure.
 * @template T
 * @param {Promise<{ result: any }>} p
 * @param {(result: any) => T} pick
 * @param {T} fallback
 * @returns {Promise<T>}
 */
const soft = (p, pick, fallback) =>
  p.then((r) => pick(r.result)).catch(() => fallback);

/**
 * Mounts the popup of job `slug` into `el`.
 * @param {HTMLElement} el
 * @param {string} slug
 * @param {ViewContext} ctx
 * @param {(error: ApiError) => (Node | string)[] | null} failed
 * @returns {Mounted}
 */
export function jobPopup(el, slug, ctx, failed) {
  const about = h("div", { class: "px-card-about" });
  const title = h("h2", { id: "px-popup-title" }, `job:${slug}`);
  const body = h("div", { class: "px-card" });
  el.append(about, title, body);
  const talk = conversation(ctx, slug);
  const frame = el.closest(".px-popup");
  // Under the scrolling part, so it is always in view.
  (frame ?? el).append(talk.el);
  frame?.addEventListener("click", (e) => {
    // A menu item or a redrawn button is gone from the page by now.
    const at = /** @type {Node} */ (e.target);
    if (at.isConnected && !talk.el.contains(at)) talk.collapse();
  });
  /** Whether an edit is open or a label is half typed: no redraw then. */
  const editing = () =>
    body.querySelector("[data-px-edit]") !== null || typed();
  /** Whether closing the popup would lose typed text. */
  const typed = () =>
    [...body.querySelectorAll("[data-px-edit], [data-px-draft]")].some((el) => {
      const field = /** @type {HTMLInputElement | HTMLTextAreaElement} */ (el);
      return field.value !== field.defaultValue;
    });
  const unsaved = () => typed() || talk.unsaved();
  /** @type {string[]} */
  let knownTypes = [];
  let host = { name: "the agent host", focus: "none" };
  /** A project's popup refreshes its tracker items once, when it opens. */
  let openRefresh = false;
  let refreshing = false;
  /** Parts opened by an edit in this popup; not remembered. */
  const opened = new Set();
  /** Lists the user asked to show in full. */
  const showAll = new Set();
  /** The job's type, for its part layout (`TYPE_PARTS`). */
  let jobType = "";
  widthControl(el);

  /**
   * A titled part of the popup that collapses (section 3.2): its name is
   * the toggle; the user's choice is kept per part name in `px.card.parts`.
   * @param {string} name
   * @param {(Node | string | null)[]} body
   * @param {(Node | null)[]} [tools] Buttons in the part's header.
   * @param {string | number | null} [count] Shown after the name.
   */
  function part(name, body, tools = [], count = null) {
    const id = `px-part-${++partSeq}`;
    const open = opened.has(name) || partOpen(name, stored(PARTS_KEY), jobType);
    const content = h(
      "div",
      { class: "px-part-body", id, hidden: !open },
      ...body,
    );
    const toggle = h(
      "button",
      {
        type: "button",
        class: "px-part-toggle",
        "aria-expanded": String(open),
        "aria-controls": id,
        onclick: () => {
          const now = toggle.getAttribute("aria-expanded") !== "true";
          setOpen(section, now);
          opened.delete(name);
          store(PARTS_KEY, {
            ...stored(PARTS_KEY),
            [partKey(name, jobType)]: now,
          });
        },
      },
      h("span", { class: "px-part-mark", "aria-hidden": "true" }),
      name,
      count === null || count === ""
        ? null
        : [" ", h("span", { class: "px-part-count" }, String(count))],
    );
    const section = h(
      "section",
      { class: "px-card-part", "data-section": name, "data-open": open },
      h("header", {}, h("h3", {}, toggle), ...tools),
      content,
    );
    return section;
  }

  /**
   * Opens a part for an edit in it, without remembering the choice.
   * @param {Element} node A node inside the part.
   */
  function expand(node) {
    const section = node.closest(".px-card-part");
    if (!section) return;
    opened.add(String(section.getAttribute("data-section")));
    setOpen(section, true);
  }

  /**
   * A "Show all (n)" button that draws the rest of a list in place.
   * @param {string} key
   * @param {number} total
   * @param {() => void} showRest
   */
  function moreButton(key, total, showRest) {
    const button = h(
      "button",
      {
        type: "button",
        class: "px-more",
        onclick: () => {
          showAll.add(key);
          showRest();
          button.remove();
        },
      },
      `Show all (${total})`,
    );
    return button;
  }

  async function load() {
    const reply = await ctx.api.read("job.show", { id: slug });
    const job = reply.result;
    if (job.type === "project" && !openRefresh) {
      openRefresh = true;
      refreshing = true;
      // Section 3.2.3: the server refresh only; the orchestrator is not asked.
      void ctx
        .run("project.refresh", { job: slug, ask: false }, { thing: slug })
        .then(() => {
          refreshing = false;
          refetch();
        });
    }
    const [refs, outbox, reminders, types, live] = await Promise.all([
      job.refs.length > 0
        ? soft(
            ctx.api.read("ref.get", { refs: job.refs }),
            (r) => r.items ?? [],
            [],
          )
        : [],
      soft(
        ctx.api.read("outbox.list", { job: slug, state: OPEN_ACTIONS }),
        (r) => r.items ?? [],
        [],
      ),
      soft(
        ctx.api.read("reminder.list", { job: slug }),
        (r) => r.items ?? [],
        [],
      ),
      soft(
        ctx.api.read("jobType.list"),
        (r) => (r.types ?? []).map((/** @type {any} */ t) => t.name),
        [],
      ),
      readHost(ctx.api),
    ]);
    knownTypes = types;
    host = live;
    return { ...reply, result: { job, refs, outbox, reminders } };
  }

  const refetch = () => void screen.refetch();

  /**
   * Moves the job; waiting asks first.
   * @param {any} job
   * @param {{ status: string, outcome?: string }} to
   */
  async function move(job, { status, outcome }) {
    /** @type {Record<string, unknown>} */
    const args = { id: job.id, status, ...(outcome ? { outcome } : {}) };
    if (status === "waiting") {
      const on = await askWaiting();
      if (on === null) return;
      args.waiting_on = on;
    }
    await ctx.run("job.move", args, { thing: `Job ${job.id}` });
    refetch();
  }

  /**
   * The job's type as a select of the known types (`job.setFields type`);
   * plain text when the list is not known.
   * @param {any} job
   */
  function typeSelect(job) {
    if (knownTypes.length === 0) return String(job.type);
    const names = knownTypes.includes(job.type)
      ? knownTypes
      : [job.type, ...knownTypes];
    const select = /** @type {HTMLSelectElement} */ (
      h(
        "select",
        {
          class: "px-type-select",
          "aria-label": "Type",
          "data-px-write": "",
          onchange: async () => {
            const type = select.value;
            if (type === job.type) return;
            const out = await saveFields({
              command: "job.setFields",
              job,
              build: (j) => (j.type === type ? null : { id: job.id, type }),
              reload: async () =>
                (await ctx.api.read("job.show", { id: job.id })).result,
            });
            const done = reportFields(out, `Job ${job.id}`);
            if (done === undefined) select.value = job.type;
            refetch();
          },
        },
        names.map((n) => h("option", { value: n }, n)),
      )
    );
    select.value = job.type;
    return select;
  }

  /** @param {any} job */
  function header(job) {
    const here = (/** @type {{ status: string, outcome?: string }} */ to) =>
      to.status === job.status && (!to.outcome || to.outcome === job.outcome);
    return h(
      "div",
      { class: "px-card-head" },
      h(
        "div",
        { class: "px-moves" },
        MOVES.map((group) =>
          h(
            "div",
            {
              class: "px-move-group",
              role: "group",
              "aria-label": group.label,
            },
            group.places.map((to) =>
              h(
                "button",
                {
                  type: "button",
                  class: "px-move",
                  "data-status": to.outcome ?? to.status,
                  "aria-pressed": String(here(to)),
                  "data-px-write": "",
                  onclick: () => {
                    if (!here(to)) void move(job, to);
                  },
                },
                icon(to.icon, 18),
                to.label,
              ),
            ),
          ),
        ),
      ),
      h(
        "div",
        { class: "px-card-meta" },
        typeSelect(job),
        labelEditor(job, ctx, refetch),
      ),
    );
  }

  /**
   * The at-a-glance part (section 3.2): the Card line with its Edit, the
   * Summary's Status and Next lines, and what a waiting job waits on.
   * Not collapsible.
   * @param {any} job
   */
  function glance(job) {
    const lines = glanceLines(job);
    const card = popupSections(job).find((s) => s.name === "Card");
    /** @param {string} name @param {string} text */
    const line = (name, text) =>
      h(
        "p",
        { class: "px-glance-line", "data-glance": name },
        h("b", {}, `${name}: `),
        text,
      );
    const rows = [
      card ? section(job, card, true) : null,
      lines.status ? line("Status", lines.status) : null,
      lines.next ? line("Next", lines.next) : null,
      job.waiting_on ? line("Waiting on", String(job.waiting_on)) : null,
    ].filter((x) => x !== null);
    if (rows.length === 0) return null;
    return h(
      "div",
      { class: "px-card-glance", "data-testid": "popup-glance" },
      ...rows,
    );
  }

  /**
   * Opens the job's newest review report in a browser tab; plain text while
   * there is none.
   * @param {any} job
   */
  function reviewPill(job) {
    const report = latestReportPath(job);
    const url = report && viewUrl(report);
    return url
      ? h(
          "a",
          {
            class: "px-pill-link",
            href: url,
            target: "_blank",
            rel: "noopener noreferrer",
            title: "Open the review report in a new tab",
          },
          icon("view", 16),
          "Review",
        )
      : h(
          "span",
          { class: "px-pill-link px-muted", title: "No review report yet" },
          "Review: no report yet",
        );
  }

  /**
   * The job's files, each with View (a browser tab, `.md` and `.txt` only)
   * and Edit (the operating system's editor, `file.open`).
   * @param {any} job
   */
  function filesPart(job) {
    const all = filesInOrder(relatedFiles(job));
    const { shown, hidden } = limited(all, FILES_SHOWN, showAll.has("Files"));
    const row = (/** @type {(typeof all)[number]} */ f) =>
      h(
        "li",
        { class: "px-file-row", "data-file-row": f.path },
        h("span", { class: "px-file-label", title: f.label }, f.label),
        f.view
          ? h(
              "a",
              {
                class: "px-file-view px-file-btn",
                href: viewUrl(f.path),
                target: "_blank",
                rel: "noopener noreferrer",
                "aria-label": `View ${f.label}`,
              },
              icon("view", 16),
              "View",
            )
          : null,
        fileLink(f.path, {
          label: "Edit",
          icon: "edit",
          missing: "Not written yet",
        }),
      );
    const list = h("ul", { class: "px-files" }, shown.map(row));
    return part(
      "Files",
      [
        list,
        hidden > 0
          ? moreButton("Files", all.length, () =>
              list.append(...all.slice(shown.length).map(row)),
            )
          : null,
        h(
          "p",
          { class: "px-muted px-zone-legend", "data-testid": "zone-legend" },
          "View opens the file here, in a new tab. Edit opens it in your editor. ",
          h("span", { class: "px-chip px-zone" }, "server"),
          ` ${ZONE_HELP.server}`,
        ),
      ],
      [],
      all.length,
    );
  }

  /** @param {any} job */
  function actionRow(job) {
    const items = [
      job.type === "review" ? reviewPill(job) : null,
      // Dismissed is one of the places above.
      ...jobButtons(job)
        .filter((button) => button !== "dismiss-job")
        .map((button) => {
          const card = {
            id: `job:${job.id}`,
            title: job.title,
            kind: `job:${job.type}`,
          };
          return h(
            "button",
            {
              type: "button",
              class: button === "start" ? "px-primary" : "",
              "data-action": button,
              "data-px-write": "",
              onclick: () => void runTriage(ctx, button, card, () => refetch()),
            },
            buttonText(button, card),
          );
        }),
      ...actionButtons(model(job)),
    ].filter((x) => x !== null);
    return items.length > 0
      ? h("div", { class: "px-card-actions" }, ...items)
      : null;
  }

  /**
   * The job's card model from the board, or one built from the job.
   * @param {any} job
   */
  function model(job) {
    return (
      cardModel(`job:${job.id}`) ?? {
        ...job,
        kind: `job:${job.type}`,
        id: `job:${job.id}`,
      }
    );
  }

  /**
   * A package's popup body for the job's kind: null when there is none,
   * else its node or, when it fails, the `⚠` marker.
   * @param {any} job
   * @returns {{ node: Node } | { error: string } | null}
   */
  function contributed(job) {
    const card = model(job);
    const popup = rendererFor(String(card.kind))?.popup;
    return popup ? callRenderer(popup, card) : null;
  }

  /** @param {any[]} outbox */
  function flags(outbox) {
    const approve = outbox
      .filter((a) => a.state === "submitted")
      .sort((a, b) => String(a.created).localeCompare(String(b.created)))[0];
    return approve
      ? [
          h(
            "p",
            { class: "px-card-attention" },
            `⚑ Approve: ${approve.summary}`,
          ),
        ]
      : [];
  }

  /**
   * One of the job's sections, with Edit, + Add or nothing. `bare` draws it
   * without a collapsing header, for the Card line in the at-a-glance part.
   * @param {any} job
   * @param {import("./model.js").PopupSection} s
   * @param {boolean} [bare]
   */
  function section(job, s, bare = false) {
    const content = h("div", { class: "px-section-text" });
    const show = () => {
      // The at-a-glance part shows the Summary's Status and Next lines.
      const text = s.name === "Summary" ? summaryRest(s.text) : s.text;
      content.replaceChildren(
        text
          ? markdown(text)
          : h(
              "p",
              { class: "px-muted" },
              s.text ? "Status and Next only, shown above" : "Not written yet",
            ),
        ...(s.cut
          ? [
              fileLink(`jobs/${job.id}/job.md`, {
                label: "Show the rest in the file",
              }),
            ]
          : []),
      );
    };
    show();

    const edit = () => {
      expand(content);
      const line = s.edit === "line";
      const box = /** @type {HTMLTextAreaElement | HTMLInputElement} */ (
        line
          ? h("input", {
              type: "text",
              "aria-label": s.name,
              "data-px-edit": "",
            })
          : h("textarea", {
              rows: "8",
              "aria-label": s.name,
              "data-px-edit": "",
            })
      );
      box.defaultValue = s.text;
      const done = () => {
        show();
        // Changes that arrived during the edit were not drawn.
        refetch();
      };
      const save = async () => {
        const out = await saveEdit(
          {
            command: "job.setSection",
            args: {
              id: job.id,
              section: s.name,
              text: box.value,
              mode: "replace",
            },
            expectRev: job.rev,
            current: async () =>
              String(
                (await ctx.api.read("job.show", { id: job.id })).result
                  .sections?.[s.name] ?? "",
              ),
            what: `"${s.name}" on ${job.id}`,
            job: job.id,
          },
          report,
        );
        if (out.status === "failed") return;
        if (out.status === "saved") s.text = box.value.trim();
        done();
      };
      box.addEventListener("keydown", (e) => {
        const k = /** @type {KeyboardEvent} */ (e);
        if (k.key === "Enter" && (k.ctrlKey || k.metaKey || line)) {
          k.preventDefault();
          void save();
        }
      });
      content.replaceChildren(
        box,
        h(
          "div",
          { class: "px-actions" },
          h("button", { type: "button", onclick: () => void save() }, "Save"),
          h("button", { type: "button", onclick: done }, "Cancel"),
        ),
      );
      box.focus();
    };

    const decide = () => {
      expand(content);
      const open = /** @type {HTMLElement | null} */ (
        content.querySelector("[data-px-edit]")
      );
      if (open) {
        open.focus();
        return;
      }
      const input = /** @type {HTMLInputElement} */ (
        h("input", {
          type: "text",
          "aria-label": "Decision",
          "data-px-edit": "",
        })
      );
      const add = async () => {
        if (!input.value.trim()) return;
        const ok = await ctx.run("job.decide", {
          id: job.id,
          text: input.value.trim(),
        });
        if (ok !== undefined) done();
      };
      input.addEventListener("keydown", (e) => {
        if (/** @type {KeyboardEvent} */ (e).key === "Enter") void add();
      });
      const form = h(
        "div",
        { class: "px-field" },
        input,
        h("button", { type: "button", onclick: () => void add() }, "Add"),
        h("button", { type: "button", onclick: () => done() }, "Cancel"),
      );
      const done = () => {
        form.remove();
        refetch();
      };
      content.append(form);
      input.focus();
    };

    /** @type {(Node | null)[]} */
    const tools = [];
    if (s.edit === "section" || s.edit === "line") {
      tools.push(
        h(
          "button",
          {
            type: "button",
            class: "px-part-button",
            "data-px-write": "",
            onclick: edit,
          },
          icon("edit", 16),
          "Edit",
        ),
      );
    } else if (s.edit === "decide") {
      tools.push(
        h(
          "button",
          {
            type: "button",
            class: "px-part-button",
            "data-px-write": "",
            onclick: decide,
          },
          icon("add", 16),
          "Add",
        ),
      );
    } else if (s.name === "Log") {
      tools.push(
        fileLink(`jobs/${job.id}/history.md`, {
          label: "History",
          missing:
            "No older history yet: entries move here once the card Log is long.",
        }),
      );
    }
    if (bare) {
      return h(
        "div",
        { class: "px-glance-card", "data-section": s.name },
        content,
        ...tools,
      );
    }
    if (s.name === "Sessions") {
      const rows = /** @type {any[]} */ (job.sessions ?? []);
      const live = rows.filter((x) => x.state !== "ended");
      return part(
        s.name,
        sessions(job, rows),
        [live.length > 0 ? goButton(job, live) : startButton(job, "Start")],
        live.length > 0 ? `${live.length} live` : null,
      );
    }
    return part(s.name, [content], tools, sectionCount(s));
  }

  /**
   * The number after a section's name: the entries of Decisions and Log.
   * @param {import("./model.js").PopupSection} s
   */
  function sectionCount(s) {
    if (s.name !== "Decisions" && s.name !== "Log") return null;
    const n = s.text.split("\n").filter((l) => /^\s*[-*]\s/.test(l)).length;
    if (n === 0) return null;
    return s.name === "Log" ? `last ${n}` : n;
  }

  /**
   * Starts a worker the user talks to.
   * @param {any} job
   * @param {string} label
   */
  function startButton(job, label) {
    return h(
      "button",
      {
        type: "button",
        class: "px-part-button",
        title: "Start a session you talk to",
        "data-px-write": "",
        onclick: () => openStartRun(ctx, job.id, "interactive"),
      },
      icon("add", 16),
      label,
    );
  }

  /**
   * Opens a live session in its host, or offers the choice of several.
   * @param {any} job
   * @param {any[]} live
   */
  function goButton(job, live) {
    const go = (/** @type {any} */ s) =>
      void openSession(ctx, s.id, `Session ${s.name ?? s.role} of ${job.id}`);
    const button = h(
      "button",
      {
        type: "button",
        class: "px-part-button",
        "data-testid": "go-to-session",
        title: openLabel(host),
        onclick: () => {
          if (live.length === 1) return go(live[0]);
          const at = button.getBoundingClientRect();
          showMenu({
            x: at.left,
            y: at.bottom + 2,
            label: `Sessions of ${job.id}`,
            returnFocus: () => button,
            items: live.map((s) => ({
              label: s.name ?? s.role,
              write: false,
              run: () => go(s),
            })),
          });
        },
      },
      icon("session", 16),
      "Go to",
    );
    return button;
  }

  /**
   * The Sessions part's rows and link: the sessions that have not ended,
   * then the ended ones behind "Show ended (n)".
   * @param {any} job
   * @param {any[]} rows
   */
  function sessions(job, rows) {
    const modes = runModes(/** @type {any[]} */ (job.runs ?? []), job.id);
    const row = (/** @type {any} */ s) => {
      const text = [
        s.role,
        s.run ? `run ${s.run}` : null,
        ...modeParts(s, modes),
        s.state,
        s.host,
        s.started ? `since ${clockText(s.started)}` : null,
      ]
        .filter(Boolean)
        .join(" · ");
      return h(
        "li",
        { class: "px-part-row" },
        h("span", {}, text),
        s.state === "ended" ? null : goButton(job, [s]),
      );
    };
    const ended = rows.filter((s) => s.state === "ended");
    const open = rows.filter((s) => s.state !== "ended");
    const all = showAll.has("Sessions");
    const list = h(
      "ul",
      { class: "px-files" },
      (all ? [...open, ...ended] : open).map(row),
    );
    /** @type {HTMLElement | null} */
    const more =
      !all && ended.length > 0
        ? h(
            "button",
            {
              type: "button",
              class: "px-more",
              onclick: () => {
                showAll.add("Sessions");
                list.append(...ended.map(row));
                more?.remove();
              },
            },
            `Show ended (${ended.length})`,
          )
        : null;
    return [
      open.length === 0 && !all
        ? h("p", { class: "px-muted" }, "No live sessions")
        : null,
      list,
      open.length > 0
        ? h(
            "p",
            { class: "px-part-row" },
            h("span", { class: "px-muted" }, "Need a second session?"),
            startButton(job, "Another"),
          )
        : null,
      h(
        "p",
        { class: "px-part-foot" },
        more,
        h("a", { href: `#/sessions?job=${job.id}` }, "Sessions ↗"),
      ),
    ];
  }

  /** @param {any} job */
  function charter(job) {
    if (job.charter === null || job.charter === undefined) return null;
    const content = h("div", {}, markdown(job.charter));
    const done = () => {
      content.replaceChildren(markdown(job.charter));
      refetch();
    };
    const edit = () => {
      expand(content);
      const box = /** @type {HTMLTextAreaElement} */ (
        h("textarea", {
          rows: "8",
          "aria-label": "Charter",
          "data-px-edit": "",
        })
      );
      box.defaultValue = job.charter;
      const save = async () => {
        const out = await saveEdit(
          {
            command: "job.setCharter",
            args: { id: job.id, text: box.value },
            expectRev: job.rev,
            current: async () =>
              String(
                (await ctx.api.read("job.show", { id: job.id })).result
                  .charter ?? "",
              ),
            what: `The charter of ${job.id}`,
            job: job.id,
          },
          report,
        );
        if (out.status === "failed") return;
        if (out.status === "saved") job.charter = box.value;
        done();
      };
      box.addEventListener("keydown", (e) => {
        const k = /** @type {KeyboardEvent} */ (e);
        if (k.key === "Enter" && (k.ctrlKey || k.metaKey)) {
          k.preventDefault();
          void save();
        }
      });
      content.replaceChildren(
        box,
        h(
          "div",
          { class: "px-actions" },
          h("button", { type: "button", onclick: () => void save() }, "Save"),
          h("button", { type: "button", onclick: done }, "Cancel"),
        ),
      );
      box.focus();
    };
    return part(
      "Charter",
      [content],
      [
        h(
          "button",
          {
            type: "button",
            class: "px-part-button",
            "data-px-write": "",
            onclick: edit,
          },
          icon("edit", 16),
          "Edit",
        ),
        fileLink(`jobs/${job.id}/charter.md`),
      ],
    );
  }

  /** @param {any} job @param {any[]} enriched */
  function links(job, enriched) {
    if (job.refs.length === 0) return null;
    return part(
      "Links",
      [
        h(
          "ul",
          { class: "px-rows" },
          job.refs.map((/** @type {any} */ ref) => {
            const info =
              enriched.find(
                (e) =>
                  e.ref?.system === ref.system &&
                  e.ref?.kind === ref.kind &&
                  e.ref?.id === ref.id,
              ) ?? {};
            return h(
              "li",
              {},
              h("span", { class: "px-muted" }, `${ref.kind} `),
              info.url
                ? h(
                    "a",
                    { href: info.url, target: "_blank", rel: "noopener" },
                    `${ref.id} ↗`,
                  )
                : h("b", {}, ref.id),
              info.title ? ` ${info.title}` : null,
              [info.state, ref.role]
                .filter(Boolean)
                .map((x) => h("span", { class: "px-chip" }, String(x))),
            );
          }),
        ),
      ],
      [],
      job.refs.length,
    );
  }

  /** @param {any[]} outbox */
  function outboxPart(outbox) {
    if (outbox.length === 0) return null;
    return part(
      "Outbox",
      [
        h(
          "ul",
          { class: "px-rows" },
          outbox.map((a) =>
            h(
              "li",
              {},
              `${a.summary ?? `${a.integration} ${a.action}`} · ${a.state} · ${clockText(a.updated)} · ${shortId(a.id)} `,
              h(
                "a",
                {
                  href: `#/approvals/action:${a.id}`,
                },
                "Review",
              ),
            ),
          ),
        ),
      ],
      [],
      outbox.length,
    );
  }

  /** @param {any} job */
  function runs(job) {
    const all = /** @type {any[]} */ (job.runs ?? []);
    if (all.length === 0) return null;
    const { shown } = limited(all, RUNS_SHOWN, showAll.has("Runs"));
    const holder = h("div", { class: "px-runs" }, shown.map(runRow));
    return part(
      "Runs",
      [
        holder,
        shown.length < all.length
          ? moreButton("Runs", all.length, () =>
              holder.append(...all.slice(shown.length).map(runRow)),
            )
          : null,
      ],
      [],
      all.length,
    );

    /** @param {any} r */
    function runRow(r) {
      const detail = h("div", { class: "px-run-detail" });
      /** @param {(run: any) => (Node | string | null)[]} draw */
      const show = (draw) => async (/** @type {Event} */ e) => {
        const which = String(
          /** @type {HTMLElement} */ (e.currentTarget).textContent,
        );
        if (detail.dataset.shown === which) {
          detail.replaceChildren();
          delete detail.dataset.shown;
          return;
        }
        const run = await ctx.run(
          "run.show",
          { job: job.id, run: r.run },
          { read: true },
        );
        if (!run) return;
        detail.replaceChildren(...draw(run).filter((x) => x));
        detail.dataset.shown = which;
      };
      const time = r.started
        ? `${timeText(r.started)}–${r.ended ? clockText(r.ended) : ""}`
        : "";
      return h(
        "div",
        { class: "px-run", "data-run": String(r.run) },
        h(
          "p",
          { class: "px-run-line" },
          h("b", {}, `Run ${r.run}`),
          ` · ${[r.status, time, r.tier].filter(Boolean).join(" · ")} `,
          h(
            "button",
            {
              type: "button",
              onclick: show((run) => [
                markdown(run.brief ?? ""),
                fileLink(`jobs/${job.id}/runs/${r.run}/brief.md`),
              ]),
            },
            "Brief",
          ),
          r.status === "running"
            ? null
            : h(
                "button",
                {
                  type: "button",
                  onclick: show((run) =>
                    run.report
                      ? [
                          h("p", {}, `Report: ${run.report.result}`),
                          markdown(run.report.body ?? ""),
                          fileLink(`jobs/${job.id}/runs/${r.run}/report.md`),
                        ]
                      : [h("p", { class: "px-muted" }, "No report yet")],
                  ),
                },
                "Report",
              ),
          h(
            "button",
            {
              type: "button",
              onclick: show((run) => [
                h(
                  "ul",
                  {},
                  runFiles(job.id, run).map((f) =>
                    h("li", {}, f.name, " ", f.path ? fileLink(f.path) : null),
                  ),
                ),
              ]),
            },
            "Files",
          ),
        ),
        detail,
      );
    }
  }

  /** @param {any} job */
  function notes(job) {
    const names = /** @type {string[]} */ (job.notes ?? []);
    if (names.length === 0) return null;
    const shown = h("div", { class: "px-note" });
    const first = limited(names, NOTES_SHOWN, showAll.has("Notes")).shown;
    const row = (/** @type {string} */ name) =>
      h(
        "li",
        { class: "px-note-row" },
        h("span", { class: "px-file-label", title: name }, name),
        h(
          "button",
          {
            type: "button",
            onclick: async () => {
              const r = await ctx.run(
                "job.show",
                { id: job.id, note: name },
                { read: true },
              );
              if (r?.note) {
                shown.replaceChildren(
                  h("h4", {}, r.note.name),
                  markdown(r.note.text),
                );
              }
            },
          },
          "Read",
        ),
        fileLink(`jobs/${job.id}/notes/${name}`),
      );
    const list = h("ul", { class: "px-files" }, first.map(row));
    return part(
      "Notes",
      [
        list,
        first.length < names.length
          ? moreButton("Notes", names.length, () =>
              list.append(...names.slice(first.length).map(row)),
            )
          : null,
        shown,
      ],
      [],
      names.length,
    );
  }

  /** @param {any} job @param {any[]} reminders */
  function remindersPart(job, reminders) {
    const form = h("div", { class: "px-field" });
    const done = () => {
      form.replaceChildren();
      refetch();
    };
    const add = () => {
      expand(form);
      const open = /** @type {HTMLElement | null} */ (
        form.querySelector("[data-px-edit]")
      );
      if (open) {
        open.focus();
        return;
      }
      const at = /** @type {HTMLInputElement} */ (
        h("input", {
          type: "datetime-local",
          "aria-label": "When",
          "data-px-edit": "",
        })
      );
      const text = /** @type {HTMLInputElement} */ (
        h("input", {
          type: "text",
          "aria-label": "Reminder",
          "data-px-edit": "",
        })
      );
      const save = async () => {
        if (!at.value || !text.value.trim()) return;
        const ok = await ctx.run("reminder.add", {
          job: job.id,
          at: wholeSeconds(new Date(at.value)),
          text: text.value.trim(),
        });
        if (ok !== undefined) done();
      };
      form.replaceChildren(
        at,
        text,
        h("button", { type: "button", onclick: () => void save() }, "Add"),
        h("button", { type: "button", onclick: done }, "Cancel"),
      );
      at.focus();
    };
    return part(
      "Reminders",
      [
        h(
          "ul",
          {},
          reminders.map((r) =>
            h(
              "li",
              {},
              `${timeText(r.at)}  ${r.text}  `,
              h(
                "button",
                {
                  type: "button",
                  "data-px-write": "",
                  onclick: async () => {
                    const ok = await ctx.run("reminder.done", { id: r.id });
                    if (ok !== undefined) refetch();
                  },
                },
                "Done",
              ),
            ),
          ),
        ),
        form,
      ],
      [
        h(
          "button",
          {
            type: "button",
            class: "px-part-button",
            "data-px-write": "",
            onclick: add,
          },
          icon("add", 16),
          "Add",
        ),
      ],
      reminders.length || null,
    );
  }

  /**
   * A project's In flight list (section 3.2.3): its open jobs, the watched
   * tickets of the last refresh, then the text its orchestrator wrote.
   * @param {any} job
   */
  function inFlightPart(job) {
    const flight = job.in_flight ?? {
      jobs: [],
      watched: [],
      watch: {},
      items: "",
    };
    const jobs = /** @type {any[]} */ (flight.jobs ?? []);
    const watched = /** @type {any[]} */ (flight.watched ?? []);
    const at = flight.watch?.refreshed;
    return part(
      "In flight",
      [
        h(
          "p",
          { class: "px-muted", "data-testid": "in-flight-seen" },
          refreshing
            ? "Refreshing…"
            : at
              ? `Tracker items refreshed ${timeText(at, new Date())}${flight.watch?.complete === false ? " (list cut short)" : ""}`
              : "Tracker items not refreshed yet",
        ),
        jobs.length + watched.length === 0 && !flight.items
          ? h("p", { class: "px-muted" }, "Nothing in flight")
          : null,
        jobs.length > 0
          ? h(
              "ul",
              { "data-testid": "in-flight-jobs" },
              jobs.map((j) =>
                h(
                  "li",
                  { "data-needs-you": j.needs_you ? "" : null },
                  h("a", { href: `#/card/job:${j.id}` }, j.title ?? j.id),
                  ` · ${j.status}`,
                  j.status === "waiting" && j.waiting_on
                    ? ` on ${j.waiting_on}`
                    : j.line
                      ? ` · ${j.line}`
                      : "",
                  j.needs_you ? " ⚑ Needs you" : "",
                ),
              ),
            )
          : null,
        watched.length > 0
          ? h(
              "ul",
              { "data-testid": "in-flight-watched" },
              watched.map((w) =>
                h(
                  "li",
                  { "data-blocked": w.blocked ? "" : null },
                  w.url
                    ? h(
                        "a",
                        { href: w.url, target: "_blank", rel: "noopener" },
                        w.ref?.id ?? "",
                      )
                    : String(w.ref?.id ?? ""),
                  w.title ? ` ${w.title}` : "",
                  ` · ${w.state_label ?? w.state ?? ""}`,
                  w.assignee ? ` · ${w.assignee}` : "",
                  w.blocked ? " ⚑ Blocked" : "",
                ),
              ),
            )
          : null,
        flight.items ? markdown(flight.items) : null,
      ],
      [],
      jobs.length + watched.length || null,
    );
  }

  /**
   * The job's parts in the order of `partOrder` (section 3.2).
   * @param {any} job
   * @param {{ refs: any[], outbox: any[], reminders: any[] }} data
   */
  function parts(job, { refs, outbox, reminders }) {
    const list =
      job.type === "project" ? projectSections(job) : popupSections(job);
    /** @type {Record<string, () => Node | null>} */
    const drawn = {
      "In flight": () => inFlightPart(job),
      Links: () => links(job, refs),
      Outbox: () => outboxPart(outbox),
      Runs: () => runs(job),
      Notes: () => notes(job),
      Reminders: () => remindersPart(job, reminders),
      Files: () => filesPart(job),
      Charter: () => charter(job),
    };
    return partOrder(job).map((name) => {
      if (drawn[name]) return drawn[name]();
      const s = list.find((x) => x.name === name);
      return s ? section(job, s) : null;
    });
  }

  /**
   * The header, the action row, the attention row and the
   * at-a-glance part.
   * @param {any} job
   * @param {any[]} outbox
   */
  const top = (job, outbox) => [
    header(job),
    actionRow(job),
    ...flags(outbox),
    glance(job),
  ];

  const screen = ctx.screen({
    container: body,
    load,
    failed,
    hold: editing,
    render: ({ job, refs, outbox, reminders }) => {
      rememberUrls(refs);
      jobType = String(job.type);
      title.textContent = job.title;
      about.replaceChildren(
        ...refPill({ ...job, kind: `job:${job.type}` }),
        h("span", { class: "px-muted px-card-id" }, job.id),
      );
      const pkg = job.type === "project" ? null : contributed(job);
      if (pkg && "node" in pkg) {
        return [
          ...top(job, outbox),
          pkg.node,
          ...popupSections(job)
            .filter((s) => s.name === "Sessions")
            .map((s) => section(job, s)),
          outboxPart(outbox),
          runs(job),
          filesPart(job),
        ].filter((x) => x !== null);
      }
      return [
        pkg && "error" in pkg
          ? h(
              "span",
              { class: "px-tile-error", title: `Renderer error: ${pkg.error}` },
              "⚠",
            )
          : null,
        ...top(job, outbox),
        ...parts(job, { refs, outbox, reminders }),
      ].filter((x) => x !== null);
    },
  });
  void screen.refetch();
  const offRenderers = onRenderers(refetch);

  return {
    unmount: offRenderers,
    unsaved,
    refetch,
    events(events) {
      // An answer may come without the job's name.
      if (events.some((e) => /^(message|session)\./.test(e.type))) {
        void talk.refetch();
      }
      if (
        events.some(
          (e) =>
            e.job === slug &&
            (e.type.startsWith("job.") ||
              e.type.startsWith("message.") ||
              e.type.startsWith("action.") ||
              e.type.startsWith("reminder.") ||
              e.type.startsWith("session.")),
        )
      ) {
        refetch();
      }
    },
  };
}

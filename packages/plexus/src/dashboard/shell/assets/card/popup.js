// The job card popup (ux/board.md section 3.2): header with the status
// select and the label editor, the action row, attention and pending rows,
// the job's sections with in-place edits, Links, Outbox, Runs, Notes,
// Sessions and Reminders. Files open through `file.open` (`files.js`).

import { ApiError } from "../api.js";
import { askOutcome, askWaiting } from "../board/ask.js";
import { labelEditor } from "../board/labels.js";
import { buttonText, jobButtons, runTriage } from "../board/triage.js";
import { renderMarkdown } from "../chat/markdown.js";
import { reportFields, saveEdit, saveFields } from "../conflict.js";
import { actionButtons, cardModel } from "../contributions.js";
import { openDialog } from "../dialog.js";
import { h, shortId } from "../dom.js";
import { errorText } from "../errors.js";
import { modeParts, runModes } from "../run-mode.js";
import { clockText, timeText } from "../time.js";
import { showToast } from "../toasts.js";
import { fileLink, ZONE_HELP } from "./files.js";
import { linkRef, rememberUrls, titleContent } from "./links.js";
import {
  latestReportPath,
  popupSections,
  projectSections,
  relatedFiles,
  runFiles,
  viewUrl,
  wholeSeconds,
} from "./model.js";
import { callRenderer, onRenderers, rendererFor } from "./renderers.js";

/** A job's Markdown: hard-wrapped lines join into one paragraph. @param {string} text */
const markdown = (text) => renderMarkdown(text, { softBreaks: true });

const STATUSES = ["todo", "active", "waiting", "parked", "done"];
/** @type {Record<string, string>} */
const STATUS_LABELS = {
  todo: "To do",
  active: "Active",
  waiting: "Waiting",
  parked: "Parked",
  done: "Done",
};
/** @type {Record<string, string>} */
const STATUS_ICONS = {
  todo: "○",
  active: "▶",
  waiting: "⧗",
  parked: "⏸",
  done: "✓",
};
// Drafts are not listed: the server discards one nobody submitted.
const OPEN_ACTIONS = ["submitted", "sending", "failed"];
const NOT_RUNNING =
  "The orchestrator is not running. The request will wait in its mailbox.";

/**
 * @typedef {import("../views.js").ViewContext} ViewContext
 * @typedef {import("../views.js").Mounted} Mounted
 */

/**
 * A titled part of the popup.
 * @param {string} name
 * @param {(Node | string | null)[]} body
 * @param {(Node | null)[]} [tools] Buttons in the part's header.
 */
const part = (name, body, tools = []) =>
  h(
    "section",
    { class: "px-card-part", "data-section": name },
    h("header", {}, h("h3", {}, name), ...tools),
    ...body,
  );

/** The external-window icon: a box with an arrow leaving it. */
function externalIcon() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  for (const [k, v] of Object.entries({
    viewBox: "0 0 16 16",
    width: "12",
    height: "12",
    "aria-hidden": "true",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.6",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  })) {
    svg.setAttribute(k, v);
  }
  const path = document.createElementNS(ns, "path");
  path.setAttribute(
    "d",
    "M9 2h5v5M14 2 7.5 8.5M12 9.5V13a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3.5",
  );
  svg.append(path);
  return svg;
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
  const title = h("h2", { id: "px-popup-title" }, `job:${slug}`);
  const body = h("div", { class: "px-card" });
  el.append(title, body);
  /** @type {Set<string>} */
  const editing = new Set();
  /** @type {string[]} */
  let knownTypes = [];
  /** A project's popup refreshes its tracker items once, when it opens. */
  let openRefresh = false;
  let refreshing = false;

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
    const [refs, outbox, reminders, pending, types] = await Promise.all([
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
        ctx.api.read("mail.read", {
          box: "role:orchestrator",
          include_acked: true,
        }),
        (r) =>
          (r.items ?? []).filter(
            (/** @type {any} */ m) =>
              m.kind === "request" && m.job === slug && !m.resolved_at,
          ),
        [],
      ),
      soft(
        ctx.api.read("jobType.list"),
        (r) => (r.types ?? []).map((/** @type {any} */ t) => t.name),
        [],
      ),
    ]);
    knownTypes = types;
    return { ...reply, result: { job, refs, outbox, reminders, pending } };
  }

  const refetch = () => void screen.refetch();

  /**
   * Moves the job; done and waiting ask first. False when cancelled.
   * @param {any} job
   * @param {string} status
   */
  async function move(job, status) {
    /** @type {Record<string, unknown>} */
    const args = { id: job.id, status };
    if (status === "waiting") {
      const on = await askWaiting();
      if (on === null) return false;
      args.waiting_on = on;
    } else if (status === "done") {
      const outcome = await askOutcome(job.id);
      if (outcome === null) return false;
      args.outcome = outcome;
    }
    await ctx.run("job.move", args, { thing: `Job ${job.id}` });
    refetch();
    return true;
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
    const statuses = h(
      "span",
      { class: "px-status-row", role: "group", "aria-label": "Status" },
      STATUSES.map((s) =>
        h(
          "button",
          {
            type: "button",
            class: "px-status-button",
            "data-status": s,
            "aria-label": STATUS_LABELS[s],
            "aria-pressed": String(s === job.status),
            title: STATUS_LABELS[s],
            "data-px-write": "",
            onclick: () => {
              if (s !== job.status) void move(job, s);
            },
          },
          h("span", { "aria-hidden": "true" }, STATUS_ICONS[s]),
        ),
      ),
    );
    return h(
      "div",
      { class: "px-card-head" },
      h(
        "p",
        { class: "px-card-meta" },
        `${job.id} · `,
        typeSelect(job),
        " · ",
        statuses,
        job.outcome ? ` · ${job.outcome}` : null,
      ),
      labelEditor(job, ctx, refetch),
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
          "Review ",
          externalIcon(),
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
    return part("Files", [
      h(
        "ul",
        { class: "px-files" },
        relatedFiles(job).map((f) =>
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
                  "View ",
                  externalIcon(),
                )
              : null,
            fileLink(f.path, { label: "Edit", missing: "Not written yet" }),
          ),
        ),
      ),
      h(
        "p",
        { class: "px-muted px-zone-legend", "data-testid": "zone-legend" },
        "View opens the file here, in a new tab. Edit opens it in your editor. ",
        h("span", { class: "px-chip px-zone" }, "server"),
        ` ${ZONE_HELP.server}`,
      ),
    ]);
  }

  /** @param {any} job */
  function actionRow(job) {
    return h(
      "div",
      { class: "px-card-actions" },
      job.type === "review" ? reviewPill(job) : null,
      ...jobButtons(job).map((button) => {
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
      h(
        "button",
        { type: "button", onclick: () => void ask(job) },
        "Ask orchestrator…",
      ),
      ...actionButtons(model(job)),
    );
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

  /**
   * The mailbox of the orchestrator that covers a job: the job orchestrator
   * of its open project, else the orchestrator (board.md 3.2.1).
   * @param {any} job
   * @returns {Promise<{ to: string, lease: string }>}
   */
  async function orchestratorBox(job) {
    const project = typeof job.project === "string" ? job.project : "";
    if (project) {
      const open = await soft(
        ctx.api.read("job.show", { id: project }),
        (r) => r.type === "project" && r.status !== "done",
        false,
      );
      if (open) {
        return {
          to: `role:job_orchestrator:${project}`,
          lease: `job_orchestrator:${project}`,
        };
      }
    }
    return { to: "role:orchestrator", lease: "orchestrator" };
  }

  /** Ask orchestrator (section 3.2.1). @param {any} job */
  async function ask(job) {
    const box = await orchestratorBox(job);
    const note = h("p", { class: "px-muted", "aria-live": "polite" });
    const text = /** @type {HTMLTextAreaElement} */ (
      h("textarea", {
        rows: "4",
        "aria-label": "What should the orchestrator do with this card?",
      })
    );
    const send = async () => {
      if (!text.value.trim()) return;
      const sent = await ctx.run("mail.send", {
        to: box.to,
        kind: "request",
        subject: `job:${job.id}`,
        body: text.value,
        job: job.id,
      });
      if (sent === undefined) return;
      dialog.close();
      refetch();
    };
    const dialog = openDialog({
      title: "Ask orchestrator",
      content: [
        h("label", {}, "What should the orchestrator do with this card?"),
        text,
        note,
        h(
          "div",
          { class: "px-actions" },
          h(
            "button",
            { type: "button", "data-px-write": "", onclick: () => void send() },
            "Send",
          ),
          h(
            "button",
            { type: "button", onclick: () => dialog.close() },
            "Cancel",
          ),
        ),
      ],
    });
    text.focus();
    const holders = await soft(
      ctx.api.read("session.list", { lease: true }),
      (r) => r.items ?? [],
      [],
    );
    if (!holders.some((/** @type {any} */ s) => s.lease === box.lease)) {
      note.textContent = NOT_RUNNING;
    }
  }

  /** @param {any[]} outbox @param {any[]} pending */
  function flags(outbox, pending) {
    const approve = outbox
      .filter((a) => a.state === "submitted" && a.awaiting === "user")
      .sort((a, b) => String(a.created).localeCompare(String(b.created)))[0];
    const now = new Date();
    return [
      approve
        ? h(
            "p",
            { class: "px-card-attention" },
            `⚑ Approve: ${approve.summary}`,
          )
        : null,
      ...pending.map((m) =>
        h(
          "p",
          { class: "px-card-pending" },
          `⧗ Pending: "${m.body}" (${timeText(m.created, now)})`,
        ),
      ),
    ];
  }

  /**
   * One of the job's sections, with Edit, + Add or nothing.
   * @param {any} job
   * @param {import("./model.js").PopupSection} s
   */
  function section(job, s) {
    const content = h("div", { class: "px-section-text" });
    const show = () => {
      content.replaceChildren(
        s.text
          ? markdown(s.text)
          : h("p", { class: "px-muted" }, "Not written yet"),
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
      editing.add(s.name);
      const line = s.edit === "line";
      const box = /** @type {HTMLTextAreaElement | HTMLInputElement} */ (
        line
          ? h("input", { type: "text", "aria-label": s.name })
          : h("textarea", { rows: "8", "aria-label": s.name })
      );
      box.value = s.text;
      const done = () => {
        editing.delete(s.name);
        show();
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
        editing.delete(s.name);
        if (out.status === "saved") s.text = box.value.trim();
        done();
        refetch();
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
      const input = /** @type {HTMLInputElement} */ (
        h("input", { type: "text", "aria-label": "Decision" })
      );
      const add = async () => {
        if (!input.value.trim()) return;
        const ok = await ctx.run("job.decide", {
          id: job.id,
          text: input.value.trim(),
        });
        if (ok !== undefined) refetch();
      };
      input.addEventListener("keydown", (e) => {
        if (/** @type {KeyboardEvent} */ (e).key === "Enter") void add();
      });
      content.append(
        h(
          "div",
          { class: "px-field" },
          input,
          h("button", { type: "button", onclick: () => void add() }, "Add"),
        ),
      );
      input.focus();
    };

    /** @type {(Node | null)[]} */
    const tools = [];
    if (s.edit === "section" || s.edit === "line") {
      tools.push(
        h(
          "button",
          { type: "button", "data-px-write": "", onclick: edit },
          "Edit",
        ),
      );
    } else if (s.edit === "decide") {
      tools.push(
        h(
          "button",
          { type: "button", "data-px-write": "", onclick: decide },
          "+ Add",
        ),
      );
    } else if (s.name === "Log") {
      tools.push(
        fileLink(`jobs/${job.id}/history.md`, {
          label: "History ↗",
          missing:
            "No older history yet: entries move here once the card Log is long.",
        }),
      );
    }
    /** @type {(Node | null)[]} */
    let extra = [];
    if (s.name === "Sessions") {
      extra = sessions(job);
    }
    return part(s.name, [...extra, extra.length > 0 ? null : content], tools);
  }

  /** The Sessions part's rows and link. @param {any} job */
  function sessions(job) {
    const rows = /** @type {any[]} */ (job.sessions ?? []);
    if (rows.length === 0) return [];
    const modes = runModes(/** @type {any[]} */ (job.runs ?? []), job.id);
    return [
      h(
        "ul",
        {},
        rows.map((s) =>
          h(
            "li",
            {},
            [
              s.role,
              s.run ? `run ${s.run}` : null,
              ...modeParts(s, modes),
              s.state,
              s.host,
              s.started ? `since ${clockText(s.started)}` : null,
            ]
              .filter(Boolean)
              .join(" · "),
          ),
        ),
      ),
      h("a", { href: `#/sessions?job=${job.id}` }, "Sessions ↗"),
    ];
  }

  /** @param {any} job */
  function charter(job) {
    if (job.charter === null || job.charter === undefined) return null;
    const content = h("div", {}, markdown(job.charter));
    const edit = () => {
      const box = /** @type {HTMLTextAreaElement} */ (
        h("textarea", { rows: "8", "aria-label": "Charter" })
      );
      box.value = job.charter;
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
        if (out.status !== "failed") refetch();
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
          { type: "button", "data-px-write": "", onclick: edit },
          "Edit",
        ),
        fileLink(`jobs/${job.id}/charter.md`),
      ],
    );
  }

  /** @param {any} job @param {any[]} enriched */
  function links(job, enriched) {
    if (job.refs.length === 0) return null;
    return part("Links", [
      h(
        "ul",
        {},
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
            [ref.kind, ref.id, info.title ? `"${info.title}"` : null]
              .concat(info.state ?? null, ref.role ?? null)
              .filter(Boolean)
              .join("  "),
            info.url
              ? h(
                  "a",
                  { href: info.url, target: "_blank", rel: "noopener" },
                  " ↗",
                )
              : null,
          );
        }),
      ),
    ]);
  }

  /** @param {any[]} outbox */
  function outboxPart(outbox) {
    if (outbox.length === 0) return null;
    return part("Outbox", [
      h(
        "ul",
        {},
        outbox.map((a) =>
          h(
            "li",
            {},
            `${shortId(a.id)}  ${a.integration} ${a.action}  ${a.state}  ${clockText(a.updated)}  `,
            h("a", { href: `#/action/${a.id}` }, "Review"),
          ),
        ),
      ),
    ]);
  }

  /** @param {any} job */
  function runs(job) {
    const list = /** @type {any[]} */ (job.runs ?? []);
    if (list.length === 0) return null;
    return part(
      "Runs",
      list.map((r) => {
        const detail = h("div", { class: "px-run-detail" });
        /** @param {(run: any) => (Node | string | null)[]} draw */
        const show = (draw) => async () => {
          const run = await ctx.run(
            "run.show",
            { job: job.id, run: r.run },
            { read: true },
          );
          if (run) detail.replaceChildren(...draw(run).filter((x) => x));
        };
        const time = r.started
          ? `${clockText(r.started)}–${r.ended ? clockText(r.ended) : ""}`
          : "";
        return h(
          "div",
          { class: "px-run", "data-run": String(r.run) },
          h(
            "p",
            {},
            `${r.run}  ${r.status}  ${time}  ${r.tier}  `,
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
                      h(
                        "li",
                        {},
                        f.name,
                        " ",
                        f.path ? fileLink(f.path) : null,
                      ),
                    ),
                  ),
                ]),
              },
              "Files",
            ),
          ),
          detail,
        );
      }),
    );
  }

  /** @param {any} job */
  function notes(job) {
    const names = /** @type {string[]} */ (job.notes ?? []);
    if (names.length === 0) return null;
    const shown = h("div", { class: "px-note" });
    return part("Notes", [
      h(
        "ul",
        {},
        names.map((name) =>
          h(
            "li",
            {},
            `${name}  `,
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
            " ",
            fileLink(`jobs/${job.id}/notes/${name}`),
          ),
        ),
      ),
      shown,
    ]);
  }

  /** @param {any} job @param {any[]} reminders */
  function remindersPart(job, reminders) {
    const form = h("div", { class: "px-field" });
    const add = () => {
      const at = /** @type {HTMLInputElement} */ (
        h("input", { type: "datetime-local", "aria-label": "When" })
      );
      const text = /** @type {HTMLInputElement} */ (
        h("input", { type: "text", "aria-label": "Reminder" })
      );
      const save = async () => {
        if (!at.value || !text.value.trim()) return;
        const ok = await ctx.run("reminder.add", {
          job: job.id,
          at: wholeSeconds(new Date(at.value)),
          text: text.value.trim(),
        });
        if (ok !== undefined) refetch();
      };
      form.replaceChildren(
        at,
        text,
        h("button", { type: "button", onclick: () => void save() }, "Add"),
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
          { type: "button", "data-px-write": "", onclick: add },
          "+ Add",
        ),
      ],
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
    );
  }

  /** @param {any} job */
  function projectBody(job) {
    const list = projectSections(job);
    const nodes = list.map((s) => section(job, s));
    const at = list.findIndex((s) => s.name === "Decisions");
    nodes.splice(at < 0 ? nodes.length : at, 0, inFlightPart(job));
    return nodes;
  }

  const screen = ctx.screen({
    container: body,
    load,
    failed,
    render: ({ job, refs, outbox, reminders, pending }) => {
      rememberUrls(refs);
      title.replaceChildren(titleContent(job.title, linkRef(job)));
      if (job.type === "project") {
        return [
          header(job),
          actionRow(job),
          ...flags(outbox, pending),
          filesPart(job),
          charter(job),
          ...projectBody(job),
          job.waiting_on
            ? part("Waiting on", [h("p", {}, job.waiting_on)])
            : null,
          links(job, refs),
          outboxPart(outbox),
          runs(job),
          notes(job),
          remindersPart(job, reminders),
        ].filter((x) => x !== null);
      }
      const pkg = contributed(job);
      if (pkg && "node" in pkg) {
        return [
          header(job),
          actionRow(job),
          ...flags(outbox, pending),
          filesPart(job),
          pkg.node,
          ...popupSections(job)
            .filter((s) => s.name === "Sessions")
            .map((s) => section(job, s)),
          outboxPart(outbox),
          runs(job),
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
        header(job),
        actionRow(job),
        ...flags(outbox, pending),
        filesPart(job),
        charter(job),
        ...popupSections(job).map((s) => section(job, s)),
        job.waiting_on
          ? part("Waiting on", [h("p", {}, job.waiting_on)])
          : null,
        links(job, refs),
        outboxPart(outbox),
        runs(job),
        notes(job),
        remindersPart(job, reminders),
      ].filter((x) => x !== null);
    },
  });
  void screen.refetch();
  const offRenderers = onRenderers(() => {
    if (editing.size === 0) refetch();
  });

  return {
    unmount: offRenderers,
    refetch: () => {
      if (editing.size === 0) refetch();
    },
    events(events) {
      if (
        editing.size === 0 &&
        events.some(
          (e) =>
            e.job === slug &&
            (e.type.startsWith("job.") ||
              e.type.startsWith("message.") ||
              e.type.startsWith("action.") ||
              e.type.startsWith("reminder.") ||
              e.type === "doc.external_edit"),
        )
      ) {
        refetch();
      }
    },
  };
}

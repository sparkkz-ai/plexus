// The approval view, `#/action/<id>` (ux/inbox-outbox.md section 3): the
// header, policy, target, preview, exact content, hash check, buttons by
// state, approval record and history of one outward action, and the editor
// of section 3.6. Approve and Retry stay disabled until the page has hashed
// `canonical` itself and found it matches the content shown; they send the
// hash the page computed.

import { ApiError, NetworkError } from "./api.js";
import {
  buttonsFor,
  currentMode,
  exactText,
  LONG_CONTENT,
  modeText,
  shortHash,
  stricter,
  targetRows,
  verifyAction,
} from "./approval-data.js";
import { renderMarkdown } from "./chat/markdown.js";
import { saveEdit } from "./conflict.js";
import { openDialog } from "./dialog.js";
import { h, shortId } from "./dom.js";
import { errorText } from "./errors.js";
import { indicator } from "./outbox.js";
import { clockText } from "./time.js";
import { showToast } from "./toasts.js";
import {
  CHANGED_ELSEWHERE,
  closeWindow,
  enterWindow,
  isWindow,
  openInDashboardButton,
  TOO_LONG,
} from "./window-mode.js";
import { inFlight } from "./write.js";

/**
 * @typedef {import("./views.js").View} View
 * @typedef {import("./views.js").ViewContext} ViewContext
 * @typedef {import("./approval-data.js").Mode} Mode
 *
 * @typedef {object} OutletPolicy
 * @property {string} outlet
 * @property {Mode} mode
 * @property {Record<string, Mode>} actions
 * @property {string | null} reviewer
 * @property {boolean} chat_approval
 *
 * @typedef {object} CatalogEntry
 * @property {{ properties?: Record<string, { type?: string }> }} target_schema
 * @property {Record<string, unknown>} content_schema
 *
 * @typedef {object} Loaded
 * @property {any} a The action (`outbox.show`).
 * @property {OutletPolicy | null} outlet
 * @property {CatalogEntry | null} entry
 * @property {any[]} events Its `action.state` events, oldest first.
 * @property {{ ok: boolean, hash: string }} check
 */

const VERIFIED = "✓ matches the content shown";
const NOT_VERIFIED = "✕ Content could not be verified. Reload.";
const CHANGED = "The content changed after you opened it. Review it again.";
const CHANGED_IN_WINDOW = "The content changed. Review it again.";
const FAILED_NOTE =
  "A failed action is retried or discarded. To change it, discard it and ask the session for a new draft.";
const AUTO_CONFIRM = "This outlet sends without approval. Send now?";

function addStyles() {
  if (document.querySelector('link[href="/assets/approval.css"]')) return;
  document.head.append(
    h("link", { rel: "stylesheet", href: "/assets/approval.css" }),
  );
}

/**
 * A link for an `http(s)` URL, else the text alone.
 * @param {unknown} url
 * @param {string} [text]
 */
function safeLink(url, text) {
  const s = String(url ?? "");
  return /^https?:\/\//i.test(s)
    ? h(
        "a",
        { href: s, target: "_blank", rel: "noopener noreferrer" },
        text ?? s,
      )
    : h("span", {}, text ?? s);
}

/**
 * "you", "session 3W1Z6Y0D" or the credential.
 * @param {{ credential?: string, session?: string } | null | undefined} actor
 */
function actorText(actor) {
  if (actor?.session) return `session ${shortId(actor.session)}`;
  if (actor?.credential === "user") return "you";
  return String(actor?.credential ?? "someone");
}

/** Reports a failure as a toast (ux/README.md section 8). @param {unknown} err */
function report(err) {
  if (err instanceof NetworkError) return;
  if (!(err instanceof ApiError)) {
    showToast(String(err), { error: true });
    return;
  }
  if (err.status === 401) return;
  showToast(errorText(err, { retryAfter: err.retryAfter }), { error: true });
}

/**
 * A confirm dialog; resolves true when the user picks `ok`.
 * @param {string} title
 * @param {string} text
 * @param {string} ok
 * @returns {Promise<boolean>}
 */
function confirmDialog(title, text, ok) {
  return new Promise((resolve) => {
    let answer = false;
    const d = openDialog({
      title,
      content: [
        h("p", {}, text),
        h(
          "div",
          { class: "px-dialog-actions" },
          h("button", { type: "button", onclick: () => d.close() }, "Cancel"),
          h(
            "button",
            {
              type: "button",
              onclick: () => {
                answer = true;
                d.close();
              },
            },
            ok,
          ),
        ),
      ],
      onClose: () => resolve(answer),
    });
  });
}

/**
 * The content as numbered lines.
 * @param {string} text
 */
function exactBlock(text) {
  const lines = text.split("\n");
  return h(
    "pre",
    { class: "px-exact", "data-exact": "" },
    lines.flatMap((line, i) => [
      h(
        "span",
        { class: "px-ln", "data-line-number": "", "aria-hidden": "true" },
        String(i + 1),
      ),
      h("span", { "data-line": "" }, line),
      i < lines.length - 1 ? "\n" : null,
    ]),
  );
}

/**
 * The content as Markdown, as the Rendered mode shows it: string content is
 * one Markdown document; a JSON object shows each string field as Markdown
 * under its key and any other value as indented JSON. Raw HTML stays text.
 * @param {unknown} content
 * @param {string} [text] The exact text of `content`, cut when it is long.
 */
function renderedContent(content, text = exactText(content)) {
  if (typeof content === "string") return renderMarkdown(text);
  if (content && typeof content === "object" && !Array.isArray(content)) {
    return h(
      "dl",
      { class: "px-md" },
      Object.entries(content).flatMap(([k, v]) => [
        h("dt", { class: "px-muted" }, k),
        h(
          "dd",
          {},
          typeof v === "string"
            ? renderMarkdown(v)
            : h("pre", {}, h("code", {}, JSON.stringify(v, null, 2))),
        ),
      ]),
    );
  }
  return renderMarkdown(`\`\`\`\n${text}\n\`\`\``);
}

/**
 * Reads a target field back from its input.
 * @param {string} raw
 * @param {unknown} old The stored value.
 * @param {string | undefined} type The schema type.
 */
function fieldValue(raw, old, type) {
  if (type === "string" || typeof old === "string") return raw;
  if (type === undefined && old === undefined) return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/** @type {View} */
export const approvalView = {
  title: "Approval",
  overlay: (route) => !isWindow(route),
  mount(el, route, ctx) {
    addStyles();
    const id = route.param;
    const win = isWindow(route);
    const leaveWindow = win ? enterWindow() : null;
    let seenSubmitted = false;
    const body = h("div");
    el.append(
      h("section", { class: "px-action", "aria-label": "Approval" }, body),
    );
    let note = "";
    /** @type {string | null} */
    let message = null;
    /** The `content_sha256` whose long content the user loaded in full. */
    let loadedAll = "";
    /** @type {import("./api.js").Reply | null} */
    let last = null;
    /** The Content part's mode: Rendered, but Exact in the tray's window. */
    let contentMode = /** @type {"rendered" | "exact"} */ (
      win ? "exact" : "rendered"
    );

    /** Leaves the view after a decision: closes the window or the popup. */
    const leave = () => (win ? closeWindow() : ctx.closePopup());

    const refetch = () => screen.refetch();

    /**
     * Approve or Retry with the hash the page computed.
     * @param {"outbox.approve" | "outbox.retry"} command
     * @param {Loaded} d
     */
    async function send(command, d) {
      /** @type {Record<string, unknown>} */
      const args = { id: d.a.id, content_sha256: d.check.hash };
      if (command === "outbox.approve" && note.trim()) args.note = note.trim();
      try {
        await ctx.api.write(command, args);
        note = "";
        message = null;
        return leave();
      } catch (err) {
        if (
          err instanceof ApiError &&
          err.code === "conflict" &&
          err.details.current !== undefined
        ) {
          message = win ? CHANGED_IN_WINDOW : CHANGED;
        } else {
          report(err);
        }
      }
      await refetch();
    }
    const sendOnce = inFlight(send);

    /** @param {Loaded} d */
    async function submit(d) {
      if (
        currentMode(d.outlet, d.a.action) === "auto" &&
        !(await confirmDialog("Send without approval", AUTO_CONFIRM, "Send"))
      ) {
        return;
      }
      await ctx.run("outbox.submit", { id: d.a.id });
      await refetch();
    }

    /** @param {Loaded} d */
    function reject(d) {
      const text = /** @type {HTMLTextAreaElement} */ (
        h("textarea", {
          id: "px-reject-note",
          rows: 4,
          oninput: () => {
            ok.disabled = text.value.trim() === "";
          },
        })
      );
      const ok = /** @type {HTMLButtonElement} */ (
        h(
          "button",
          {
            type: "button",
            disabled: true,
            onclick: inFlight(async () => {
              const noteText = text.value.trim();
              if (!noteText) return;
              const done = await ctx.run("outbox.reject", {
                id: d.a.id,
                note: noteText,
              });
              if (done === undefined) return;
              dialog.close();
              return leave();
            }),
          },
          "Reject",
        )
      );
      const dialog = openDialog({
        title: "Reject this action",
        content: [
          h(
            "label",
            { for: "px-reject-note" },
            "Tell the drafting session why",
          ),
          text,
          h(
            "div",
            { class: "px-dialog-actions" },
            h(
              "button",
              { type: "button", onclick: () => dialog.close() },
              "Cancel",
            ),
            ok,
          ),
        ],
      });
    }

    /** @param {Loaded} d */
    function discard(d) {
      const reason = /** @type {HTMLInputElement} */ (
        h("input", { id: "px-discard-reason", type: "text" })
      );
      const dialog = openDialog({
        title: "Discard this action?",
        content: [
          h("label", { for: "px-discard-reason" }, "Reason (optional)"),
          reason,
          h(
            "div",
            { class: "px-dialog-actions" },
            h(
              "button",
              { type: "button", onclick: () => dialog.close() },
              "Cancel",
            ),
            h(
              "button",
              {
                type: "button",
                onclick: inFlight(async () => {
                  /** @type {Record<string, unknown>} */
                  const args = { id: d.a.id };
                  if (reason.value.trim()) args.reason = reason.value.trim();
                  const done = await ctx.run("outbox.discard", args);
                  if (done === undefined) return;
                  dialog.close();
                  if (!win) return ctx.closePopup();
                  await refetch();
                }),
              },
              "Discard",
            ),
          ),
        ],
      });
    }

    /** @param {Loaded} d */
    function edit(d) {
      const { a } = d;
      const auto = currentMode(d.outlet, a.action) === "auto";
      const props = d.entry?.target_schema?.properties ?? {};
      const keys = Object.keys(props);
      for (const k of Object.keys(a.target))
        if (!keys.includes(k)) keys.push(k);
      const json = typeof a.content !== "string";
      const summary = /** @type {HTMLInputElement} */ (
        h("input", { id: "px-edit-summary", type: "text", value: a.summary })
      );
      const fields = keys.map((k, i) => {
        const v = a.target[k];
        const input = /** @type {HTMLInputElement} */ (
          h("input", {
            id: `px-edit-target-${i}`,
            type: "text",
            value:
              v === undefined
                ? ""
                : typeof v === "string"
                  ? v
                  : JSON.stringify(v),
          })
        );
        return { k, input, label: h("label", { for: input.id }, k) };
      });
      const content = /** @type {HTMLTextAreaElement} */ (
        h("textarea", {
          id: "px-edit-content",
          rows: 12,
          class: "px-edit-content",
        })
      );
      content.value = exactText(a.content);
      const error = h("p", { class: "px-danger", "data-edit-error": "" });

      /** @param {boolean} andSubmit */
      async function save(andSubmit) {
        error.textContent = "";
        /** @type {unknown} */
        let newContent = content.value;
        if (json) {
          try {
            newContent = JSON.parse(content.value);
          } catch (err) {
            error.textContent = `Could not save: ${/** @type {Error} */ (err).message}`;
            return;
          }
        }
        /** @type {Record<string, unknown>} */
        const target = {};
        for (const f of fields) {
          if (f.input.value === "" && !Object.hasOwn(a.target, f.k)) continue;
          target[f.k] = fieldValue(
            f.input.value,
            a.target[f.k],
            props[f.k]?.type,
          );
        }
        if (
          andSubmit &&
          auto &&
          !(await confirmDialog("Send without approval", AUTO_CONFIRM, "Send"))
        ) {
          return;
        }
        const out = await saveEdit(
          {
            command: "outbox.edit",
            args: {
              id: a.id,
              target,
              content: newContent,
              summary: summary.value,
            },
            expectRev: a.rev,
            current: async () =>
              exactText(
                (await ctx.api.read("outbox.show", { id: a.id })).result
                  .content,
              ),
            what: `Action ${shortId(a.id)}`,
            job: a.job ?? undefined,
            yours: content.value,
          },
          (err) => {
            if (err instanceof ApiError && err.code === "invalid") {
              const reason = err.details.reason;
              error.textContent = `Could not save: ${typeof reason === "string" ? reason : err.message}`;
            } else {
              report(err);
            }
          },
        );
        if (out.status === "failed") return;
        if (out.status === "saved" && andSubmit) {
          await ctx.run("outbox.submit", { id: a.id });
        }
        dialog.close();
        await refetch();
      }
      const saveOnce = inFlight(save);

      const dialog = openDialog({
        title: `Edit ${shortId(a.id)} · ${a.integration} ${a.action}`,
        className: "px-edit-action",
        content: [
          ...(a.state === "submitted"
            ? [
                h(
                  "p",
                  { class: "px-warn" },
                  "This cancels the approval or review in progress.",
                ),
              ]
            : []),
          h("label", { for: summary.id }, "Summary"),
          summary,
          h(
            "fieldset",
            { class: "px-edit-target" },
            h("legend", {}, "Target"),
            fields.map((f) => h("div", {}, f.label, f.input)),
          ),
          h("label", { for: content.id }, "Content"),
          content,
          h(
            "p",
            { class: "px-muted" },
            "Saving returns the action to draft. Any approval or review starts again.",
          ),
          error,
          h(
            "div",
            { class: "px-dialog-actions" },
            h(
              "button",
              { type: "button", onclick: () => dialog.close() },
              "Cancel",
            ),
            h(
              "button",
              { type: "button", onclick: () => saveOnce(false) },
              "Save",
            ),
            h(
              "button",
              { type: "button", onclick: () => saveOnce(true) },
              auto ? "Save and send" : "Save and submit",
            ),
          ),
        ],
      });
    }

    /** @param {Loaded} d */
    function render(d) {
      const { outlet, entry, events, check } = d;
      const a = {
        ...d.a,
        target: d.a.target ?? {},
        content_sha256: d.a.content_sha256 ?? "",
      };
      const text = exactText(a.content);
      if (a.state === "submitted") seenSubmitted = true;
      if (win && text.length > LONG_CONTENT) {
        return [
          h(
            "div",
            { "data-approval": a.id, "data-action-state": a.state },
            h("h1", {}, a.summary),
            h("p", {}, `This action is ${TOO_LONG}`),
            h(
              "div",
              { class: "px-dialog-actions", "data-actions": "" },
              openInDashboardButton(route),
            ),
          ),
        ];
      }
      const partial =
        text.length > LONG_CONTENT && loadedAll !== a.content_sha256;
      const verified = check.ok && !partial;
      const mode = currentMode(outlet, a.action);
      const fixed = /** @type {Mode} */ (a.policy ?? mode ?? "ask");

      const flag = indicator(a, outlet?.reviewer ?? undefined);
      const indicatorPart =
        flag &&
        h(
          "p",
          { class: "px-flag-text", "data-indicator": "" },
          h("span", {}, flag),
          a.state === "submitted" &&
            a.awaiting === "reviewer" &&
            a.review_session && [
              " · ",
              h("a", { href: "#/sessions" }, shortId(a.review_session)),
            ],
          a.state === "failed" &&
            a.error?.reason === "outcome unknown" &&
            a.preview?.url && [" · ", safeLink(a.preview.url)],
        );

      const policyPart = h(
        "section",
        { class: "px-part", "data-policy": "" },
        h("h2", {}, "Policy"),
        h(
          "p",
          {},
          `Outlet ${a.integration} · action ${a.action} · mode ${fixed.toUpperCase()}: ${modeText(fixed, outlet?.reviewer)}.`,
        ),
        a.state === "submitted" &&
          a.policy &&
          mode &&
          stricter(mode, a.policy) !== a.policy &&
          h(
            "p",
            { class: "px-warn" },
            `The send policy changed since this was submitted: now ${mode}.`,
          ),
        a.state === "submitted" &&
          (a.auto_skipped ?? []).map((/** @type {any} */ r) =>
            h(
              "p",
              { "data-auto-skipped": r.rule ?? "" },
              `Not sent automatically: rule ${r.rule ?? "(unnamed)"}: ${r.reason}`,
            ),
          ),
        h(
          "p",
          {},
          a.chat_approval
            ? "Chat approval: on. The orchestrator may approve this from your words in chat."
            : "Chat approval: off",
        ),
      );

      const targetPart = h(
        "section",
        { class: "px-part" },
        h("h2", {}, "Target"),
        h(
          "dl",
          { class: "px-target" },
          targetRows(a.target, entry?.target_schema).map(([k, v]) =>
            h(
              "div",
              { "data-target-field": k },
              h("dt", {}, k),
              h(
                "dd",
                { "data-target-value": "" },
                k === "url" ? safeLink(v) : v,
              ),
            ),
          ),
        ),
      );

      /** The integration's preview in plain words, first after the header. */
      const summaryPart =
        a.preview &&
        h(
          "section",
          {
            class: "px-part px-preview",
            "data-preview": "",
            "aria-label": "Summary",
          },
          a.preview.title &&
            h(
              "p",
              { "data-preview-title": "" },
              h("strong", {}, String(a.preview.title)),
            ),
          a.preview.target_label &&
            h(
              "p",
              { "data-preview-label": "" },
              a.preview.url
                ? safeLink(a.preview.url, String(a.preview.target_label))
                : String(a.preview.target_label),
            ),
          (a.preview.lines ?? []).length > 0 &&
            h(
              "ul",
              { class: "px-preview-lines", "data-preview-lines": "" },
              a.preview.lines.map((/** @type {string} */ l) =>
                h("li", {}, String(l)),
              ),
            ),
          (a.preview.warnings ?? []).map((/** @type {string} */ w) =>
            h("p", { class: "px-warn" }, String(w)),
          ),
          a.preview.url &&
            !a.preview.target_label &&
            h("p", {}, safeLink(a.preview.url)),
        );

      const shown = partial ? text.slice(0, LONG_CONTENT) : text;
      const rendered = contentMode === "rendered";
      /** The integration's reading of what the action publishes (`preview.text`). */
      const published =
        typeof a.preview?.text === "string" && !partial ? a.preview.text : null;
      /** @param {"rendered" | "exact"} mode @param {string} label */
      const modeButton = (mode, label) =>
        h(
          "button",
          {
            type: "button",
            "data-content-mode": mode,
            "aria-pressed": String(contentMode === mode),
            onclick: () => {
              contentMode = mode;
              if (last) screen.apply(last);
            },
          },
          label,
        );
      const contentPart = h(
        "section",
        { class: "px-part" },
        h(
          "h2",
          {},
          "Content ",
          modeButton("rendered", "Rendered"),
          " ",
          modeButton("exact", "Exact"),
        ),
        partial &&
          h(
            "button",
            {
              type: "button",
              onclick: () => {
                loadedAll = a.content_sha256;
                if (last) screen.apply(last);
              },
            },
            `Load all ${text.length} characters`,
          ),
        rendered && published !== null
          ? h(
              "div",
              {
                class: "px-rendered",
                "data-rendered": "",
                "data-published": "",
              },
              h(
                "p",
                { class: "px-muted" },
                `As ${a.integration} will show it, from the integration's preview. Exact shows the stored content.`,
              ),
              renderMarkdown(published),
            )
          : rendered
            ? h(
                "div",
                { class: "px-rendered", "data-rendered": "" },
                renderedContent(partial ? shown : a.content, shown),
              )
            : h("div", { class: "px-exact-scroll" }, exactBlock(shown)),
      );

      const hashLine = h(
        "p",
        { class: "px-hash-line" },
        "SHA-256 ",
        h(
          "code",
          { "data-hash": "", title: a.content_sha256 },
          shortHash(a.content_sha256),
        ),
        " ",
        h(
          "span",
          {
            "data-hash-status": "",
            class: check.ok ? "px-ok" : "px-danger",
          },
          !check.ok ? NOT_VERIFIED : verified ? VERIFIED : "",
        ),
        " ",
        h(
          "button",
          {
            type: "button",
            onclick: () => {
              void navigator.clipboard
                ?.writeText(a.content_sha256)
                .catch(() => {});
            },
          },
          "Copy",
        ),
      );

      /** @type {(Node | string | false | null)[]} */
      const buttons = buttonsFor(a.state)
        .filter((b) => !win || b === "approve" || b === "reject")
        .map((b) => {
          switch (b) {
            case "approve":
              return h(
                "button",
                {
                  type: "button",
                  class: "px-primary",
                  disabled: !verified,
                  onclick: () => verified && sendOnce("outbox.approve", d),
                },
                "Approve and send",
              );
            case "retry":
              return h(
                "button",
                {
                  type: "button",
                  class: "px-primary",
                  disabled: !verified,
                  onclick: () => verified && sendOnce("outbox.retry", d),
                },
                "Retry",
              );
            case "submit":
              return h(
                "button",
                { type: "button", onclick: inFlight(() => submit(d)) },
                "Submit",
              );
            case "reject":
              return h(
                "button",
                { type: "button", onclick: () => reject(d) },
                "Reject",
              );
            case "edit":
              return h(
                "button",
                { type: "button", onclick: () => edit(d) },
                "Edit",
              );
            case "discard":
              return h(
                "button",
                { type: "button", onclick: () => discard(d) },
                "Discard",
              );
            case "open":
              return a.result?.url
                ? safeLink(a.result.url, "Open result")
                : null;
            default:
              return null;
          }
        });

      const stateNote = h(
        "p",
        { "data-window-note": "" },
        seenSubmitted
          ? CHANGED_ELSEWHERE
          : a.state === "failed"
            ? String(a.error?.reason ?? "The action failed.")
            : `This action is ${a.state}.`,
      );

      const noteInput =
        a.state === "submitted" &&
        h(
          "label",
          { class: "px-note" },
          "Note (optional) ",
          h("input", {
            type: "text",
            value: note,
            oninput: (/** @type {Event} */ e) => {
              note = /** @type {HTMLInputElement} */ (e.target).value;
            },
          }),
        );

      const approval = a.approval;
      const record =
        approval &&
        approval.via !== "auto" &&
        (a.state === "sent" || a.state === "sending") &&
        h(
          "section",
          { class: "px-part", "data-approval-record": "" },
          h("h2", {}, "Approval"),
          approval.via === "chat"
            ? [
                h(
                  "p",
                  {},
                  `Approved via chat. Words relayed by session ${shortId(approval.session ?? "")}:`,
                ),
                h("blockquote", { class: "px-quote" }, approval.words ?? ""),
                h(
                  "p",
                  { class: "px-warn" },
                  "These words were reported by an agent; Plexus did not see you type them.",
                ),
              ]
            : h(
                "p",
                {},
                `Approved by ${approval.by === "user" ? "you" : `reviewer ${approval.reviewer ?? ""}`} via ${approval.via} · ${clockText(approval.at)}`,
              ),
          approval.note && h("p", {}, `Note: ${approval.note}`),
        );

      const history = h(
        "section",
        { class: "px-part" },
        h("h2", {}, "History"),
        events.length
          ? h(
              "ol",
              { class: "px-history" },
              events.map((e) =>
                h(
                  "li",
                  {},
                  `${clockText(e.ts)} ${e.data.from ?? ""} → ${e.data.to} · ${actorText(e.actor)}`,
                  e.data.error && ` · ${e.data.error.code ?? e.data.error}`,
                  e.data.url && [" · ", safeLink(e.data.url)],
                ),
              ),
            )
          : h("p", { class: "px-muted" }, "No history yet."),
      );

      return [
        h(
          "div",
          { "data-approval": a.id, "data-action-state": a.state },
          h(
            "header",
            { class: "px-action-head" },
            h("h1", { id: win ? undefined : "px-popup-title" }, a.summary),
            h(
              "p",
              { class: "px-muted" },
              [
                shortId(a.id),
                `${a.integration} ${a.action}`,
                a.state,
                a.job && `job ${a.job}`,
                `drafted by ${actorText(a.drafted_by)}`,
              ]
                .filter(Boolean)
                .join(" · "),
            ),
          ),
          message &&
            h("p", { class: "px-warn", "data-approval-message": "" }, message),
          summaryPart,
          indicatorPart,
          policyPart,
          targetPart,
          contentPart,
          h(
            "section",
            { class: "px-part" },
            hashLine,
            noteInput,
            win && a.state !== "submitted" && stateNote,
            a.state === "failed" &&
              !win &&
              h("p", { class: "px-muted" }, FAILED_NOTE),
            h(
              "div",
              { class: "px-dialog-actions", "data-actions": "" },
              win && openInDashboardButton(route),
              win ? [...buttons].reverse() : buttons,
            ),
          ),
          record,
          history,
        ),
      ];
    }

    const screen = ctx.screen({
      container: body,
      load: async () => {
        const reply = await ctx.api.read("outbox.show", { id });
        const a = reply.result;
        const [outlet, entry, events, check] = await Promise.all([
          ctx.api
            .read("policy.show", { outlet: a.integration })
            .then(
              (r) =>
                r.result.outlets.find(
                  (/** @type {OutletPolicy} */ o) => o.outlet === a.integration,
                ) ?? null,
            )
            .catch(() => null),
          ctx.api
            .read("outbox.catalog", { integration: a.integration })
            .then(
              (r) =>
                r.result.actions.find(
                  (/** @type {any} */ x) => x.action === a.action,
                ) ?? null,
            )
            .catch(() => null),
          ctx.api
            .read("event.list", {
              type: "action.state",
              ...(a.job ? { job: a.job } : {}),
              limit: 500,
            })
            .then((r) =>
              r.result.items.filter(
                (/** @type {any} */ e) => e.data?.action_id === a.id,
              ),
            )
            .catch(() => []),
          verifyAction(a).catch(() => ({ ok: false, hash: "" })),
        ]);
        last = {
          result: /** @type {Loaded} */ ({ a, outlet, entry, events, check }),
          rev: reply.rev,
        };
        return last;
      },
      render,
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
        if (events.some((e) => e.type === "action.state"))
          void screen.refetch();
      },
      unmount: () => leaveWindow?.(),
    };
  },
};

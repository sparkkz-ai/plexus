// Config proposals (ux/proposals.md): the list in Settings > Config
// proposals with the `proposals.custom` select, the proposal view at
// `#/proposal/<id>` with its diffs, Apply and Reject, and the preview of a
// `config.applyProposal` command link.

import { ApiError } from "./api.js";
import { shortHash } from "./approval-data.js";
import { renderMarkdown } from "./chat/markdown.js";
import { registerCommandPreview } from "./cmd.js";
import { openDialog } from "./dialog.js";
import { h, shortId } from "./dom.js";
import { errorText } from "./errors.js";
import {
  AUTO_TEXT,
  conflictMessage,
  diffRows,
  EMPTY_PROPOSED,
  fileSummary,
  gitCommands,
  isMarkdown,
  isProtected,
  orderFiles,
  PROTECTED_NOTES,
  proposedPath,
  proposedText,
  sortProposals,
  splitFrontMatter,
  tierBadge,
  tierLine,
} from "./proposals-data.js";
import { tabBar } from "./tabs.js";
import { clockText, timeText } from "./time.js";
import {
  closeWindow,
  enterWindow,
  isWindow,
  openInDashboardButton,
  TOO_LONG,
} from "./window-mode.js";

/**
 * @typedef {import("./proposals-data.js").Proposal} Proposal
 * @typedef {import("./proposals-data.js").ProposalFile} ProposalFile
 * @typedef {import("./views.js").ViewContext} ViewContext
 * @typedef {"rendered" | "changes"} ProposalTab
 */

const ALL_STATES = ["proposed", "applied", "rejected"];
const LIST = "#/settings/proposals";
const LONG_DIFFS = 200000;

function addStyles() {
  if (document.querySelector('link[href="/assets/proposals.css"]')) return;
  document.head.append(
    h("link", { rel: "stylesheet", href: "/assets/proposals.css" }),
  );
}

/**
 * A modal with Cancel and one confirming button; resolves true on confirm.
 * @param {string} title
 * @param {(Node | string)[]} content
 * @param {string} okLabel
 * @returns {Promise<boolean>}
 */
function confirmDialog(title, content, okLabel) {
  return new Promise((resolve) => {
    let ok = false;
    const dialog = openDialog({
      title,
      content: [
        ...content,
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
              onclick: () => {
                ok = true;
                dialog.close();
              },
            },
            okLabel,
          ),
        ),
      ],
      onClose: () => resolve(ok),
    });
  });
}

/** @param {string} value */
function copyButton(value) {
  return h(
    "button",
    {
      type: "button",
      onclick: () => {
        void navigator.clipboard?.writeText(value).catch(() => {});
      },
    },
    "Copy",
  );
}

/** @param {Proposal} p */
const badge = (p) => {
  const text = tierBadge(p);
  return h("span", { class: `px-badge px-tier-${text.toLowerCase()}` }, text);
};

/** @param {number} n */
const filesText = (n) => (n === 1 ? "1 file" : `${n} files`);

/** @param {Proposal} p */
function sessionLink(p) {
  const session = p.proposed_by.session;
  return session
    ? ["session ", h("a", { href: "#/sessions" }, shortId(session))]
    : [p.proposed_by.credential];
}

/** @param {Proposal} p */
function decisionText(p) {
  if (!p.decision) return null;
  const by = p.decision.by === "policy" ? "policy" : "you";
  return `${p.state} by ${by}`;
}

/** @type {import("./settings.js").SettingsTab} */
export const proposalsTab = {
  title: "Config proposals",
  mount(el, ctx) {
    addStyles();
    let tab = "proposed";
    let mode = "ask";
    const select = /** @type {HTMLSelectElement} */ (
      h(
        "select",
        {
          id: "px-proposals-custom",
          "data-px-write": true,
          onchange: () => void choose(),
        },
        h("option", { value: "ask" }, "ask"),
        h("option", { value: "auto" }, "auto"),
      )
    );
    const notice = h("p", { class: "px-warn-text", hidden: true }, AUTO_TEXT);
    const body = h("div");
    const tabs = tabBar(
      [
        ["proposed", "Proposed"],
        ["applied", "Applied"],
        ["rejected", "Rejected"],
      ],
      (key) => {
        tab = key;
        void screen.refetch(true);
      },
    );
    el.append(
      h(
        "div",
        { class: "px-proposals-mode" },
        h("label", { for: "px-proposals-custom" }, "Custom proposals"),
        " ",
        select,
      ),
      notice,
      tabs.el,
      body,
    );

    /** @param {string} value */
    function setMode(value) {
      mode = value;
      select.value = value;
      notice.hidden = value !== "auto";
    }

    async function choose() {
      const value = select.value;
      if (
        value === "auto" &&
        !(await confirmDialog(
          "Apply custom proposals automatically?",
          [h("p", {}, AUTO_TEXT)],
          "Confirm",
        ))
      ) {
        select.value = mode;
        return;
      }
      const done = await ctx.run("config.set", {
        key: "proposals.custom",
        value,
      });
      setMode(done === undefined ? mode : value);
    }

    /** @param {Proposal} p */
    function row(p) {
      const decided = decisionText(p);
      return h(
        "div",
        { class: "px-row", "data-proposal-row": p.id },
        h(
          "div",
          { class: "px-row-line" },
          h("code", {}, p.name),
          h("span", { class: "px-row-title" }, p.reason),
          badge(p),
          h("span", {}, filesText(p.files.length)),
        ),
        h(
          "div",
          { class: "px-row-line px-muted" },
          h("span", {}, `job ${p.job}`),
          p.run !== null && h("span", {}, `run ${p.run}`),
          decided
            ? h("span", {}, decided)
            : h("span", {}, "proposed by ", ...sessionLink(p)),
          p.commit &&
            h("span", {}, "commit ", h("code", {}, p.commit.slice(0, 7))),
          h(
            "time",
            { datetime: p.created, title: p.created },
            timeText(p.created),
          ),
          h(
            "span",
            { class: "px-row-actions" },
            h(
              "a",
              {
                href:
                  p.state === "proposed"
                    ? `#/approvals/proposal:${p.id}`
                    : `#/proposal/${p.id}`,
                class: "px-button",
              },
              p.state === "proposed" ? "Review" : "View",
            ),
          ),
        ),
      );
    }

    const screen = ctx.screen({
      container: body,
      load: () =>
        ctx.api.read("config.listProposals", { state: [tab], limit: 500 }),
      render(result) {
        const items = sortProposals(
          /** @type {Proposal[]} */ (result.items),
          tab,
        );
        if (tab === "proposed") tabs.count("proposed", items.length);
        return items.length
          ? [h("div", { class: "px-rows" }, items.map(row))]
          : [
              h(
                "p",
                { class: "px-empty" },
                tab === "proposed" ? EMPTY_PROPOSED : `No ${tab} proposals.`,
              ),
            ];
      },
    });
    void ctx.api
      .read("config.show", { key: "proposals.custom" })
      .then((r) => setMode(r.result.values["proposals.custom"]?.value ?? "ask"))
      .catch(() => {});
    void screen.refetch();
    return {
      refetch: () => void screen.refetch(),
      events(events) {
        if (events.some((e) => e.type === "proposal.state")) {
          void screen.refetch();
        }
      },
    };
  },
};

/**
 * The diff of one file as text rows, wrapped.
 * @param {ProposalFile} f
 */
function diffBlock(f) {
  return h(
    "div",
    { class: "px-diff", "data-diff": "" },
    diffRows(f.diff).map((r) =>
      h(
        "div",
        { class: `px-diff-line px-diff-${r.kind}`, "data-diff-line": "" },
        h("span", { class: "px-diff-no" }, r.no ?? ""),
        h("span", { class: "px-diff-marker" }, r.marker),
        h("span", { class: "px-diff-text" }, r.text),
      ),
    ),
  );
}

/**
 * One part of the proposed file as it will read: Markdown rendered, with its
 * front matter as text; any other file as wrapped text.
 * @param {string} path @param {string} text
 */
function renderedPart(path, text) {
  if (!isMarkdown(path)) return h("pre", { class: "px-proposed-text" }, text);
  const { front, body } = splitFrontMatter(text);
  return h(
    "div",
    {},
    front !== null && h("pre", { class: "px-proposed-text" }, front),
    renderMarkdown(body),
  );
}

/**
 * The proposed file as it will read; for a changed file, only the parts
 * its diff shows.
 * @param {ProposalFile} f
 */
function renderedBlock(f) {
  const { parts, whole } = proposedText(f.diff);
  return h(
    "div",
    { class: "px-proposed", "data-proposed": "" },
    !whole &&
      h(
        "p",
        { class: "px-muted" },
        "Only the changed parts, with three lines around each. Open the proposed file to read it whole.",
      ),
    parts.flatMap((part, i) => [
      i > 0 && h("p", { class: "px-muted", "aria-hidden": "true" }, "…"),
      renderedPart(f.path, part),
    ]),
  );
}

/**
 * A file block: heading, protected note, links, and the proposed file as it
 * will read (Rendered) or the diff as text (Changes).
 * @param {Proposal} p
 * @param {ProposalFile} f
 * @param {ViewContext} ctx
 * @param {ProposalTab} tab
 */
function fileBlock(p, f, ctx, tab) {
  const prot = isProtected(f.path);
  /** @param {string} label @param {Record<string, string>} args */
  const open = (label, args) =>
    h(
      "button",
      {
        type: "button",
        class: "px-link",
        onclick: () => void ctx.run("file.open", args),
      },
      label,
    );
  return h(
    "section",
    { class: "px-file", "data-file": f.path, "aria-label": f.path },
    h(
      "h2",
      { class: "px-file-head" },
      h("code", {}, f.path),
      h(
        "span",
        { class: "px-muted" },
        prot ? `${f.change} · protected` : f.change,
      ),
    ),
    prot && h("p", { class: "px-warn-text" }, PROTECTED_NOTES[f.path]),
    h(
      "p",
      {},
      f.change !== "add" &&
        open("Open current file ↗", { path: f.path, folder: "config" }),
      " ",
      f.change !== "delete" &&
        open("Open proposed file ↗", { path: proposedPath(p, f.path) }),
    ),
    tab === "rendered" && f.change !== "delete"
      ? renderedBlock(f)
      : diffBlock(f),
  );
}

/**
 * The header and the file blocks of a proposal, shared by the view and the
 * command link preview. With `onTab`, Rendered and Changes tabs switch the
 * file blocks between the proposed text and the diff.
 * @param {Proposal} p
 * @param {ViewContext} ctx
 * @param {{ popup?: boolean, tab?: ProposalTab, onTab?: (tab: ProposalTab) => void }} [o]
 *   `popup`: the heading titles the popup.
 */
function proposalParts(p, ctx, o = {}) {
  const tab = o.tab ?? "changes";
  const meta = [
    p.name,
    p.state,
    tierBadge(p),
    `job ${p.job}`,
    p.run !== null ? `run ${p.run}` : null,
  ].filter(Boolean);
  const files = orderFiles(p.files);
  /** @param {ProposalTab} key @param {string} label */
  const tabButton = (key, label) =>
    h(
      "button",
      {
        type: "button",
        role: "tab",
        "data-proposal-tab": key,
        "aria-selected": String(tab === key),
        onclick: () => {
          if (key !== tab) o.onTab?.(key);
        },
      },
      label,
    );
  return [
    h("h1", { id: o.popup ? "px-popup-title" : undefined }, p.reason),
    h("p", { class: "px-muted" }, meta.join(" · "), " · ", ...sessionLink(p)),
    h(
      "p",
      { class: p.tier === "protected" ? "px-warn-text" : "" },
      tierLine(p),
    ),
    h(
      "ul",
      { class: "px-proposal-summary", "data-proposal-summary": "" },
      files.map((f) => h("li", {}, fileSummary(f))),
    ),
    o.onTab &&
      h(
        "div",
        { class: "px-list-tabs", role: "tablist", "aria-label": "Show" },
        tabButton("rendered", "Rendered"),
        tabButton("changes", "Changes"),
      ),
    ...files.map((f) => fileBlock(p, f, ctx, tab)),
    h(
      "p",
      { class: "px-hash" },
      "SHA-256 ",
      h("code", { title: p.sha256 }, shortHash(p.sha256)),
      " covers every proposed file ",
      copyButton(p.sha256),
    ),
  ].filter(Boolean);
}

/**
 * Reads one proposal in any state; `not_found` when there is none.
 * @param {ViewContext} ctx
 * @param {string} id
 */
async function readProposal(ctx, id) {
  const reply = await ctx.api.read("config.listProposals", {
    id,
    state: ALL_STATES,
  });
  const p = /** @type {Proposal | undefined} */ (reply.result.items[0]);
  if (!p) {
    throw new ApiError({ code: "not_found", message: "No such proposal" }, 404);
  }
  return { p, rev: reply.rev };
}

/** Whether the diffs are too long to review in a window. @param {Proposal} p */
const tooLong = (p) =>
  p.files.reduce((n, f) => n + (f.diff?.length ?? 0), 0) > LONG_DIFFS;

/** @type {import("./views.js").View} */
export const proposalView = {
  title: "Config proposal",
  overlay: (route) => !isWindow(route),
  mount(el, route, ctx) {
    addStyles();
    const win = isWindow(route);
    const leaveWindow = win ? enterWindow() : null;
    /** Leaves the view after a decision: closes the window or the popup. */
    const leave = () => (win ? closeWindow() : ctx.closePopup());
    const body = h("div");
    const message = h("div", { role: "alert", class: "px-proposal-message" });
    /** @type {ProposalTab} */
    let tab = "rendered";
    /** @type {import("./api.js").Reply | null} */
    let last = null;
    el.append(
      h(
        "section",
        {
          class: "px-proposal",
          "aria-label": "Config proposal",
          "data-proposal": route.param,
        },
        body,
      ),
    );

    /** @param {Proposal} p */
    async function apply(p) {
      if (p.tier === "protected") {
        const lines = orderFiles(p.files).map((f) =>
          h(
            "li",
            {},
            h("code", {}, f.path),
            isProtected(f.path) ? `: ${PROTECTED_NOTES[f.path]}` : "",
          ),
        );
        const ok = await confirmDialog(
          "Apply this proposal?",
          [h("p", {}, tierLine(p)), h("ul", {}, lines)],
          "Apply",
        );
        if (!ok) return;
      }
      message.replaceChildren();
      try {
        await ctx.api.write("config.applyProposal", {
          id: p.id,
          confirm: p.sha256,
        });
      } catch (err) {
        if (!(err instanceof ApiError) || err.status === 401) return;
        if (err.code === "conflict") {
          const shown = conflictMessage(err.details);
          message.replaceChildren(h("p", {}, shown.text));
          if (shown.reload) void screen.refetch();
        } else {
          message.replaceChildren(h("p", {}, errorText(err)));
        }
        return;
      }
      return leave();
    }

    /** @param {Proposal} p */
    function reject(p) {
      const text = /** @type {HTMLTextAreaElement} */ (
        h("textarea", {
          id: "px-proposal-note",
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
            onclick: async () => {
              const note = text.value.trim();
              if (!note) return;
              ok.disabled = true;
              const done = await ctx.run("config.rejectProposal", {
                id: p.id,
                note,
              });
              ok.disabled = false;
              if (done === undefined) return;
              dialog.close();
              return leave();
            },
          },
          "Reject",
        )
      );
      const dialog = openDialog({
        title: "Reject this proposal",
        content: [
          h(
            "label",
            { for: "px-proposal-note" },
            "Tell the proposing session why",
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

    /** @param {Proposal} p */
    function decision(p) {
      if (p.state === "proposed" && win && tooLong(p)) {
        return [
          h("p", {}, `This proposal is ${TOO_LONG}`),
          h(
            "div",
            { class: "px-dialog-actions px-proposal-actions" },
            openInDashboardButton(route),
          ),
        ];
      }
      if (p.state === "proposed") {
        const applyButton = h(
          "button",
          {
            type: "button",
            "data-px-write": true,
            onclick: () => void apply(p),
          },
          "Apply",
        );
        const rejectButton = h(
          "button",
          {
            type: "button",
            "data-px-write": true,
            onclick: () => reject(p),
          },
          "Reject…",
        );
        // Tab order in the tray window: Open in dashboard, Reject, Apply.
        return [
          h(
            "div",
            { class: "px-dialog-actions px-proposal-actions" },
            win
              ? [openInDashboardButton(route), rejectButton, applyButton]
              : [applyButton, rejectButton],
          ),
        ];
      }
      const d = p.decision;
      /** @type {Node[]} */
      const parts = [
        h(
          "p",
          {},
          decisionText(p) ?? p.state,
          d ? ` at ${clockText(d.at)}` : "",
          p.commit ? [" · commit ", h("code", {}, p.commit)] : [],
        ),
      ];
      if (d?.note) parts.push(h("p", {}, `Note: ${d.note}`));
      if (win) parts.push(openInDashboardButton(route));
      if (p.state === "applied" && d?.by === "policy" && p.commit) {
        const [show, revert] = gitCommands(p.commit);
        parts.push(
          h("p", {}, "Applied automatically."),
          h(
            "p",
            {},
            "To review it, run ",
            h("code", {}, show),
            " in the config folder. ",
            copyButton(show),
          ),
          h(
            "p",
            {},
            "To undo it, run ",
            h("code", {}, revert),
            ". ",
            copyButton(revert),
          ),
        );
      }
      return parts;
    }

    const screen = ctx.screen({
      container: body,
      skeletonRows: 3,
      load: async () => {
        const { p, rev } = await readProposal(ctx, route.param);
        const events = await ctx.api
          .read("event.list", {
            type: "proposal.state",
            job: p.job,
            limit: 500,
          })
          .then((r) =>
            r.result.items
              .filter((/** @type {any} */ e) => e.data?.proposal_id === p.id)
              .sort(
                (/** @type {any} */ a, /** @type {any} */ b) => a.rev - b.rev,
              ),
          )
          .catch(() => []);
        last = { result: { p, events }, rev };
        return last;
      },
      render: ({ p, events }) => [
        ...(win && tooLong(p)
          ? [h("h1", {}, p.reason)]
          : proposalParts(p, ctx, {
              popup: !win,
              tab,
              onTab: (next) => {
                tab = next;
                if (last) screen.apply(last);
              },
            })),
        message,
        ...decision(p),
        h("h2", {}, "History"),
        h(
          "ul",
          { class: "px-history" },
          events.map((/** @type {any} */ e) =>
            h(
              "li",
              {},
              h("time", { datetime: e.ts, title: e.ts }, clockText(e.ts)),
              " ",
              e.data.from === null
                ? ["proposed by ", ...sessionLink(p)]
                : `${e.data.from} → ${e.data.to}`,
            ),
          ),
        ),
      ],
      failed: (err) =>
        err.code === "not_found"
          ? [
              h("p", {}, "Not found"),
              h("a", { href: LIST }, "Back to Config proposals"),
            ]
          : null,
    });
    void screen.refetch();
    return {
      refetch: () => void screen.refetch(),
      events(events) {
        if (events.some((e) => e.type === "proposal.state")) {
          void screen.refetch();
        }
      },
      unmount: () => leaveWindow?.(),
    };
  },
};

// A `config.applyProposal` link shows the proposal; its hash fills `confirm`.
registerCommandPreview("config.applyProposal", (el, _fields, controls, ctx) => {
  const id = controls.get("id");
  const confirmField = controls.get("confirm");
  if (!id || !confirmField) return;
  addStyles();
  confirmField.setAttribute("readonly", "");
  const message = h("div", { role: "alert" });
  const box = h("div", { class: "px-proposal" });
  async function show() {
    box.replaceChildren();
    message.replaceChildren();
    if (!confirmField || !id) return;
    confirmField.value = "";
    if (id.value.trim() === "") return;
    try {
      const { p } = await readProposal(ctx, id.value.trim());
      box.replaceChildren(...proposalParts(p, ctx));
      confirmField.value = p.sha256;
    } catch (err) {
      if (err instanceof ApiError && err.status !== 401) {
        message.replaceChildren(h("p", {}, errorText(err)));
      }
    }
  }
  id.addEventListener("change", () => void show());
  el.append(box, message);
  void show();
});

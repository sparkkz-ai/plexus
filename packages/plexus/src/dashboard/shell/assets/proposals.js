// The preview of a `config.applyProposal` command link. A proposal itself
// opens on the approval screen, and Settings > Config proposals lists them.

import { ApiError } from "./api.js";
import { shortHash } from "./approval-data.js";
import { registerCommandPreview } from "./cmd.js";
import { h, shortId } from "./dom.js";
import { errorText } from "./errors.js";
import {
  diffRows,
  fileSummary,
  isProtected,
  orderFiles,
  PROTECTED_NOTES,
  proposedPath,
  tierBadge,
  tierLine,
} from "./proposals-data.js";

/**
 * @typedef {import("./proposals-data.js").Proposal} Proposal
 * @typedef {import("./proposals-data.js").ProposalFile} ProposalFile
 * @typedef {import("./views.js").ViewContext} ViewContext
 */

const ALL_STATES = ["proposed", "applied", "rejected"];

function addStyles() {
  if (document.querySelector('link[href="/assets/proposals.css"]')) return;
  document.head.append(
    h("link", { rel: "stylesheet", href: "/assets/proposals.css" }),
  );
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
function sessionLink(p) {
  const session = p.proposed_by.session;
  return session
    ? ["session ", h("a", { href: "#/sessions" }, shortId(session))]
    : [p.proposed_by.credential];
}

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
 * A file block: heading, protected note, links, and the diff as text.
 * @param {Proposal} p
 * @param {ProposalFile} f
 * @param {ViewContext} ctx
 */
function fileBlock(p, f, ctx) {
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
    diffBlock(f),
  );
}

/**
 * The header and the diffs of a proposal, for the command link preview.
 * @param {Proposal} p
 * @param {ViewContext} ctx
 */
function proposalParts(p, ctx) {
  const meta = [
    p.name,
    p.state,
    tierBadge(p),
    `job ${p.job}`,
    p.run !== null ? `run ${p.run}` : null,
  ].filter(Boolean);
  const files = orderFiles(p.files);
  return [
    h("h1", {}, p.reason),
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
    ...files.map((f) => fileBlock(p, f, ctx)),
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

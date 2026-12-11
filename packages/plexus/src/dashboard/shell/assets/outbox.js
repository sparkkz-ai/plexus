// The Outbox history (ux/inbox-outbox.md section 2): the list at `#/outbox` with its
// Open, Sent and Closed tabs. Each row links to the approval view
// (`#/action/<id>`), which the approval item builds.

import { h, shortId } from "./dom.js";
import { tabBar } from "./tabs.js";
import { clockText, timeText } from "./time.js";

/**
 * @typedef {import("./views.js").View} View
 *
 * @typedef {object} Action
 * @property {string} id
 * @property {string | null} job
 * @property {string} integration
 * @property {string} action
 * @property {Record<string, unknown>} target
 * @property {string} summary
 * @property {string} state
 * @property {string | null} policy
 * @property {{ target_label?: string } | null} preview
 * @property {"user" | "reviewer" | null} awaiting
 * @property {{ by: string, note: string } | null} rejection
 * @property {{ code: string, reason: string } | null} error
 * @property {{ via: string, rule?: string | null } | null} [approval]
 * @property {string} updated
 */

/** The `state` argument of each tab. */
export const GROUPS = Object.freeze({
  open: ["submitted", "sending", "failed", "rejected"],
  sent: ["sent"],
  closed: ["discarded"],
});

/** @param {Pick<Action, "state" | "awaiting">} a */
export function needsYou(a) {
  return a.state === "submitted" && a.awaiting === "user";
}

/**
 * Needs-you rows first, then `updated` descending.
 * @template {Pick<Action, "state" | "awaiting" | "updated">} T
 * @param {T[]} items
 */
export function sortOutbox(items) {
  return [...items].sort(
    (a, b) =>
      Number(needsYou(b)) - Number(needsYou(a)) ||
      Date.parse(b.updated) - Date.parse(a.updated),
  );
}

/**
 * The section 3.4 indicator for a row, or null when there is none.
 * @param {Action} a
 * @param {string} [reviewer] The outlet's reviewer name.
 * @returns {string | null}
 */
export function indicator(a, reviewer) {
  if (a.state === "submitted" && a.awaiting === "user") {
    return a.policy === "review"
      ? "⚑ The reviewer did not decide: you decide"
      : "⚑ Needs you";
  }
  if (a.state === "submitted" && a.awaiting === "reviewer") {
    return `◔ In review by ${reviewer ?? "the reviewer"} since ${clockText(a.updated)}`;
  }
  if (a.state === "rejected" && a.rejection) {
    const by = a.rejection.by === "user" ? "you" : a.rejection.by;
    return `✕ Rejected by ${by}: ${a.rejection.note}`;
  }
  if (a.state === "sending") return "◌ Sending…";
  if (a.state === "failed" && a.error) {
    return `✕ ${a.error.code}: ${a.error.reason}`;
  }
  if (a.state === "sent" && a.approval?.via === "auto") {
    return a.approval.rule
      ? `Sent without approval (auto: ${a.approval.rule})`
      : "Sent without approval (auto)";
  }
  return null;
}

/**
 * `preview.target_label`, else the target fields joined by spaces.
 * @param {Pick<Action, "preview" | "target">} a
 */
export function targetText(a) {
  if (a.preview?.target_label) return a.preview.target_label;
  return Object.values(a.target ?? {})
    .filter((v) => v !== null && v !== undefined && typeof v !== "object")
    .join(" ");
}

const EMPTY = /** @type {Record<string, string>} */ ({
  open: "No outward actions waiting.",
  sent: "No sent actions.",
  closed: "No closed actions.",
});

/** @type {View} */
export const outboxView = {
  title: "Outbox history",
  mount(el, _route, ctx) {
    /** @type {keyof typeof GROUPS} */
    let group = "open";
    /** @type {Map<string, string>} outlet -> reviewer */
    const reviewers = new Map();
    let policyRead = false;
    const body = h("div");
    const tabs = tabBar(
      [
        ["open", "Open"],
        ["sent", "Sent"],
        ["closed", "Closed"],
      ],
      (key) => {
        group = /** @type {keyof typeof GROUPS} */ (key);
        void screen.refetch(true);
      },
    );
    el.append(
      h(
        "section",
        { class: "px-list", "aria-label": "Outbox history" },
        h(
          "div",
          { class: "px-list-head" },
          h("h1", {}, "Outbox history"),
          tabs.el,
        ),
        body,
      ),
    );

    /** @param {Action} a */
    function row(a) {
      const flag = indicator(a, reviewers.get(a.integration));
      return h(
        "div",
        { class: "px-row", "data-action-row": a.id },
        h(
          "div",
          { class: "px-row-line" },
          h("code", {}, shortId(a.id)),
          h("span", { class: "px-source" }, `${a.integration} ${a.action}`),
          h("span", { class: "px-row-title" }, a.summary),
        ),
        h(
          "div",
          { class: "px-row-line px-muted" },
          h("span", {}, targetText(a)),
          a.job && h("a", { href: `#/card/job:${a.job}` }, a.job),
          h("span", {}, a.policy ? `${a.state} · ${a.policy}` : a.state),
        ),
        h(
          "div",
          { class: "px-row-line" },
          flag &&
            h(
              "span",
              {
                class: needsYou(a)
                  ? "px-flag-text px-needs-you"
                  : "px-flag-text",
              },
              flag,
            ),
          h(
            "time",
            { datetime: a.updated, title: a.updated, class: "px-muted" },
            timeText(a.updated),
          ),
          h(
            "span",
            { class: "px-row-actions" },
            h("a", { href: `#/action/${a.id}`, class: "px-button" }, "Review"),
          ),
        ),
      );
    }

    const screen = ctx.screen({
      container: body,
      load: async () => {
        const reply = await ctx.api.read("outbox.list", {
          state: [...GROUPS[group]],
          limit: 500,
        });
        const inReview = reply.result.items.some(
          (/** @type {Action} */ a) => a.awaiting === "reviewer",
        );
        if (inReview && !policyRead) {
          policyRead = true;
          await ctx.api
            .read("policy.show")
            .then((r) => {
              for (const o of r.result.outlets) {
                if (o.reviewer) reviewers.set(o.outlet, o.reviewer);
              }
            })
            .catch(() => {});
        }
        return reply;
      },
      render(result) {
        const items = sortOutbox(/** @type {Action[]} */ (result.items));
        if (group === "open") tabs.count("open", items.length);
        return items.length
          ? [h("div", { class: "px-rows" }, items.map(row))]
          : [h("p", { class: "px-empty" }, EMPTY[group])];
      },
    });
    void screen.refetch();
    return {
      refetch: () => void screen.refetch(),
      events(events) {
        if (events.some((e) => e.type === "action.state"))
          void screen.refetch();
      },
    };
  },
};

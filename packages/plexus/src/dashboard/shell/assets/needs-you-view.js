// The Needs-you page (ux/README.md section 3.1) at `#/needs-you`: every
// item of `board.show` `needs_you`, grouped by kind, each with a link to its
// target and the kind's inline action.

import { openBackup } from "./backup.js";
import { openDismiss } from "./dismiss.js";
import { h } from "./dom.js";
import { mailboxControls } from "./mailbox.js";
import {
  groupItems,
  inlineAction,
  itemRoute,
  openLabel,
  severity,
} from "./needs-you.js";

/**
 * @typedef {import("./views.js").View} View
 * @typedef {import("./views.js").ViewContext} ViewContext
 * @typedef {import("./needs-you.js").NeedsYouItem} NeedsYouItem
 */

/**
 * A button that is disabled while its call is in flight (section 6).
 * @param {string} label
 * @param {() => Promise<unknown> | void} fn
 */
function writeButton(label, fn) {
  const button = /** @type {HTMLButtonElement} */ (
    h(
      "button",
      {
        type: "button",
        "data-px-write": "",
        onclick: async () => {
          if (button.disabled) return;
          button.disabled = true;
          try {
            await fn();
          } finally {
            button.disabled = false;
          }
        },
      },
      label,
    )
  );
  return button;
}

/**
 * @param {NeedsYouItem} item
 * @param {ViewContext} ctx
 */
function row(item, ctx) {
  const target = itemRoute(item);
  const act = inlineAction(item);
  /** @type {(Node | string)[]} */
  const controls = [];
  if (target) controls.push(h("a", { href: target }, openLabel(item.kind)));
  if (item.kind === "failed_delivery" && item.id) {
    controls.push(
      ...mailboxControls(ctx, item.id, () => void ctx.board().catch(() => {})),
    );
  }
  if (act?.label === "Reply" && item.id) {
    const id = item.id;
    const done = () => void ctx.board().catch(() => {});
    controls.push(
      h("button", { type: "button", onclick: () => ctx.openChat(id) }, "Reply"),
      h(
        "button",
        {
          type: "button",
          "data-px-write": "",
          onclick: () => openDismiss(ctx.run, { id, subject: item.text, done }),
        },
        "Dismiss",
      ),
    );
    if (item.kind === "permission") {
      controls.push(
        h(
          "button",
          {
            type: "button",
            "data-px-write": "",
            onclick: () =>
              openDismiss(ctx.run, {
                id,
                subject: item.text,
                deny: true,
                done,
              }),
          },
          "Deny…",
        ),
      );
    }
  } else if (act?.command === "backup.create") {
    controls.push(
      writeButton(act.label, () => openBackup(ctx, () => void ctx.board())),
    );
  } else if (act?.command && item.id) {
    const command = act.command;
    const id = item.id;
    controls.push(
      writeButton(act.label, async () => {
        await ctx.run(command, { id }, { thing: `Plugin ${id}` });
        await ctx.board().catch(() => {});
      }),
    );
  }
  return h(
    "li",
    {
      class: `px-needs px-needs-${severity(item.kind)}`,
      "data-kind": item.kind,
    },
    h("span", { class: "px-needs-text" }, item.text),
    h("span", { class: "px-row-actions" }, controls),
  );
}

/** @type {View} */
export const needsYouView = {
  title: "Needs you",
  mount(el, _route, ctx) {
    const body = h("div");
    el.append(
      h(
        "section",
        { class: "px-needs-page", "aria-labelledby": "px-needs-title" },
        h("h1", { id: "px-needs-title" }, "Needs you"),
        body,
      ),
    );
    /** @param {import("./api.js").Reply} reply */
    const only = (reply) => ({
      ...reply,
      result: { needs_you: reply.result?.needs_you ?? [] },
    });
    const screen = ctx.screen({
      container: body,
      load: () => ctx.board().then(only),
      isEmpty: (r) => r.needs_you.length === 0,
      emptyText: "Nothing needs you.",
      render: (r) =>
        groupItems(r.needs_you).map((group) =>
          h(
            "section",
            {
              class: "px-needs-group",
              "aria-label": group.title,
              "data-testid": `needs-you-${group.kind}`,
            },
            h("h2", {}, `${group.title} (${group.items.length})`),
            h(
              "ul",
              {},
              group.items.map((item) => row(item, ctx)),
            ),
          ),
        ),
    });
    let drawn = "";
    const off = ctx.onBoard((reply) => {
      const next = only(reply);
      const text = JSON.stringify(next.result);
      if (text === drawn) return;
      drawn = text;
      screen.apply(next);
    });
    void screen.refetch();
    return {
      refetch: () => void screen.refetch(),
      unmount: () => void off(),
    };
  },
};

// A mailbox's unread messages (ux/README.md section 3.1, sessions-chat.md
// section 1): the popup `#/mailbox/<box>` and the Read and Mark read
// controls of an overdue mailbox, used by the Needs-you page and the
// Sessions view.

import { h } from "./dom.js";
import { timeText } from "./time.js";
import { showToast } from "./toasts.js";

/**
 * @typedef {import("./views.js").ViewContext} ViewContext
 * @typedef {import("./chat/chat-data.js").Message} Message
 */

const PAGE = 100;
const MAX_PAGES = 10;

/**
 * The unacknowledged messages of `box`, in seq order.
 * @param {ViewContext} ctx
 * @param {string} box
 * @returns {Promise<{ items: Message[], rev: number }>}
 */
async function readUnread(ctx, box) {
  /** @type {Message[]} */
  const items = [];
  let rev = 0;
  /** @type {string | null} */
  let cursor = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const reply = await ctx.api.read("mail.read", {
      box,
      include_acked: false,
      limit: PAGE,
      ...(cursor ? { cursor } : {}),
    });
    items.push(...reply.result.items);
    rev = Math.max(rev, reply.rev);
    cursor = reply.result.next_cursor;
    if (!cursor) break;
  }
  return { items, rev };
}

/**
 * Marks the unread messages of `box` read: `mail.ack` up to the highest
 * `seq` listed. Resolves true when the box holds nothing unread afterwards.
 * @param {ViewContext} ctx
 * @param {string} box
 * @param {number} [upto] The highest seq already listed, when the caller has read the box.
 */
export async function markRead(ctx, box, upto) {
  let at = upto;
  if (at === undefined) {
    const listed = await ctx.run(
      "mail.read",
      { box, include_acked: false, limit: PAGE },
      { read: true, thing: "The mailbox" },
    );
    if (listed === undefined) return false;
    at = listed.items.reduce(
      (/** @type {number} */ top, /** @type {Message} */ m) =>
        Math.max(top, m.seq),
      0,
    );
  }
  if (at > 0) {
    const done = await ctx.run("mail.ack", { box, upto: at });
    if (done === undefined) return false;
  }
  showToast(`Marked read: ${box}`);
  return true;
}

/** The hash of a mailbox's popup. @param {string} box */
export function mailboxRoute(box) {
  return `#/mailbox/${encodeURIComponent(box)}`;
}

/**
 * The Read link and the Mark read button of a mailbox.
 * @param {ViewContext} ctx
 * @param {string} box
 * @param {() => void} changed Called after Mark read succeeds.
 * @returns {HTMLElement[]}
 */
export function mailboxControls(ctx, box, changed) {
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
            if (await markRead(ctx, box)) changed();
          } finally {
            button.disabled = false;
          }
        },
      },
      "Mark read",
    )
  );
  return [h("a", { href: mailboxRoute(box) }, "Read"), button];
}

/** @type {import("./views.js").View} */
export const mailboxView = {
  title: "Mailbox",
  overlay: true,
  mount(el, route, ctx) {
    const box = route.param;
    const heading = h("h2", { id: "px-popup-title" }, `Unread in ${box}`);
    const body = h("div");
    el.append(heading, body);
    const screen = ctx.screen({
      container: body,
      load: async () => {
        const { items, rev } = await readUnread(ctx, box);
        return { rev, result: { items } };
      },
      isEmpty: (r) => r.items.length === 0,
      emptyText: "No unread messages.",
      render: (/** @type {{ items: Message[] }} */ r) => {
        const top = r.items.reduce((n, m) => Math.max(n, m.seq), 0);
        return [
          h(
            "div",
            { class: "px-row-actions" },
            h(
              "button",
              {
                type: "button",
                class: "px-primary",
                "data-px-write": "",
                onclick: async () => {
                  if (await markRead(ctx, box, top)) ctx.closePopup();
                },
              },
              "Mark read",
            ),
          ),
          ...r.items.map((m) => {
            const title = `px-external-${m.id}`;
            return h(
              "section",
              {
                class: "px-external",
                "data-testid": "external",
                "aria-labelledby": title,
              },
              h(
                "h3",
                { id: title },
                `External content from ${m.from} · ${m.kind} · ${timeText(m.created)}`,
              ),
              m.subject && h("p", {}, h("strong", {}, m.subject)),
              h("div", { class: "px-external-body" }, m.body),
            );
          }),
        ];
      },
    });
    void screen.refetch();
    return { refetch: () => void screen.refetch() };
  },
};

// The For your attention row's controls and the attention popup (ux/board.md
// sections 1.2, 3.1 and 3.4): the buttons of each needs-you tile, Reply
// (ux/sessions-chat.md section 2.2) and the popup `#/attention/<message id>`
// of a question or a permission.

import { ApiError } from "./api.js";
import { openBackup } from "./backup.js";
import { openButton } from "./board/focus.js";
import { openDismiss } from "./dismiss.js";
import { h } from "./dom.js";
import { mailboxControls } from "./mailbox.js";
import { inlineAction, itemRoute, openLabel } from "./needs-you.js";
import { timeText } from "./time.js";

/**
 * @typedef {import("./views.js").View} View
 * @typedef {import("./views.js").ViewContext} ViewContext
 * @typedef {import("./needs-you.js").NeedsYouItem} NeedsYouItem
 * @typedef {import("./chat/chat-data.js").Message} Message
 */

const PAGE = 100;
const MAX_PAGES = 20;
/** Session states whose `session:` box still reaches the session. */
const REACHABLE = new Set(["starting", "live", "lost"]);

/**
 * The user box's messages by id, newest page only; the board reads the
 * asker and the job of a question tile from them.
 * @param {ViewContext["api"]} api
 * @returns {Promise<Map<string, Message>>}
 */
export async function readQuestions(api) {
  const reply = await api.read("mail.read", {
    box: "user",
    include_acked: true,
    limit: 200,
  });
  return new Map(
    reply.result.items.map((/** @type {Message} */ m) => [m.id, m]),
  );
}

/**
 * One message of the user box, paging back until it is found.
 * @param {ViewContext["api"]} api
 * @param {string} id
 * @returns {Promise<Message | null>}
 */
export async function readMessage(api, id) {
  /** @type {string | null} */
  let cursor = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const reply = await api.read("mail.read", {
      box: "user",
      include_acked: true,
      limit: PAGE,
      ...(cursor ? { cursor } : {}),
    });
    const found = reply.result.items.find(
      (/** @type {Message} */ m) => m.id === id,
    );
    if (found) return found;
    cursor = reply.result.next_cursor;
    if (!cursor) break;
  }
  return null;
}

/** @param {Message} m */
const subjectOf = (m) =>
  (m.subject || m.body.split("\n")[0] || "").trim().slice(0, 120);

/**
 * Whether the session that sent `m` still reaches its box. A sender that is
 * not a session, or a read that fails, counts as reachable.
 * @param {ViewContext} ctx
 * @param {Message} m
 */
async function askerReachable(ctx, m) {
  if (!m.from.startsWith("session:")) return true;
  const listed = await ctx.run(
    "session.list",
    { id: [m.from.slice("session:".length)] },
    { read: true, thing: "The asking session" },
  );
  if (listed === undefined) return true;
  const session = listed.items?.[0];
  return session !== undefined && REACHABLE.has(session.state);
}

/**
 * Reply to a question (ux/sessions-chat.md section 2.2). While the asker's
 * box reaches it, the chat panel opens that question's reply box. When the
 * asker has ended, the main chat box gets `Re: question:<id> (<subject>): `
 * so the orchestrator sees the reference.
 * @param {ViewContext} ctx
 * @param {Message} m
 */
export async function replyTo(ctx, m) {
  if (await askerReachable(ctx, m)) {
    ctx.openChat(m.id);
    return;
  }
  ctx.chatAbout(`Re: question:${m.id} (${subjectOf(m)}): `);
}

/**
 * A button that is disabled while its call is in flight.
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
 * The buttons of an item's tile: Review for an approval, a failed send and
 * a proposal; Reply, Dismiss… and (permission) Deny… for a question; Read
 * and Mark read for overdue messages; Restart, Enable or Back up now.
 * @param {NeedsYouItem} item
 * @param {ViewContext} ctx
 * @param {() => void} done Called after a command changed the item.
 * @returns {Node[]}
 */
export function attentionControls(item, ctx, done) {
  /** @type {Node[]} */
  const controls = [];
  const target = itemRoute(item);
  const act = inlineAction(item);
  if (["approval", "failed_send", "proposal"].includes(item.kind) && target) {
    controls.push(
      h(
        "a",
        { class: "px-tile-action", href: target },
        item.kind === "failed_send" ? "Review" : openLabel(item.kind),
      ),
    );
  } else if (item.kind === "failed_delivery" && item.id) {
    controls.push(...mailboxControls(ctx, item.id, done));
  } else if (act?.label === "Reply" && item.id) {
    const id = item.id;
    controls.push(
      h(
        "button",
        {
          type: "button",
          onclick: async () => {
            const m = await readMessage(ctx.api, id).catch(() => null);
            if (m) await replyTo(ctx, m);
            else ctx.openChat(id);
          },
        },
        "Reply",
      ),
      h(
        "button",
        {
          type: "button",
          "data-px-write": "",
          onclick: () => openDismiss(ctx.run, { id, subject: item.text, done }),
        },
        "Dismiss…",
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
    controls.push(writeButton(act.label, () => openBackup(ctx, done)));
  } else if (act?.command && item.id) {
    const command = act.command;
    const id = item.id;
    controls.push(
      writeButton(act.label, async () => {
        await ctx.run(command, { id }, { thing: `Plugin ${id}` });
        done();
      }),
    );
  }
  return controls;
}

/** What the popup says of each way a question was closed. */
const RESOLUTION = /** @type {Record<string, string>} */ ({
  answered: "Answered",
  dismissed: "Dismissed",
  withdrawn: "Withdrawn by the asker",
});

/** @type {View} */
export const attentionView = {
  title: "Attention",
  overlay: true,
  mount(el, route, ctx) {
    const body = h("div");
    el.append(body);
    const done = () => {
      ctx.closePopup();
      void ctx.board().catch(() => {});
    };
    const screen = ctx.screen({
      container: body,
      load: async () => {
        const m = await readMessage(ctx.api, route.param);
        if (!m) {
          throw new ApiError({ code: "not_found", message: "Not found" }, 404);
        }
        const about = /** @type {any} */ (m.data)?.about;
        const ids = [
          ...(m.from.startsWith("session:")
            ? [m.from.slice("session:".length)]
            : []),
          ...(about?.session ? [about.session] : []),
        ];
        const sessions = ids.length
          ? await ctx.api
              .read("session.list", { id: [...new Set(ids)] })
              .then((r) => r.result.items)
              .catch(() => [])
          : [];
        return { rev: 0, result: { m, sessions } };
      },
      render: (
        /** @type {{ m: Message & { data?: any }, sessions: any[] }} */ r,
      ) => {
        const { m, sessions } = r;
        const about =
          m.data?.about?.kind === "permission" ? m.data.about : null;
        const worker = about
          ? (sessions.find((s) => s.id === about.session)?.name ??
            about.session)
          : null;
        const subject = subjectOf(m);
        const asker = m.from.startsWith("session:")
          ? (sessions.find((s) => `session:${s.id}` === m.from)?.name ?? m.from)
          : m.from;
        const meta = [
          `Raised by ${asker}`,
          m.job ? `job ${m.job}` : null,
          m.run ? `run ${m.run}` : null,
          timeText(m.created),
        ]
          .filter(Boolean)
          .join(" · ");
        const title = about ? `Permission needed: ${worker}` : subject;
        const open = !m.resolution;
        const boxTitle = `px-external-${m.id}`;
        return [
          h("h2", { id: "px-popup-title" }, title),
          h("p", { class: "px-muted" }, meta),
          h(
            "section",
            {
              class: "px-external",
              "data-testid": "external",
              "aria-labelledby": boxTitle,
            },
            h("h3", { id: boxTitle }, `External content from ${m.from}`),
            about
              ? h(
                  "div",
                  { class: "px-external-body" },
                  `Worker ${worker} is waiting for permission to run:`,
                  h("pre", { class: "px-attention-command" }, about.command),
                )
              : null,
            h("div", { class: "px-external-body" }, m.body),
          ),
          open
            ? h(
                "div",
                { class: "px-attention-foot" },
                about
                  ? h(
                      "p",
                      { class: "px-muted" },
                      "Allow it in the session itself. Deny can be sent from here.",
                    )
                  : null,
                h(
                  "div",
                  { class: "px-row-actions" },
                  h(
                    "button",
                    {
                      type: "button",
                      class: "px-primary",
                      onclick: async () => {
                        await replyTo(ctx, m);
                        ctx.closePopup();
                      },
                    },
                    "Reply",
                  ),
                  about
                    ? openButton(ctx, about.session, worker, "Open session")
                    : null,
                  about
                    ? h(
                        "button",
                        {
                          type: "button",
                          "data-px-write": "",
                          onclick: () =>
                            openDismiss(ctx.run, {
                              id: m.id,
                              subject: title,
                              deny: true,
                              done,
                            }),
                        },
                        "Deny…",
                      )
                    : null,
                  h(
                    "button",
                    {
                      type: "button",
                      "data-px-write": "",
                      onclick: () =>
                        openDismiss(ctx.run, {
                          id: m.id,
                          subject: title,
                          done,
                        }),
                    },
                    "Dismiss…",
                  ),
                ),
              )
            : h(
                "p",
                { class: "px-muted", "data-testid": "attention-closed" },
                `${RESOLUTION[m.resolution ?? ""] ?? "Closed"}${m.resolved_by ? ` by ${m.resolved_by}` : ""}.`,
              ),
        ];
      },
      failed: (/** @type {any} */ err) =>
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
        if (events.some((e) => e.type.startsWith("message."))) {
          void screen.refetch();
        }
      },
    };
  },
};

// The tray's notifications (ux/tray.md section 7): which new needs-you items
// notify and with what text, one notification per item (the core's
// `nextAlerts`, D13) remembered for 7 days, at most one per 10 seconds with
// the faster arrivals grouped, and the "Sent", "Applied" and "Rejected"
// notices after a window's action. The Electron side is `host.notify`;
// notifications follow the OS's do-not-disturb setting by being ordinary
// OS notifications, so nothing else suppresses them.

import { itemKey, nextAlerts } from "./core.js";

/** At most one needs-you notification per this; the arrivals are grouped. */
export const GROUP_MS = 10000;
/** How long a shown item key is remembered. */
export const REMEMBER_MS = 7 * 24 * 60 * 60 * 1000;
/** How long a send still in progress is followed. */
const FOLLOW_MS = 5 * 60 * 1000;
const QUESTION_CHARS = 120;

/**
 * Title and button of each notified kind. `backup` and `storage` are not
 * listed: they are shown in the Needs you submenu and header only.
 * @type {Record<string, { title: string, button: string, limit?: number }>}
 */
const KINDS = {
  approval: { title: "Approval needed", button: "Review" },
  failed_send: { title: "Send failed", button: "Review" },
  proposal: { title: "Config proposal", button: "Review" },
  question: { title: "Question", button: "Open", limit: QUESTION_CHARS },
  permission: {
    title: "Permission needed",
    button: "Open",
    limit: QUESTION_CHARS,
  },
  failed_delivery: { title: "A message was not delivered", button: "Open" },
  plugin: { title: "Plugin failed", button: "Open" },
  schedule: { title: "Schedule failing", button: "Open" },
};

/**
 * @typedef {object} Toast What the host shows. There is never an Approve or
 *   Apply button: a notification only opens the item to review.
 * @property {string} title
 * @property {string} [body]
 * @property {string} [button] `Review` or `Open`.
 * @property {() => void} [onClick] The body or the button was clicked.
 *
 * @typedef {object} NotificationsDeps
 * @property {Pick<ReturnType<typeof import("./tray.js").createTray>, "onNeedsYou" | "call">} tray
 * @property {{ notify(toast: Toast): void }} host
 * @property {{ item(item: import("./core.js").NeedsYouItem): unknown, needsYou(): unknown }} open
 *   `item` opens what the item points at (the menu's `openItem`); `needsYou`
 *   opens the Needs you submenu.
 * @property {{ nowMs(): number }} clock
 * @property {import("./tray.js").Timers} timers
 * @property {(line: string) => void} log
 */

/** @param {NotificationsDeps} d */
export function createNotifications(d) {
  /** @type {ReadonlySet<string>} Keys present at the last refetch. */
  let present = new Set();
  /** @type {Map<string, number>} Shown keys and when. */
  const remembered = new Map();
  /** @type {import("./core.js").NeedsYouItem[]} */
  let current = [];
  /** @type {import("./core.js").NeedsYouItem[]} */
  let pending = [];
  /** @type {any} */
  let timer = null;
  /** @type {Map<string, number>} Sends in progress and when to stop following. */
  const following = new Map();

  /** @param {unknown} err */
  const fail = (err) =>
    d.log(`tray: notification: ${err instanceof Error ? err.message : err}`);

  /** @param {() => unknown} fn */
  const click = (fn) => () => {
    try {
      Promise.resolve(fn()).catch(fail);
    } catch (err) {
      fail(err);
    }
  };

  const flush = () => {
    timer = null;
    const keys = new Set(current.map(itemKey));
    const items = pending.filter((i) => keys.has(itemKey(i)));
    pending = [];
    if (items.length === 0) return;
    const now = d.clock.nowMs();
    for (const i of items) remembered.set(itemKey(i), now);
    if (items.length === 1) {
      const [it] = items;
      const kind = KINDS[it.kind];
      d.host.notify({
        title: kind.title,
        body: it.text.slice(0, kind.limit ?? it.text.length),
        button: kind.button,
        onClick: click(() => d.open.item(it)),
      });
      return;
    }
    const approvals = items.every((i) => i.kind === "approval");
    d.host.notify({
      title: approvals
        ? `${items.length} approvals needed`
        : `${items.length} items need you`,
      body: "Choose one from the Needs you menu.",
      button: "Open",
      onClick: click(() => d.open.needsYou()),
    });
  };

  /** @param {string} title */
  const say = (title) => d.host.notify({ title });

  /**
   * Tells how a send ended.
   * @param {string} id
   * @returns {Promise<boolean>} False while it is still sending.
   */
  const settleSend = async (id) => {
    const r = await d.tray.call("outbox.show", { id });
    const a = r.json?.ok === true ? r.json.result : null;
    if (a?.state === "sent") say(`Sent: ${a.summary}`);
    else if (a?.state === "failed") {
      say(`Send failed: ${a.error?.reason ?? a.error?.code ?? "unknown"}`);
    } else return a?.state !== "sending";
    return true;
  };

  const followSends = async () => {
    for (const [id, until] of [...following]) {
      if (d.clock.nowMs() >= until) {
        following.delete(id);
        continue;
      }
      following.delete(id);
      try {
        if (!(await settleSend(id))) following.set(id, until);
      } catch (err) {
        fail(err);
      }
    }
  };

  /** @param {import("../windows/index.js").WindowAction} a */
  const report = async (a) => {
    if (a.name === "outbox.approve") {
      if (!(await settleSend(a.id))) {
        following.set(a.id, d.clock.nowMs() + FOLLOW_MS);
      }
      return;
    }
    const r = await d.tray.call("config.listProposals", {
      id: a.id,
      state: ["applied", "rejected"],
    });
    const p = r.json?.ok === true ? r.json.result?.items?.[0] : null;
    if (p?.state === "applied") say(`Applied: ${p.reason}`);
    else if (p?.state === "rejected") say(`Rejected: ${p.reason}`);
  };

  d.tray.onNeedsYou((items) => {
    const now = d.clock.nowMs();
    for (const [key, at] of remembered) {
      if (now - at >= REMEMBER_MS) remembered.delete(key);
    }
    const next = nextAlerts(present, items);
    present = next.shown;
    current = items;
    for (const it of next.fresh) {
      const key = itemKey(it);
      if (!KINDS[it.kind] || remembered.has(key)) continue;
      if (!pending.some((p) => itemKey(p) === key)) pending.push(it);
    }
    if (pending.length > 0 && !timer) {
      timer = d.timers.setTimeout(flush, GROUP_MS);
    }
    if (following.size > 0) void followSends();
  });

  return {
    /**
     * A window's Approve, Apply or Reject was accepted: tell the outcome.
     * @param {import("../windows/index.js").WindowAction} a
     */
    windowAction(a) {
      report(a).catch(fail);
    },
    close() {
      if (timer) d.timers.clearTimeout(timer);
      timer = null;
    },
  };
}

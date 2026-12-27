// Open a session in its host: a card menu entry and buttons on project rows,
// the card popup, the Sessions screen and the chat panel, through
// `session.focus`. The host gets as near to the session as it can, so the
// entry shows for every live session and its label says where it leads.

import { openDialog } from "../dialog.js";
import { h } from "../dom.js";
import { showToast } from "../toasts.js";
import { focusTargets } from "./model.js";

/**
 * @typedef {{ name: string, focus: string }} Host The selected host's name and
 *   the nearest it can usually get to a session.
 * @typedef {{ run: (name: string, args?: Record<string, unknown>, options?: object) => Promise<any> }} Ctx
 */

/**
 * The selected host (`host.status`).
 * @param {{ read: (name: string, args?: Record<string, unknown>) => Promise<any> }} api
 * @returns {Promise<Host>}
 */
export async function readHost(api) {
  const status = await api.read("host.status").catch(() => null);
  return {
    name: status?.result?.name ?? "the agent host",
    focus: status?.result?.capabilities?.focus ?? "none",
  };
}

/** @param {Host} host */
export const openLabel = (host) =>
  host.focus === "session" ? "Open session" : `Open in ${host.name}`;

/**
 * The sessions of `job` the user can open, and their host.
 * @param {{ read: (name: string, args?: Record<string, unknown>) => Promise<any> }} api
 * @param {string} job
 */
export async function loadFocusTargets(api, job) {
  const [host, sessions] = await Promise.all([
    readHost(api),
    api
      .read("session.list", { state: ["live"], job, limit: 50 })
      .then((r) => r.result.items)
      .catch(() => []),
  ]);
  return { host, targets: focusTargets(sessions, job) };
}

/**
 * Opens the link a host gave to bring itself forward. On Windows only the
 * program in front, the browser, may hand over the screen.
 * @param {{ link?: string } | null | undefined} result
 */
export function followLink(result) {
  if (result?.link) h("a", { href: result.link }).click();
}

/**
 * Opens a session, then tells the user what is left to do, if anything. A
 * failure shows as a toast through `run`.
 * @param {Ctx} ctx
 * @param {string} session
 * @param {string} thing What the session is, for a failure's text.
 */
export async function openSession(ctx, session, thing) {
  const res = await ctx.run(
    "session.focus",
    { session },
    { thing, read: false },
  );
  if (!res) return;
  followLink(res);
  if (res.focused !== "none") {
    if (res.hint) showToast(res.hint);
    return;
  }
  const { command } = res;
  const dialog = openDialog({
    title: `Open in ${res.host}`,
    content: [
      h("p", {}, res.hint ?? `Open the session in ${res.host}.`),
      command ? h("pre", { class: "px-command" }, command) : null,
      h(
        "div",
        { class: "px-dialog-actions" },
        command
          ? h(
              "button",
              {
                type: "button",
                class: "px-primary",
                onclick: () => {
                  void navigator.clipboard
                    ?.writeText(command)
                    .then(() => showToast("Copied."))
                    .catch(() => {});
                  dialog.close();
                },
              },
              "Copy command",
            )
          : null,
        h("button", { type: "button", onclick: () => dialog.close() }, "Close"),
      ),
    ].filter((n) => n !== null),
  });
}

/**
 * Card menu items for `targets`: one entry, or a submenu of several.
 * @param {Ctx} ctx
 * @param {Host} host
 * @param {{ id: string, label: string }[]} targets
 * @param {string} job
 * @returns {import("./menu.js").MenuItem[]}
 */
export function focusMenuItems(ctx, host, targets, job) {
  if (targets.length === 0) return [];
  const go = (/** @type {{ id: string, label: string }} */ t) => ({
    label: t.label,
    write: false,
    run: () => void openSession(ctx, t.id, `${t.label} of ${job}`),
  });
  if (targets.length === 1) {
    return [{ ...go(targets[0]), label: openLabel(host) }];
  }
  return [{ label: `${openLabel(host)}…`, submenu: targets.map(go) }];
}

/**
 * A button that opens one session.
 * @param {Ctx} ctx
 * @param {string} session
 * @param {string} thing
 * @param {string} label
 */
export const openButton = (ctx, session, thing, label) =>
  h(
    "button",
    {
      type: "button",
      class: "px-go-session",
      "data-testid": "go-to-session",
      title: thing,
      onclick: () => void openSession(ctx, session, thing),
    },
    label,
  );

/**
 * Buttons for `targets`: one, or one named "Open <label>" each when there
 * are several.
 * @param {Ctx} ctx
 * @param {Host} host
 * @param {{ id: string, label: string }[]} targets
 * @param {string} job
 * @returns {HTMLElement[]}
 */
export function focusButtons(ctx, host, targets, job) {
  return targets.map((t) =>
    openButton(
      ctx,
      t.id,
      `${t.label} of ${job}`,
      targets.length === 1 ? openLabel(host) : `Open ${t.label.toLowerCase()}`,
    ),
  );
}

// Go to session (ux/board.md 1.8): a card menu entry, a project row button
// and a popup button that bring a live session of the job forward in the
// host through `session.focus`. Nothing shows when the job has no live
// session or the host cannot focus.

import { h } from "../dom.js";
import { focusTargets } from "./model.js";

/**
 * Whether the selected host can focus sessions (`host.status`).
 * @param {{ read: (name: string, args?: object) => Promise<any> }} api
 */
export async function hostCanFocus(api) {
  const status = await api.read("host.status").catch(() => null);
  return status?.result?.capabilities?.focus === true;
}

/**
 * The sessions of `job` the user can go to; none when the host cannot focus.
 * @param {{ read: (name: string, args?: object) => Promise<any> }} api
 * @param {string} job
 * @returns {Promise<{ id: string, label: string }[]>}
 */
export async function loadFocusTargets(api, job) {
  if (!(await hostCanFocus(api))) return [];
  const sessions = await api
    .read("session.list", { state: ["live"], job, limit: 50 })
    .then((r) => r.result.items)
    .catch(() => []);
  return focusTargets(sessions, job);
}

/**
 * Calls `session.focus`; a failure shows as a toast through `run`.
 * @param {{ run: (name: string, args?: object, options?: object) => Promise<unknown> }} ctx
 * @param {{ id: string, label: string }} target
 * @param {string} job
 */
export function goToSession(ctx, target, job) {
  return ctx.run(
    "session.focus",
    { session: target.id },
    { thing: `${target.label} of ${job}`, read: false },
  );
}

/**
 * Card menu items for `targets`: one entry, or a submenu of several.
 * @param {{ run: (name: string, args?: object, options?: object) => Promise<unknown> }} ctx
 * @param {{ id: string, label: string }[]} targets
 * @param {string} job
 * @returns {import("./menu.js").MenuItem[]}
 */
export function focusMenuItems(ctx, targets, job) {
  if (targets.length === 0) return [];
  const go = (/** @type {{ id: string, label: string }} */ t) => ({
    label: t.label,
    write: false,
    run: () => void goToSession(ctx, t, job),
  });
  if (targets.length === 1) {
    return [{ ...go(targets[0]), label: "Go to session" }];
  }
  return [{ label: "Go to session…", submenu: targets.map(go) }];
}

/**
 * Buttons for `targets`: "Go to session", or one "Go to <label>" each when
 * there are several.
 * @param {{ run: (name: string, args?: object, options?: object) => Promise<unknown> }} ctx
 * @param {{ id: string, label: string }[]} targets
 * @param {string} job
 * @returns {HTMLElement[]}
 */
export function focusButtons(ctx, targets, job) {
  return targets.map((t) =>
    h(
      "button",
      {
        type: "button",
        class: "px-go-session",
        "data-testid": "go-to-session",
        title: `Bring ${t.label.toLowerCase()} forward in the host`,
        onclick: () => void goToSession(ctx, t, job),
      },
      targets.length === 1 ? "Go to session" : `Go to ${t.label.toLowerCase()}`,
    ),
  );
}

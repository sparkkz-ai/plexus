// The tray menu (ux/tray.md section 3) as plain data plus its actions, so
// the Electron side only maps the items to a native `Menu`. Each item calls
// the command section 3 names; the user token stays inside the tray.

import fs from "node:fs/promises";
import path from "node:path";
import { itemRoute, severity, sortItems } from "./core.js";
import { STATES } from "./states.js";

/** The Needs you submenu shows at most this many entries (section 3). */
export const NEEDS_YOU_MAX = 10;

const STOP_CONFIRM =
  "Stop Plexus? Agent sessions cannot reach it while it is stopped.";
const COPIED = "Sign-in link copied. It works once, for 60 seconds.";

/**
 * @typedef {object} MenuItem
 * @property {"normal" | "separator" | "submenu"} type
 * @property {string} [id] Passed to `run` when the item is chosen.
 * @property {string} [label]
 * @property {boolean} [enabled]
 * @property {string} [accelerator]
 * @property {MenuItem[]} [submenu]
 *
 * @typedef {import("./core.js").NeedsYouItem} NeedsYouItem
 *
 * @typedef {object} MenuDeps
 * @property {ReturnType<typeof import("./tray.js").createTray>} tray
 * @property {string} data The data folder.
 * @property {(url: string) => Promise<void>} open Opens a URL in the default browser.
 * @property {(text: string) => void} copy Puts text on the clipboard.
 * @property {(text: string) => Promise<boolean>} confirm
 * @property {(file: string) => Promise<void>} openPath Opens a file with the OS default application.
 * @property {() => void} quit Quits the tray app; the server keeps running.
 * @property {(notice: import("./tray.js").Notice) => void} notify
 * @property {(line: string) => void} log
 * @property {{ approval(id: string): unknown, proposal(id: string): unknown, app?(): unknown }} [windows]
 *   The approval and proposal windows and the app window (TR-2). Without
 *   them, those entries open the dashboard at the item's route and Open in
 *   app window is disabled.
 */

/** @param {NeedsYouItem} item */
function symbol(item) {
  if (item.kind === "backup" || item.kind === "storage") return "⚠";
  return severity(item.kind) === "error" ? "✕" : "⚑";
}

/** @param {MenuDeps} d */
export function createMenu(d) {
  /** Needs-you entries as last shown, so `run` acts on what the user saw. */
  /** @type {NeedsYouItem[]} */
  let shown = [];

  /** @returns {MenuItem[]} */
  const template = () => {
    const snap = d.tray.snapshot();
    const running =
      snap.state === STATES.running || snap.state === STATES.needsYou;
    const stopped =
      snap.state === STATES.stopped || snap.state === STATES.crashed;
    const items = sortItems(/** @type {NeedsYouItem[]} */ (snap.needsYou));
    shown = items.slice(0, NEEDS_YOU_MAX);
    /** @type {MenuItem[]} */
    const needs = shown.map((item, i) => ({
      type: "normal",
      id: `needs:${i}`,
      label: `${symbol(item)} ${item.text}`,
      enabled: true,
    }));
    if (items.length > NEEDS_YOU_MAX) {
      needs.push({
        type: "normal",
        id: "needs:all",
        label: "All in dashboard…",
        enabled: true,
      });
    }
    /** @type {MenuItem} */
    const sep = { type: "separator" };
    return [
      { type: "normal", id: "status", label: snap.status, enabled: false },
      sep,
      {
        type: "submenu",
        id: "needs",
        label: "Needs you",
        enabled: snap.state === STATES.needsYou && needs.length > 0,
        submenu: needs,
      },
      sep,
      {
        type: "normal",
        id: "dashboard",
        label: "Open dashboard",
        enabled: running,
        accelerator: "CmdOrCtrl+D",
      },
      {
        type: "normal",
        id: "app",
        label: "Open in app window",
        enabled: running && typeof d.windows?.app === "function",
      },
      {
        type: "normal",
        id: "copy",
        label: "Copy sign-in link",
        enabled: running,
      },
      sep,
      running
        ? { type: "normal", id: "stop", label: "Stop Plexus", enabled: true }
        : {
            type: "normal",
            id: "start",
            label: "Start Plexus",
            enabled: stopped,
          },
      {
        type: "normal",
        id: "restart",
        label: "Restart Plexus",
        enabled: running,
      },
      { type: "normal", id: "log", label: "Open log", enabled: true },
      sep,
      { type: "normal", id: "quit", label: "Quit tray app", enabled: true },
    ];
  };

  /** A fresh one-time sign-in link from `auth.pairingLink`. */
  const pairingLink = async () => {
    const r = await d.tray.call("auth.pairingLink");
    const url = r.json?.ok === true ? r.json.result?.url : undefined;
    if (typeof url !== "string") {
      throw new Error(`auth.pairingLink: ${r.json?.error?.code ?? r.status}`);
    }
    return url;
  };

  /** Opens the dashboard, at a route when given. @param {string | null} [route] */
  const openDashboard = async (route) => {
    await d.open(`${await pairingLink()}${route ?? ""}`);
  };

  /** @param {NeedsYouItem} item */
  const openItem = async (item) => {
    const id = item.id ?? "";
    if (
      d.windows &&
      (item.kind === "approval" || item.kind === "failed_send")
    ) {
      d.windows.approval(id);
    } else if (d.windows && item.kind === "proposal") {
      d.windows.proposal(id);
    } else {
      await openDashboard(itemRoute(item));
    }
  };

  /** The latest file in `.plexus/logs/`, by modification time. */
  const latestLog = async () => {
    const dir = path.join(d.data, ".plexus", "logs");
    const names = await fs.readdir(dir).catch(() => []);
    let best = null;
    let bestMs = Number.NEGATIVE_INFINITY;
    for (const name of names) {
      const file = path.join(dir, name);
      const st = await fs.stat(file).catch(() => null);
      if (st?.isFile() && st.mtimeMs > bestMs) {
        best = file;
        bestMs = st.mtimeMs;
      }
    }
    return best;
  };

  /** @param {string} id */
  const act = async (id) => {
    if (id.startsWith("needs:")) {
      const item = id === "needs:all" ? null : shown[Number(id.slice(6))];
      if (item) await openItem(item);
      else await openDashboard();
      return;
    }
    switch (id) {
      case "dashboard":
        await openDashboard();
        return;
      case "app":
        d.windows?.app?.();
        return;
      case "copy":
        d.copy(await pairingLink());
        d.notify({ text: COPIED, buttons: [] });
        return;
      case "start":
        await d.tray.start();
        return;
      case "stop":
        if (await d.confirm(STOP_CONFIRM)) await d.tray.stop();
        return;
      case "restart":
        await d.tray.restart();
        return;
      case "log": {
        const file = await latestLog();
        if (file) await d.openPath(file);
        return;
      }
      case "quit":
        d.quit();
        return;
    }
  };

  return {
    template,
    /**
     * Runs the item with this id. Errors are logged, never thrown.
     * @param {string} id
     */
    async run(id) {
      try {
        await act(id);
      } catch (err) {
        d.log(`tray: menu ${id}: ${err instanceof Error ? err.message : err}`);
      }
    },
  };
}

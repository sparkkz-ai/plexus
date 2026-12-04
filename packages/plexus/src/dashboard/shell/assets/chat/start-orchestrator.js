// The Start orchestrator button: `session.startOrchestrator` through the
// selected host and runtime. Shown where the page says no session holds the
// `orchestrator` lease; the lease holder's `session.` and `lease.` events
// make the page redraw it away.

import { ApiError, NetworkError } from "../api.js";
import { h } from "../dom.js";

/**
 * Plain text for a failed start. The server's message names the cause
 * ("Orca is not running", "Claude Code is not logged in"), after the plugin
 * and method that failed.
 * @param {{ code: string, message: string }} error
 * @returns {string}
 */
export function startErrorText(error) {
  const message = String(error.message ?? "")
    .replace(/^[\w-]+ spawn failed: [a-z_]+: /, "")
    .replace(/^orca orchestration worker-start: [a-z_]+: /, "")
    .replace(/\s*Nothing was started; no effects were applied\.?$/, "")
    .trim();
  switch (error.code) {
    case "conflict":
      return "An orchestrator is already running.";
    case "unsupported":
      return "The selected host cannot start sessions. Open one yourself and run plexus session register --role orchestrator.";
    case "unavailable":
      return `Could not start the orchestrator: ${message.replace(/\.$/, "")}.`;
    case "invalid":
    case "usage":
      return `Could not start the orchestrator: ${message}`;
    default:
      return "Could not start the orchestrator. See the server log.";
  }
}

/**
 * The button and its message line.
 * @param {{ api: typeof import("../api.js"), onDone?: () => void }} deps
 */
export function createStartOrchestrator({ api, onDone }) {
  const message = h("p", {
    class: "px-start-orch-msg px-chat-danger",
    role: "alert",
    hidden: true,
  });
  const button = /** @type {HTMLButtonElement} */ (
    h(
      "button",
      {
        type: "button",
        class: "px-primary px-start-orch",
        "data-px-write": "",
        onclick: () => void start(),
      },
      "Start orchestrator",
    )
  );
  const el = h("div", { class: "px-start-orch-box" }, button, message);
  let busy = false;

  async function start() {
    if (busy) return;
    busy = true;
    button.disabled = true;
    button.textContent = "Starting…";
    message.hidden = true;
    try {
      await api.write("session.startOrchestrator", {});
      onDone?.();
    } catch (err) {
      if (err instanceof NetworkError) return;
      message.textContent =
        err instanceof ApiError
          ? startErrorText(err)
          : "Could not start the orchestrator.";
      message.hidden = false;
    } finally {
      busy = false;
      button.disabled = false;
      button.textContent = "Start orchestrator";
    }
  }

  return { el };
}

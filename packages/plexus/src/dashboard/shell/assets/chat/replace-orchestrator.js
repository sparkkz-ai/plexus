// The New orchestrator session button: `session.startOrchestrator` with
// `replace`. Shown while a session holds the `orchestrator` lease. The server
// asks the holder for its hand-over, starts the new session, and the new
// session takes the lease itself; the old one is not stopped here.

import { ApiError, NetworkError } from "../api.js";
import { openDialog } from "../dialog.js";
import { h } from "../dom.js";
import { startErrorText } from "./start-orchestrator.js";

export const ASKING =
  "Asking the current orchestrator to hand over, then starting the new session… This can take up to 90 seconds.";
export const STARTING = "New session started. Waiting for it to take over…";
export const TOOK_OVER =
  "New orchestrator took over. You can close the old session.";
export const STALE =
  "The old session did not write a hand-over; the new one may be missing recent state.";

/**
 * The text of a failed replace.
 * @param {{ code: string, message: string }} error
 */
export function replaceErrorText(error) {
  if (error.code === "conflict") return "A replacement is already starting.";
  return startErrorText(error);
}

/**
 * @param {{ api: typeof import("../api.js"), onDone?: () => void, label?: string }} deps
 */
export function createReplaceOrchestrator({
  api,
  onDone,
  label = "New orchestrator session",
}) {
  const button = /** @type {HTMLButtonElement} */ (
    h(
      "button",
      {
        type: "button",
        class: "px-replace-orch",
        "data-px-write": "",
        onclick: () => confirm(),
      },
      label,
    )
  );
  const status = h("p", { class: "px-replace-orch-status", role: "status" });
  const warning = h("p", {
    class: "px-replace-orch-warn px-chat-warn",
    role: "status",
    hidden: true,
  });
  const message = h("p", {
    class: "px-start-orch-msg px-chat-danger",
    role: "alert",
    hidden: true,
  });
  const el = h(
    "div",
    { class: "px-start-orch-box px-replace-orch-box", hidden: true },
    button,
    status,
    warning,
    message,
  );
  /** @type {string | null} The replacement session, once started. */
  let started = null;
  let busy = false;

  function confirm() {
    if (busy) return;
    const dialog = openDialog({
      title: "New orchestrator session",
      content: [
        h(
          "p",
          {},
          "The current orchestrator will be asked to write its hand-over, then a new session will take its place. The old session keeps running until you close it.",
        ),
        h(
          "div",
          { class: "px-dialog-actions" },
          h(
            "button",
            {
              type: "button",
              class: "px-primary",
              "data-px-write": "",
              onclick: () => {
                dialog.close();
                void replace();
              },
            },
            "Replace orchestrator",
          ),
          h(
            "button",
            { type: "button", onclick: () => dialog.close() },
            "Cancel",
          ),
        ),
      ],
    });
  }

  async function replace() {
    busy = true;
    started = null;
    button.disabled = true;
    message.hidden = true;
    warning.hidden = true;
    status.textContent = ASKING;
    try {
      const reply = await api.write("session.startOrchestrator", {
        replace: true,
      });
      started = reply.result?.session?.id ?? null;
      status.textContent = STARTING;
      if (reply.result?.stale_state === true) {
        warning.textContent = STALE;
        warning.hidden = false;
      }
      onDone?.();
    } catch (err) {
      status.textContent = "";
      if (err instanceof NetworkError) return;
      message.textContent =
        err instanceof ApiError
          ? replaceErrorText(err)
          : "Could not start the new orchestrator session.";
      message.hidden = false;
    } finally {
      busy = false;
      button.disabled = false;
    }
  }

  return {
    el,
    /**
     * Called on every redraw with the lease holder's session id, or null.
     * @param {string | null} holder
     */
    update(holder) {
      el.hidden = holder === null && started === null;
      if (started !== null && holder === started) {
        status.textContent = TOOK_OVER;
        started = null;
      }
    },
  };
}

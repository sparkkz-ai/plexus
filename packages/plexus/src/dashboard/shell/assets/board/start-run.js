// "Start interactive run…" and "Start yolo session…" on the card menu
// (ux/board.md section 3.2): a brief box, then `run.create --mode` and
// `session.start --role worker` with the user credential.

import { openDialog } from "../dialog.js";
import { h } from "../dom.js";
import { startModeRun, YOLO_WARNING } from "../run-mode.js";
import { showToast } from "../toasts.js";

/** @typedef {import("../views.js").ViewContext} ViewContext */

/** The dialog text of each mode. */
const TEXT = {
  interactive: {
    title: "Start interactive run",
    label: "Brief (required)",
    button: "Start run",
    done: "Started interactive run",
  },
  yolo: {
    title: "Start yolo session",
    label: "Brief (optional)",
    button: "Start session",
    done: "Started yolo session",
  },
};

/**
 * Opens the brief dialog for a job and starts the run on Start.
 * @param {ViewContext} ctx
 * @param {string} job The job id.
 * @param {"interactive" | "yolo"} mode
 */
export function openStartRun(ctx, job, mode) {
  const text = TEXT[mode];
  const brief = /** @type {HTMLTextAreaElement} */ (
    h("textarea", {
      rows: 6,
      "aria-label": text.label,
      required: mode === "interactive" ? "" : null,
    })
  );
  const start = /** @type {HTMLButtonElement} */ (
    h("button", { type: "button", "data-px-write": "" }, text.button)
  );
  const sync = () => {
    start.disabled = mode === "interactive" && brief.value.trim() === "";
  };
  brief.addEventListener("input", sync);
  sync();
  start.addEventListener("click", async () => {
    if (start.disabled) return;
    start.disabled = true;
    const started = await startModeRun(ctx, job, mode, brief.value);
    if (started) {
      showToast(`${text.done}: ${job} run ${started.run}`);
      dialog.close();
    } else {
      sync();
    }
  });
  const dialog = openDialog({
    title: `${text.title}: ${job}`,
    content: [
      h("label", {}, text.label, brief),
      mode === "yolo"
        ? h("p", { class: "px-start-warn", role: "note" }, YOLO_WARNING)
        : null,
      h(
        "div",
        { class: "px-actions" },
        start,
        h(
          "button",
          { type: "button", onclick: () => dialog.close() },
          "Cancel",
        ),
      ),
    ].filter((x) => x !== null),
  });
  brief.focus();
}

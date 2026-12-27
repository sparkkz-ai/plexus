// Ask a question about a job: a box that opens a quick read-only session in
// the agent host with the question already asked (`session.ask`). On every
// card and project row as a dialog, and in the card popup.

import { openDialog } from "../dialog.js";
import { h } from "../dom.js";
import { showToast } from "../toasts.js";
import { followLink, openSession, readHost } from "./focus.js";

/**
 * The box: Enter asks, Shift+Enter starts a line.
 * @param {any} ctx
 * @param {string} job
 * @param {() => void} [asked] Called when the session has started.
 */
export function questionBox(ctx, job, asked) {
  let sending = false;
  const text = /** @type {HTMLTextAreaElement} */ (
    h("textarea", {
      rows: "2",
      maxlength: "8000",
      placeholder: "Ask a question about this…",
      "aria-label": `Question about ${job}`,
      onkeydown: (/** @type {KeyboardEvent} */ e) => {
        if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
        e.preventDefault();
        void send();
      },
    })
  );
  const button = /** @type {HTMLButtonElement} */ (
    h(
      "button",
      {
        type: "button",
        class: "px-primary",
        "data-px-write": "",
        onclick: () => void send(),
      },
      "Ask",
    )
  );
  async function send() {
    const question = text.value.trim();
    if (!question || sending) return;
    sending = true;
    button.disabled = true;
    button.textContent = "Asking…";
    const res = await ctx.run(
      "session.ask",
      { job, question },
      { thing: `the question about ${job}` },
    );
    sending = false;
    button.disabled = false;
    button.textContent = "Ask";
    // A failure shows as a toast; the question stays to try again.
    if (!res) return;
    text.value = "";
    asked?.();
    followLink(res);
    if (res.instructions) {
      showToast(res.instructions);
      return;
    }
    const host = await readHost(ctx.api);
    // A host that brings nothing forward gives a command to join with.
    if (host.focus === "none") {
      await openSession(ctx, res.session.id, `Question about ${job}`);
    } else {
      showToast(`Asked. The answer is in ${host.name}.`);
    }
  }
  return h("div", { class: "px-question" }, text, button);
}

/**
 * The box in a dialog, for a card or a project row.
 * @param {any} ctx
 * @param {string} job
 * @param {string} [title]
 */
export function openQuestion(ctx, job, title) {
  const box = questionBox(ctx, job, () => dialog.close());
  const dialog = openDialog({
    title: `Ask about ${title ?? job}`,
    content: [
      box,
      h(
        "p",
        { class: "px-muted" },
        "Opens a session that only reads. It adds no run to the job.",
      ),
    ],
  });
  box.querySelector("textarea")?.focus();
}

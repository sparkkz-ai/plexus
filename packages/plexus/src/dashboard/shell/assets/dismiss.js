// Dismiss and Deny of a question or permission (ux/README.md section 3.1,
// sessions-chat.md section 2.2): a dialog asks an optional note, then
// `mail.dismiss` tells the asker and a toast follows. There is no Undo; the
// asker has already been told.

import { openDialog } from "./dialog.js";
import { h } from "./dom.js";
import { showToast } from "./toasts.js";

let seq = 0;

/**
 * Opens the Dismiss dialog, or with `deny` the Deny dialog of a permission.
 * @param {(name: string, args?: Record<string, unknown>) => Promise<any>} run
 * @param {{ id: string, subject: string, deny?: boolean, done?: () => void }} q
 */
export function openDismiss(run, q) {
  const noteId = `px-dismiss-note-${++seq}`;
  const note = /** @type {HTMLTextAreaElement} */ (
    h("textarea", { id: noteId, rows: 2, maxlength: 2000 })
  );
  const verb = q.deny ? "Deny" : "Dismiss";
  const go = /** @type {HTMLButtonElement} */ (
    h(
      "button",
      {
        type: "button",
        class: "px-primary",
        "data-px-write": "",
        onclick: async () => {
          if (go.disabled) return;
          go.disabled = true;
          try {
            /** @type {Record<string, unknown>} */
            const args = { id: q.id };
            if (q.deny) args.decision = "deny";
            if (note.value.trim()) args.note = note.value.trim();
            const done = await run("mail.dismiss", args);
            if (done === undefined) return;
            dialog.close();
            showToast(`${q.deny ? "Denied" : "Dismissed"}: ${q.subject}`);
            q.done?.();
          } finally {
            go.disabled = false;
          }
        },
      },
      verb,
    )
  );
  const dialog = openDialog({
    title: q.deny ? "Deny this permission?" : "Dismiss this question?",
    content: [
      h("p", {}, q.subject),
      h("label", { for: noteId }, "Tell the session why (optional)"),
      note,
      h(
        "div",
        { class: "px-dialog-actions" },
        h(
          "button",
          { type: "button", onclick: () => dialog.close() },
          "Cancel",
        ),
        go,
      ),
    ],
  });
  note.focus();
}

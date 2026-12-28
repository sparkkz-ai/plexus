// The Back up now dialog, which Settings > Backup, first-run setup and the
// page's reminder open.

import { ApiError } from "./api.js";
import { openDialog } from "./dialog.js";
import { h } from "./dom.js";
import { errorText } from "./errors.js";

/** @typedef {import("./views.js").ViewContext} ViewContext */

/**
 * The Back up now dialog: `{dir, include attachments}`, a running state,
 * then the backup folder and the files it holds.
 * @param {ViewContext} ctx
 * @param {() => void} done Called after a backup is written.
 */
export function openBackup(ctx, done) {
  const dir = /** @type {HTMLInputElement} */ (
    h("input", {
      id: "px-backup-dir",
      class: "px-backup-path",
      type: "text",
      autocomplete: "off",
      required: true,
    })
  );
  const attachments = /** @type {HTMLInputElement} */ (
    h("input", { id: "px-backup-attachments", type: "checkbox", checked: true })
  );
  const status = h("div", { role: "status" });
  const go = /** @type {HTMLButtonElement} */ (
    h("button", { type: "submit", "data-px-write": true }, "Back up")
  );
  const choose = /** @type {HTMLButtonElement} */ (
    h(
      "button",
      { type: "button", "data-px-write": true, onclick: () => void pick() },
      "Choose…",
    )
  );
  const body = h("div");

  // The folder of the last backup, once the board has loaded; a typed or
  // chosen value is never replaced.
  void (async () => {
    try {
      const last = (await ctx.board()).result.backup?.dir;
      if (last && dir.value === "") dir.value = last;
    } catch {
      // The field stays empty.
    }
  })();

  async function pick() {
    choose.disabled = true;
    try {
      const start = dir.value.trim();
      const r = (
        await ctx.api.write("backup.pickFolder", start ? { start } : {})
      ).result;
      if (r.dir) dir.value = r.dir;
    } catch (err) {
      if (err instanceof ApiError && err.code === "unavailable") {
        choose.title = err.message;
        return;
      }
      if (err instanceof ApiError && err.status !== 401) {
        status.replaceChildren(
          h("p", { class: "px-warn-text" }, errorText(err)),
        );
      }
    }
    choose.disabled = false;
  }

  async function run() {
    const folder = dir.value.trim();
    if (folder === "") return;
    go.disabled = true;
    status.replaceChildren(h("p", {}, "Backing up…"));
    let r;
    try {
      r = (
        await ctx.api.write("backup.create", {
          dir: folder,
          no_attachments: !attachments.checked,
        })
      ).result;
    } catch (err) {
      go.disabled = false;
      status.replaceChildren();
      if (err instanceof ApiError && err.status !== 401) {
        status.replaceChildren(
          h("p", { class: "px-warn-text" }, errorText(err)),
        );
      }
      return;
    }
    body.replaceChildren(
      h("p", {}, "Backup written to ", h("code", {}, r.path)),
      h("p", {}, "It holds:"),
      h(
        "ul",
        {},
        [r.bundle, r.config_bundle, r.database].map((f) =>
          h("li", {}, h("code", {}, f)),
        ),
      ),
      h(
        "p",
        {},
        r.attachments
          ? "Attachments are included."
          : "Attachments are not included.",
      ),
      r.pruned?.length
        ? h(
            "div",
            {},
            h("p", {}, "Older backups deleted:"),
            h(
              "ul",
              {},
              r.pruned.map((/** @type {string} */ p) =>
                h("li", {}, h("code", {}, p)),
              ),
            ),
          )
        : null,
      ...(r.warnings ?? []).map((/** @type {string} */ w) =>
        h("p", { class: "px-warn-text" }, w),
      ),
      h(
        "div",
        { class: "px-dialog-actions" },
        h("button", { type: "button", onclick: () => dialog.close() }, "Close"),
      ),
    );
    done();
  }

  body.append(
    h(
      "form",
      {
        onsubmit: (/** @type {Event} */ e) => {
          e.preventDefault();
          void run();
        },
      },
      h("p", {}, "A backup covers both the data and the config folders."),
      h(
        "div",
        { class: "px-backup-folder" },
        h("label", { for: "px-backup-dir" }, "Folder"),
        dir,
        choose,
      ),
      h(
        "label",
        { for: "px-backup-attachments", class: "px-backup-attachments" },
        attachments,
        " Include attachments",
      ),
      status,
      h(
        "div",
        { class: "px-dialog-actions" },
        go,
        h(
          "button",
          { type: "button", onclick: () => dialog.close() },
          "Cancel",
        ),
      ),
    ),
  );
  const dialog = openDialog({ title: "Back up now", content: [body] });
  dir.focus();
}

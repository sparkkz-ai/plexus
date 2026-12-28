// Settings > Config files: every config file the user may change, with an
// editor. Saving says what the change does and asks first.

import { openDialog } from "./dialog.js";
import { h } from "./dom.js";
import { showToast } from "./toasts.js";

/**
 * @typedef {{ text: string, loosens: boolean }} Effect
 * @typedef {{ path: string, sha256: string | null, text: string, built_in_changed?: boolean, built_in_text?: string }} OpenFile
 *   `sha256` is null for a file that does not exist yet.
 */

const NEW_FILE = "+new";

/** What a file that is not there yet starts with, by its path. */
const STARTS = /** @type {Record<string, string>} */ ({
  "custom/themes.yaml": `# Your own dashboard themes. Choose them in Settings > Appearance.
# A theme takes the colours it does not name from its parent: light, dark,
# blueprint, aubergine or fern. Keep the quotes around a colour.
#
# Colours: background, surface, panel, card, text, muted, line, control,
# accent, accent-text, ok, warning, danger, info, focus, attention,
# attention-text, error, error-text

ocean:
  name: Ocean
  parent: dark
  colours:
    background: "#06202b"
    accent: "#4fd1c5"
`,
});

/** @param {Effect[]} effects */
export function effectList(effects) {
  return h(
    "ul",
    { class: "px-effects", "data-effects": "" },
    effects.map((e) =>
      h(
        "li",
        { class: e.loosens ? "px-warn-text" : null },
        e.loosens && h("strong", {}, "Less safe: "),
        e.text,
      ),
    ),
  );
}

/** @param {any} err */
const problem = (err) =>
  (err?.details?.errors ?? [])
    .map((/** @type {any} */ e) => e.message)
    .join(" ") ||
  err?.message ||
  String(err);

/** @type {{ title: string, mount: (el: HTMLElement, ctx: import("./views.js").ViewContext) => import("./views.js").Mounted }} */
export const configFilesTab = {
  title: "Config files",
  mount(el, ctx, query) {
    /** @type {OpenFile | null} */
    let open = null;
    const select = /** @type {HTMLSelectElement} */ (
      h("select", {
        "aria-label": "File",
        onchange: () => void choose(),
      })
    );
    const pathInput = /** @type {HTMLInputElement} */ (
      h("input", {
        type: "text",
        "aria-label": "Path of the new file",
        placeholder: "custom/fragments/my-notes.md",
        hidden: true,
      })
    );
    const editor = /** @type {HTMLTextAreaElement} */ (
      h("textarea", {
        "aria-label": "Text",
        class: "px-config-text",
        spellcheck: "false",
        rows: "24",
        oninput: () => update(),
      })
    );
    const status = h("p", { role: "status", class: "px-config-status" });
    const save = /** @type {HTMLButtonElement} */ (
      h(
        "button",
        {
          type: "button",
          class: "px-primary",
          "data-px-write": true,
          onclick: () => void review(editor.value),
        },
        "Review and save…",
      )
    );
    const remove = /** @type {HTMLButtonElement} */ (
      h(
        "button",
        {
          type: "button",
          "data-px-write": true,
          onclick: () => void review(null),
        },
        "Delete…",
      )
    );
    const builtIn = h("pre", { class: "px-config-built-in", tabindex: "0" });
    const notice = h(
      "div",
      { class: "px-config-notice", hidden: true },
      h("p", {}, "The built-in version changed since you wrote this."),
      h(
        "button",
        { type: "button", "data-px-write": true, onclick: () => void keep() },
        "Keep mine",
      ),
      h("details", {}, h("summary", {}, "Show the built-in version"), builtIn),
    );
    el.append(
      h(
        "p",
        { class: "px-muted" },
        "Everything Plexus reads from your config folder. Each save is checked first and kept in the folder's history. Settings for this computer only (config/local.yaml) and secrets are not shown.",
      ),
      h("div", { class: "px-config-pick" }, select, pathInput),
      notice,
      editor,
      h("div", { class: "px-config-actions" }, save, remove),
      status,
    );

    const dirty = () => open !== null && editor.value !== open.text;

    function update() {
      const isNew = open?.sha256 === null;
      save.disabled = !dirty();
      remove.hidden = isNew || open?.path === "plexus.yaml";
      pathInput.hidden = !isNew;
      notice.hidden = !open?.built_in_changed;
      builtIn.textContent = open?.built_in_text ?? "";
    }

    /** Saves the file as it is on disk, which takes the notice away. */
    async function keep() {
      if (!open) return;
      const { path, text, sha256 } = open;
      try {
        await ctx.api.write("config.saveFile", {
          path,
          text,
          base_sha256: sha256,
        });
        if (open?.path === path) open.built_in_changed = false;
        update();
        await list(path);
      } catch (err) {
        status.textContent = problem(err);
      }
    }

    /** @param {string} path */
    async function load(path) {
      const reply = await ctx.api.read("config.files", { path });
      // The user picked another file meanwhile.
      if (select.value !== path) return;
      open = reply.result.files[0];
      editor.value = open?.text ?? "";
      update();
    }

    async function choose() {
      if (dirty() && !confirm("Discard the changes you have not saved?")) {
        select.value = open?.sha256 === null ? NEW_FILE : (open?.path ?? "");
        return;
      }
      status.textContent = "";
      if (select.value === NEW_FILE) {
        open = { path: "", sha256: null, text: "" };
        editor.value = "";
        update();
        pathInput.focus();
        return;
      }
      await load(select.value).catch((err) => {
        status.textContent = problem(err);
      });
    }

    /** Checks the change, says what it does, then writes it. @param {string | null} text */
    async function review(text) {
      if (!open) return;
      const path = open.sha256 === null ? pathInput.value.trim() : open.path;
      const args = { path, text, base_sha256: open.sha256 };
      status.textContent = "";
      try {
        const { result } = await ctx.api.write("config.saveFile", {
          ...args,
          dry_run: true,
        });
        ask(args, result.effects);
      } catch (err) {
        status.textContent = problem(err);
      }
    }

    /**
     * @param {{ path: string, text: string | null, base_sha256: string | null }} args
     * @param {Effect[]} effects
     */
    function ask(args, effects) {
      const button = h(
        "button",
        {
          type: "button",
          class: "px-primary",
          "data-px-write": true,
          onclick: () => {
            dialog.close();
            void write(args);
          },
        },
        args.text === null ? "Delete" : "Save",
      );
      const dialog = openDialog({
        title: `${args.text === null ? "Delete" : "Save"} ${args.path}?`,
        content: [
          effects.length
            ? effectList(effects)
            : h("p", {}, "Only comments or layout change."),
          h(
            "div",
            { class: "px-config-actions" },
            button,
            h(
              "button",
              { type: "button", onclick: () => dialog.close() },
              "Cancel",
            ),
          ),
        ],
      });
      button.focus();
    }

    /** @param {{ path: string, text: string | null, base_sha256: string | null }} args */
    async function write(args) {
      try {
        const { result } = await ctx.api.write("config.saveFile", args);
        showToast(args.text === null ? "Deleted." : "Saved.");
        open = null;
        await list(args.text === null ? "plexus.yaml" : args.path);
        status.textContent = result.restart.length
          ? `Restart Plexus to use the new ${result.restart.join(", ")}.`
          : "In effect now.";
      } catch (err) {
        status.textContent = problem(err);
      }
    }

    /** Fills the file list; opens `path` unless a file is open. @param {string} path */
    async function list(path) {
      const reply = await ctx.api.read("config.files", {});
      const current = open?.sha256 === null ? NEW_FILE : (open?.path ?? path);
      select.replaceChildren(
        ...reply.result.files.map((/** @type {any} */ f) =>
          h(
            "option",
            { value: f.path },
            f.built_in_changed ? `${f.path} (built-in changed)` : f.path,
          ),
        ),
        h("option", { value: NEW_FILE }, "New file…"),
      );
      select.value = current;
      if (open) return;
      if (select.value === path) await load(path);
      else start(path);
    }

    /** A new file at `path`, which the user has still to save. @param {string} path */
    function start(path) {
      select.value = NEW_FILE;
      open = { path: "", sha256: null, text: "" };
      pathInput.value = path;
      editor.value = STARTS[path] ?? "";
      update();
    }

    const refetch = () =>
      void list(query?.path ?? "plexus.yaml").catch((err) => {
        status.textContent = problem(err);
      });
    update();
    refetch();
    return { refetch };
  },
};

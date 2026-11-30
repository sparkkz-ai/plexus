// Settings > Board (ux/settings.md section 1): a YAML editor of the
// `board.columns` value, checked against `board-config.schema.json` as it is
// typed, with the columns drawn beside it as the board would draw them.
// Save sends `config.set {key: board.columns, value}`; invalid text cannot be
// saved.

import { columnErrors, dumpYaml, parseYaml } from "./board-columns.js";
import { h } from "./dom.js";
import { showToast } from "./toasts.js";

/** The status columns the board draws after the work columns. */
const STATUS_TITLES = ["To do", "Active", "Waiting", "Parked", "Done"];

/**
 * A column of the preview.
 * @param {string} title
 * @param {string} [note]
 * @param {boolean} [muted]
 */
const column = (title, note, muted = false) =>
  h(
    "div",
    { class: muted ? "px-column px-muted" : "px-column" },
    h("h3", {}, title),
    note ? h("p", { class: "px-muted" }, note) : null,
  );

/** @param {any[]} columns */
function preview(columns) {
  return [
    column("Inbox", "", true),
    ...columns.map((c) =>
      column(
        c.title,
        Object.entries(c.match)
          .map(([k, v]) => `${k}: ${/** @type {string[]} */ (v).join(", ")}`)
          .join("; "),
      ),
    ),
    ...STATUS_TITLES.map((t) => column(t, "", true)),
  ];
}

/** @type {import("./settings.js").SettingsTab} */
export const boardSettingsTab = {
  title: "Board",
  mount(el, ctx) {
    const body = h("div");
    el.append(body);
    let dirty = false;

    function editor(/** @type {unknown} */ value) {
      const area = /** @type {HTMLTextAreaElement} */ (
        h("textarea", {
          id: "px-board-columns",
          rows: 18,
          spellcheck: "false",
        })
      );
      area.value = dumpYaml(value ?? []);
      const errors = h("div", { role: "alert" });
      const shown = h("div", { class: "px-board-preview" });
      /** @type {any[] | null} */
      let valid = null;
      const save = /** @type {HTMLButtonElement} */ (
        h(
          "button",
          {
            type: "button",
            "data-px-write": true,
            disabled: true,
            onclick: async () => {
              if (!valid) return;
              const done = await ctx.run(
                "config.set",
                { key: "board.columns", value: valid },
                { thing: "Work columns" },
              );
              if (done) {
                dirty = false;
                save.disabled = true;
                showToast("Work columns saved.");
              }
            },
          },
          "Save",
        )
      );

      function check() {
        try {
          const parsed = parseYaml(area.value) ?? [];
          const problems = columnErrors(parsed);
          if (problems.length > 0) {
            valid = null;
            errors.replaceChildren(
              h(
                "ul",
                {},
                problems.map((p) => h("li", {}, p)),
              ),
            );
          } else {
            valid = parsed;
            errors.replaceChildren();
            shown.replaceChildren(...preview(parsed));
          }
        } catch (err) {
          valid = null;
          errors.replaceChildren(
            h("p", {}, String(/** @type {Error} */ (err).message)),
          );
        }
        save.disabled = !dirty || valid === null;
      }

      area.addEventListener("input", () => {
        dirty = true;
        check();
      });
      check();
      return [
        h(
          "div",
          { class: "px-board-settings" },
          h(
            "div",
            { class: "px-board-editor" },
            h("label", { for: "px-board-columns" }, "Work columns (YAML)"),
            area,
            errors,
            h("div", { class: "px-dialog-actions" }, save),
          ),
          h(
            "section",
            { "aria-label": "Board preview" },
            h("h2", {}, "Preview"),
            shown,
          ),
        ),
      ];
    }

    const screen = ctx.screen({
      container: body,
      load: async () => {
        const reply = await ctx.api.read("config.show", {
          key: "board.columns",
        });
        return {
          rev: reply.rev,
          result: reply.result.values["board.columns"]?.value ?? [],
        };
      },
      render: (value) => editor(value),
    });
    void screen.refetch();
    return {
      refetch: () => {
        if (!dirty) void screen.refetch();
      },
    };
  },
};

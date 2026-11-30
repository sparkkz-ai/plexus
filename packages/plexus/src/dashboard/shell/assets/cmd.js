// Command links (ux/README.md section 2.1): `#/cmd/<command>?<args>` shows a
// confirm view with a form generated from the command's input schema and
// filled from the query. Nothing runs until Run is clicked. Only `user`
// commands are linked.

import { ApiError } from "./api.js";
import { h } from "./dom.js";
import { errorText } from "./errors.js";
import {
  commandFields,
  doneRoute,
  linkArgs,
  linkRefusal,
} from "./settings-data.js";

/**
 * @typedef {import("./views.js").ViewContext} ViewContext
 * @typedef {import("./settings-data.js").Field} Field
 * @typedef {(el: HTMLElement, fields: Field[], controls: Map<string, HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>, ctx: ViewContext) => void} Preview
 *   Draws what a command will do before Run (a package plan, a proposal, a
 *   dry run) and fills its confirm hash into `controls`.
 */

/** @type {Map<string, Preview>} */
const previews = new Map();

/**
 * Registers the preview step of a command link (`package.add`,
 * `config.applyProposal`, `storage.compactHistory`).
 * @param {string} name
 * @param {Preview} preview
 */
export function registerCommandPreview(name, preview) {
  previews.set(name, preview);
}

/**
 * @param {Field} field
 * @param {string} id
 */
function control(field, id) {
  const base = { id, name: field.name, required: field.required };
  if (field.kind === "checkbox") {
    return h("input", {
      ...base,
      type: "checkbox",
      checked: field.value === true,
    });
  }
  if (field.kind === "select") {
    return h(
      "select",
      base,
      field.required ? null : h("option", { value: "" }, ""),
      field.options.map((o) =>
        h("option", { value: o, selected: o === field.value }, o),
      ),
    );
  }
  if (field.kind === "json") {
    const area = /** @type {HTMLTextAreaElement} */ (
      h("textarea", { ...base, rows: 3 })
    );
    area.value = String(field.value);
    return area;
  }
  const input = /** @type {HTMLInputElement} */ (
    h("input", {
      ...base,
      type: field.kind,
      autocomplete: field.kind === "password" ? "off" : null,
    })
  );
  input.value = String(field.value);
  return input;
}

/**
 * A result for a person: one line per top-level field.
 * @param {unknown} result
 */
function resultView(result) {
  if (result === null || typeof result !== "object" || Array.isArray(result)) {
    return h("pre", {}, JSON.stringify(result, null, 2));
  }
  return h(
    "dl",
    {},
    Object.entries(result).flatMap(([key, value]) => [
      h("dt", {}, key),
      h("dd", {}, typeof value === "string" ? value : JSON.stringify(value)),
    ]),
  );
}

/** @type {import("./views.js").View} */
export const cmdView = {
  title: "Command",
  mount(el, route, ctx) {
    // Drawn once: a refetch (such as on returning to the tab) keeps the form.
    let drawn = false;
    const body = h("div");
    el.append(
      h("section", { class: "px-cmd", "aria-label": "Command link" }, body),
    );

    /** @param {any} command */
    function draw(command) {
      const refusal = linkRefusal(command);
      if (refusal) {
        return [
          h("h1", {}, "Command link"),
          h("p", {}, refusal),
          h("a", { href: "#/board" }, "Back to the Board"),
        ];
      }
      const fields = commandFields(command, route.query);
      /** @type {Map<string, any>} */
      const controls = new Map();
      const rows = fields.map((field) => {
        const id = `px-cmd-${field.name}`;
        const c = control(field, id);
        controls.set(field.name, c);
        return field.kind === "checkbox"
          ? h("label", { for: id }, c, ` ${field.name}`)
          : h("div", {}, h("label", { for: id }, field.name), c);
      });
      const message = h("div", { role: "alert" });
      const preview = h("div");
      const clearSecrets = () => {
        for (const field of fields) {
          if (field.kind === "password") controls.get(field.name).value = "";
        }
      };

      async function runIt() {
        /** @type {Record<string, string | boolean>} */
        const values = {};
        for (const field of fields) {
          const c = controls.get(field.name);
          values[field.name] = field.kind === "checkbox" ? c.checked : c.value;
        }
        let parsed;
        try {
          parsed = linkArgs(fields, values);
        } catch (err) {
          message.replaceChildren(
            h("p", {}, String(/** @type {Error} */ (err).message)),
          );
          return;
        }
        if (parsed.missing.length > 0) {
          message.replaceChildren(
            h("p", {}, `Fill in: ${parsed.missing.join(", ")}`),
          );
          return;
        }
        let result;
        try {
          result = (await ctx.api.write(command.name, parsed.args)).result;
        } catch (err) {
          if (err instanceof ApiError && err.status !== 401) {
            message.replaceChildren(h("p", {}, errorText(err)));
          }
          return;
        } finally {
          clearSecrets();
          for (const key of Object.keys(parsed.args)) parsed.args[key] = null;
        }
        const done = doneRoute(command.name);
        body.replaceChildren(
          h("h1", {}, command.summary),
          h("p", {}, h("code", {}, command.name), " done."),
          resultView(result),
          h("a", { href: done.hash }, done.label),
        );
      }

      const form = h(
        "form",
        {
          onsubmit: (/** @type {Event} */ e) => {
            e.preventDefault();
            void runIt();
          },
        },
        rows,
        preview,
        message,
        h(
          "div",
          { class: "px-dialog-actions" },
          h(
            "button",
            {
              type: "button",
              onclick: () => {
                location.hash = "#/board";
              },
            },
            "Cancel",
          ),
          h("button", { type: "submit", "data-px-write": true }, "Run"),
        ),
      );
      previews.get(command.name)?.(preview, fields, controls, ctx);
      return [
        h("h1", {}, command.summary),
        h("p", {}, h("code", {}, command.name)),
        form,
      ];
    }

    const screen = ctx.screen({
      container: body,
      load: () => ctx.api.read("registry.list"),
      render: (r) => {
        drawn = true;
        return draw(
          r.commands.find((/** @type {any} */ c) => c.name === route.param),
        );
      },
    });
    void screen.refetch();
    return {
      refetch: () => {
        if (!drawn) void screen.refetch();
      },
    };
  },
};

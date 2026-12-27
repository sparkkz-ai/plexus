// The host's own choices for starting a session (`host.status`
// start_options), as a form. The dashboard knows none of them: it draws what
// the host describes.

import { h } from "./dom.js";

/**
 * @typedef {object} StartOption
 * @property {string} id
 * @property {string} label
 * @property {string} [help]
 * @property {{ id: string, label: string }[]} choices
 * @property {string} value
 * @property {"host" | "user" | "project"} from
 */

/** The value of the choice that takes a setting back. */
export const INHERIT = "";

/**
 * One labelled select per option.
 * @param {StartOption[]} options
 * @param {{ inherit?: (o: StartOption) => string | null, onchange?: (id: string, value: string) => void }} [more]
 *   `inherit` gives the text of a first choice that sets nothing, or null
 *   for none; it is selected when it applies.
 */
export function optionFields(options, more = {}) {
  /** @type {Map<string, HTMLSelectElement>} */
  const selects = new Map();
  const el = h(
    "div",
    { class: "px-start-options" },
    options.map((o) => {
      const inherit = more.inherit?.(o) ?? null;
      const select = /** @type {HTMLSelectElement} */ (
        h(
          "select",
          {
            "aria-label": o.label,
            onchange: () => more.onchange?.(o.id, select.value),
          },
          inherit === null ? null : h("option", { value: INHERIT }, inherit),
          o.choices.map((c) => h("option", { value: c.id }, c.label)),
        )
      );
      select.value = o.value;
      selects.set(o.id, select);
      return h(
        "label",
        {},
        o.label,
        select,
        o.help ? h("span", { class: "px-muted" }, o.help) : null,
      );
    }),
  );
  return {
    el,
    select: (/** @type {string} */ id) => selects.get(id),
    /** The chosen values, without the options left to inherit. */
    values: () =>
      Object.fromEntries(
        [...selects]
          .map(([id, s]) => [id, s.value])
          .filter(([, value]) => value !== INHERIT),
      ),
  };
}

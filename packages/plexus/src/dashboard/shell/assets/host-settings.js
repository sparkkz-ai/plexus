// Settings > Agent host: which host runs the sessions, and how it starts the
// ones you start, for every project or one.

import { h } from "./dom.js";
import { INHERIT, optionFields } from "./host-options.js";

/** @typedef {import("./host-options.js").StartOption} StartOption */

/** @type {{ title: string, mount: (el: HTMLElement, ctx: import("./views.js").ViewContext) => import("./views.js").Mounted }} */
export const hostTab = {
  title: "Agent host",
  mount(el, ctx) {
    let project = "";
    const body = h("div", {});
    el.append(body);

    /** @param {string} id @param {string} value */
    async function save(id, value) {
      await ctx.run(
        "host.setOptions",
        {
          options: { [id]: value === INHERIT ? null : value },
          ...(project ? { project } : {}),
        },
        { thing: "the start options" },
      );
      await refetch();
    }

    async function refetch() {
      const [every, own, projects] = await Promise.all([
        ctx.api.read("host.status").then((r) => r.result),
        project
          ? ctx.api.read("host.status", { job: project }).then((r) => r.result)
          : null,
        ctx.api
          .read("job.list", { type: "project", limit: 200 })
          .then((r) => r.result.items)
          .catch(() => []),
      ]);
      /** @param {StartOption} o @param {string} value */
      const text = (o, value) => o.choices.find((c) => c.id === value)?.label;
      /** @param {StartOption} o */
      const inherit = (o) => {
        if (!own) {
          const host = /** @type {any} */ (o).default;
          return `Default (${text(o, host)})`;
        }
        const shared = every.start_options.find(
          (/** @type {StartOption} */ e) => e.id === o.id,
        );
        return `As every project (${text(o, shared?.value ?? o.value)})`;
      };
      /** @type {StartOption[]} */
      const options = (own ?? every).start_options;
      const fields = optionFields(options, { inherit, onchange: save });
      for (const o of options) {
        const set = own ? o.from === "project" : o.from !== "host";
        const select = fields.select(o.id);
        if (select) {
          if (!set) select.value = INHERIT;
          select.setAttribute("data-px-write", "");
        }
      }
      const active = document.activeElement?.getAttribute("aria-label");
      body.replaceChildren(
        h(
          "p",
          {},
          `Sessions run in ${every.name ?? "no host"} (${every.state}).`,
        ),
        h("h2", {}, "How sessions you start open"),
        ...(options.length === 0
          ? [
              h(
                "p",
                { class: "px-muted" },
                `${every.name ?? "This host"} offers no choices.`,
              ),
            ]
          : [
              h(
                "label",
                { class: "px-start-options-for" },
                "For",
                h(
                  "select",
                  {
                    "aria-label": "For",
                    onchange: (/** @type {Event} */ e) => {
                      project = /** @type {HTMLSelectElement} */ (e.target)
                        .value;
                      void refetch();
                    },
                  },
                  h("option", { value: "" }, "Every project"),
                  projects.map((/** @type {any} */ p) =>
                    h(
                      "option",
                      { value: p.id, selected: p.id === project },
                      p.title,
                    ),
                  ),
                ),
              ),
              fields.el,
              h(
                "p",
                { class: "px-muted" },
                "These apply to sessions you start from the dashboard or the command line, not to workers an orchestrator starts.",
              ),
            ]),
      );
      if (active) {
        for (const s of body.querySelectorAll("select")) {
          if (s.getAttribute("aria-label") === active) s.focus();
        }
      }
    }
    void refetch();
    return { refetch: () => void refetch() };
  },
};

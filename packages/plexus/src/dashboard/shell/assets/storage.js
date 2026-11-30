// Settings > Storage (ux/settings.md section 1.4): the size report as a
// stacked bar with a text legend, the warning threshold and the retention
// values. Also the preview of a `storage.compactHistory` command link: the
// dry run, whose plan hash the confirm sends (ux/README.md section 2.1).

import { ApiError } from "./api.js";
import { registerCommandPreview } from "./cmd.js";
import { h } from "./dom.js";
import { errorText } from "./errors.js";
import { showToast } from "./toasts.js";
import { sizeText, storageParts } from "./upkeep-data.js";

/**
 * @typedef {import("./views.js").ViewContext} ViewContext
 * @typedef {import("./upkeep-data.js").StorageReport} StorageReport
 */

/**
 * @param {string} label
 * @param {string} id
 * @param {string | number} value
 * @param {string} step
 */
function numberField(label, id, value, step) {
  const input = /** @type {HTMLInputElement} */ (
    h("input", { id, type: "number", min: step === "1" ? "1" : "0", step })
  );
  input.value = String(value);
  return { input, row: h("label", { for: id }, `${label} `, input) };
}

/**
 * @param {StorageReport} report
 * @param {Record<string, { value: unknown }>} values `config.show` retention values.
 * @param {ViewContext} ctx
 */
function draw(report, values, ctx) {
  const parts = storageParts(report);
  const bar = h(
    "div",
    { class: "px-storage-bar", "aria-hidden": "true" },
    parts.map((p) =>
      h("span", {
        class: `px-storage-${p.label}`,
        style: `width: ${(p.share * 100).toFixed(2)}%`,
      }),
    ),
  );
  const legend = h(
    "ul",
    { class: "px-storage-legend" },
    parts.map((p) =>
      h(
        "li",
        {},
        h("span", { class: `px-swatch px-storage-${p.label}` }),
        `${p.label} ${p.text}`,
      ),
    ),
  );

  const threshold = numberField(
    "Warning threshold (GB)",
    "px-storage-threshold",
    report.threshold / 1e9,
    "0.1",
  );
  async function saveThreshold() {
    const value = Number(threshold.input.value);
    if (!(value > 0)) return;
    const out = await ctx.run("config.set", {
      key: "storage.warn_size_gb",
      value,
    });
    if (out !== undefined) showToast("Warning threshold saved.");
  }

  const keys = Object.keys(values).filter((k) =>
    /^retention\.\w+_days$/.test(k),
  );
  const retention = keys.map((key) => {
    const name = key.slice("retention.".length, -"_days".length);
    const field = numberField(
      `${name} days`,
      `px-retention-${name}`,
      String(values[key].value),
      "1",
    );
    return { key, saved: String(values[key].value), ...field };
  });
  async function saveRetention() {
    let saved = 0;
    for (const r of retention) {
      if (r.input.value === r.saved || r.input.value === "") continue;
      const value = Number(r.input.value);
      const out = await ctx.run("config.set", { key: r.key, value });
      if (out === undefined) return;
      r.saved = r.input.value;
      saved++;
    }
    if (saved > 0) showToast("Retention saved.");
  }

  return [
    h(
      "p",
      { class: report.warn ? "px-warn-text" : null },
      `Data folder ${sizeText(report.total)} of ${sizeText(report.threshold)} warning threshold`,
    ),
    bar,
    legend,
    h(
      "div",
      { class: "px-field" },
      threshold.row,
      h(
        "button",
        {
          type: "button",
          "data-px-write": true,
          onclick: () => void saveThreshold(),
        },
        "Save threshold",
      ),
    ),
    h("h2", {}, "Retention (plexus.yaml)"),
    h(
      "div",
      { class: "px-retention" },
      retention.map((r) => r.row),
    ),
    h(
      "button",
      {
        type: "button",
        "data-px-write": true,
        onclick: () => void saveRetention(),
      },
      "Save retention",
    ),
    h(
      "p",
      {},
      "Reclaiming git space: run ",
      h("code", {}, "plexus compact --history"),
      " in a terminal; it prints a link to the dashboard that shows the dry run first.",
    ),
  ];
}

/** @type {import("./settings.js").SettingsTab} */
export const storageTab = {
  title: "Storage",
  mount(el, ctx) {
    const body = h("div");
    el.append(
      h("section", { class: "px-storage", "aria-label": "Storage" }, body),
    );
    const screen = ctx.screen({
      container: body,
      load: async () => {
        const [report, config] = await Promise.all([
          ctx.api.read("storage.report"),
          ctx.api.read("config.show", { key: "retention" }),
        ]);
        return {
          result: { report: report.result, values: config.result.values },
          rev: Math.max(report.rev, config.rev),
        };
      },
      render: (r) => draw(r.report, r.values, ctx),
    });
    void screen.refetch();
    // Edited values are kept rather than redrawn.
    return { refetch: () => {} };
  },
};

registerCommandPreview(
  "storage.compactHistory",
  (el, _fields, controls, ctx) => {
    const paths = controls.get("paths");
    const plan = controls.get("plan");
    if (!paths || !plan) return;
    plan.setAttribute("readonly", "");
    const box = h("div", { "data-dry-run": "" });
    async function dryRun() {
      box.replaceChildren();
      plan.value = "";
      let list;
      try {
        list = JSON.parse(paths?.value ?? "");
      } catch {
        return;
      }
      if (!Array.isArray(list) || list.length === 0) return;
      try {
        const r = (
          await ctx.api.write("storage.compactHistory", { paths: list })
        ).result;
        box.replaceChildren(
          h("h2", {}, "Dry run"),
          h("p", {}, `${r.commits_rewritten} commits rewritten`),
          h("p", {}, `${sizeText(r.bytes_reclaimable)} reclaimable`),
          h("p", {}, "Paths removed from history:"),
          h(
            "ul",
            {},
            r.paths.map((/** @type {string} */ p) =>
              h("li", {}, h("code", {}, p)),
            ),
          ),
          h(
            "p",
            { class: "px-warn-text" },
            "Run rewrites history to match this dry run.",
          ),
        );
        plan.value = r.plan_sha256;
      } catch (err) {
        if (err instanceof ApiError && err.status !== 401) {
          box.replaceChildren(h("p", { role: "alert" }, errorText(err)));
        }
      }
    }
    paths.addEventListener("change", () => void dryRun());
    el.append(box);
    void dryRun();
  },
);

// The preview of a `storage.compactHistory` command link: the dry run, whose
// plan hash the confirm sends.

import { ApiError } from "./api.js";
import { registerCommandPreview } from "./cmd.js";
import { h } from "./dom.js";
import { errorText } from "./errors.js";
import { sizeText } from "./upkeep-data.js";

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

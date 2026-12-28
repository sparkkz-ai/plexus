// File links (ux/board.md section 3.3): a button that calls `file.open` so
// the server opens the file in the user's editor, and a chip with the file's
// zone. A refusal (such as a path under `.plexus/`) shows as a toast.

import { ApiError, NetworkError, write } from "../api.js";
import { h } from "../dom.js";
import { errorText } from "../errors.js";
import { icon } from "../icons.js";
import { showToast } from "../toasts.js";
import { zoneOf } from "./model.js";

/** What each zone means, as the chip's tooltip and the Files legend. */
export const ZONE_HELP = /** @type {Record<string, string>} */ ({
  server:
    "Managed by Plexus. Change it with commands or the card; editing it in an editor may be overwritten or conflict.",
  workspace: "Yours to edit freely; Plexus does not rewrite it.",
  config: "Part of your Plexus configuration; edit it like any settings file.",
});

/**
 * A link to a file of the data folder, or of the config folder.
 * @param {string} path Relative to the folder, e.g. `jobs/node22/job.md`.
 * @param {{ folder?: "data" | "config", label?: string, icon?: keyof typeof import("../icons.js").PATHS, missing?: string, noZone?: boolean }} [options]
 *   `missing` is shown instead of the error when the file is not there;
 *   `noZone` leaves out the zone chip.
 * @returns {HTMLElement}
 */
export function fileLink(path, options = {}) {
  const folder = options.folder ?? "data";
  const zone = zoneOf(path, folder);
  const open = async () => {
    try {
      await write(
        "file.open",
        folder === "config" ? { path, folder } : { path },
      );
    } catch (err) {
      if (err instanceof NetworkError) return;
      if (err instanceof ApiError && err.status === 401) return;
      if (options.missing && err instanceof ApiError && err.status === 404) {
        showToast(options.missing);
        return;
      }
      showToast(
        err instanceof ApiError
          ? errorText({ ...err, message: err.message }, { thing: path })
          : String(err),
        { error: true },
      );
    }
  };
  return h(
    "span",
    { class: "px-file", "data-file": path },
    h(
      "button",
      {
        type: "button",
        class: "px-file-btn",
        title: path,
        onclick: () => void open(),
      },
      icon(options.icon ?? "view", 16),
      options.label ?? "Open",
    ),
    zone && !options.noZone
      ? h(
          "span",
          {
            class: "px-chip px-zone",
            "data-zone": zone,
            title: ZONE_HELP[zone],
          },
          zone,
        )
      : null,
  );
}

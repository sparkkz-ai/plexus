// P6: poll answers although the poll capability is declared absent.
import { invalid, runRawPlugin } from "../../lib/raw-plugin.js";

runRawPlugin({
  handlers: {
    poll: (params) =>
      (typeof params.cursor === "string" || params.cursor === null) &&
      Array.isArray(params.jobs) &&
      params.config !== null &&
      typeof params.config === "object"
        ? { ok: true, items: [], cursor: "c1" }
        : invalid("/cursor"),
  },
});

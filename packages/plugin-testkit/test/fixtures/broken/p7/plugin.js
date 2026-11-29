// P7: refs.get blocks the event loop, so ping cannot be answered.
import { runRawPlugin } from "../../lib/raw-plugin.js";

runRawPlugin({
  handlers: {
    "refs.get": (params) => {
      const refs = params.refs;
      if (
        !Array.isArray(refs) ||
        !refs.every(
          (r) => r && typeof r === "object" && typeof r.id === "string",
        )
      ) {
        return { ok: false, code: "invalid", reason: "refs", field: "/refs" };
      }
      const until = Date.now() + 2000;
      while (Date.now() < until) {
        // busy wait
      }
      return {
        ok: true,
        items: params.refs.map((/** @type {any} */ ref) => ({
          ref,
          ok: false,
          code: "not_found",
        })),
      };
    },
  },
});

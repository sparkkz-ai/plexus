// P3: init fails.
import { runRawPlugin } from "../../lib/raw-plugin.js";

runRawPlugin({
  handlers: {
    init: () => ({ ok: false, code: "unavailable", reason: "cannot start" }),
  },
});

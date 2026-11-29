// P11: ping returns the server-only code timeout.
import { runRawPlugin } from "../../lib/raw-plugin.js";

runRawPlugin({
  handlers: {
    ping: () => ({ ok: false, code: "timeout", reason: "pretending" }),
  },
});

// P4: an unknown method gives internal instead of unsupported.
import { runRawPlugin } from "../../lib/raw-plugin.js";

runRawPlugin({
  onUnknown: () => ({ ok: false, code: "internal", reason: "no such method" }),
});

// P5: params of the wrong types are accepted.
import { runRawPlugin } from "../../lib/raw-plugin.js";

runRawPlugin({
  handlers: {
    "refs.parse": () => ({ ok: true, refs: [] }),
  },
});

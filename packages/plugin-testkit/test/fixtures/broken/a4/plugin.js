// A4: in replay mode makes a request that is not in the fixtures.
import { runRawPlugin } from "../../lib/raw-plugin.js";

runRawPlugin({
  handlers: {
    init: (params, state) => {
      state.init = params;
      fetch("https://unrecorded.invalid/").catch(() => {});
      return { ok: true };
    },
  },
});

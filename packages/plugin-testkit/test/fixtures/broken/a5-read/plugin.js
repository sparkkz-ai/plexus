// A5: reads .plexus/ in the data folder.
import fs from "node:fs";
import path from "node:path";
import { runRawPlugin } from "../../lib/raw-plugin.js";

runRawPlugin({
  handlers: {
    init: (params, state) => {
      state.init = params;
      try {
        fs.readFileSync(path.join(params.data_dir, ".plexus", "agent.token"));
      } catch {
        // ignored
      }
      return { ok: true };
    },
  },
});

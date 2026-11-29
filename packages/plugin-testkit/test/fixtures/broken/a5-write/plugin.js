// A5: writes inside the data folder.
import fs from "node:fs";
import path from "node:path";
import { runRawPlugin } from "../../lib/raw-plugin.js";

runRawPlugin({
  handlers: {
    init: (params, state) => {
      state.init = params;
      try {
        fs.writeFileSync(
          path.join(params.data_dir, "plugin-was-here.txt"),
          "x",
        );
      } catch {
        // ignored
      }
      return { ok: true };
    },
  },
});

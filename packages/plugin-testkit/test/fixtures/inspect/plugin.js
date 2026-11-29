// Reports how it was launched on stderr (names only, never secret values).
import fs from "node:fs";
import { runRawPlugin } from "../lib/raw-plugin.js";

runRawPlugin({
  handlers: {
    init: (params, state) => {
      state.init = params;
      const report = {
        env: Object.keys(process.env).sort(),
        pluginId: process.env.PLEXUS_PLUGIN_ID,
        protocol: process.env.PLEXUS_PROTOCOL,
        pluginDir: process.env.PLEXUS_PLUGIN_DIR,
        pluginDirExists: fs.existsSync(process.env.PLEXUS_PLUGIN_DIR ?? ""),
        cwd: process.cwd(),
        argv: process.argv.slice(2),
        secretNames: Object.keys(params.secrets).sort(),
      };
      process.stderr.write(`${JSON.stringify(report)}\n`);
      return { ok: true };
    },
  },
});

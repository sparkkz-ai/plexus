// P2: describe makes an HTTP request before init.
import { runRawPlugin } from "../../lib/raw-plugin.js";

runRawPlugin({
  handlers: {
    describe: () => {
      fetch("https://example.invalid/describe").catch(() => {});
      return {
        ok: true,
        id: process.env.PLEXUS_PLUGIN_ID,
        interface: "integration",
        protocol: 1,
        version: "0.0.1",
        capabilities: { refs: true, poll: false, actions: false },
        max_concurrency: 2,
      };
    },
  },
});

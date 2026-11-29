// P9: after shutdown the process does not exit when stdin closes.
import { runRawPlugin, stayAlive } from "../../lib/raw-plugin.js";

runRawPlugin({
  onEnd: (state) => {
    if (state.shutdown) stayAlive();
    else process.exit(0);
  },
});

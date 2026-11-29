// P10: without shutdown the process does not exit when stdin closes.
import { runRawPlugin, stayAlive } from "../../lib/raw-plugin.js";

runRawPlugin({
  onEnd: (state) => {
    if (state.shutdown) process.exit(0);
    else stayAlive();
  },
});

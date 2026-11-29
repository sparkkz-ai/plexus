// P8: two requests read together get each other's ids.
import { runRawPlugin } from "../../lib/raw-plugin.js";

runRawPlugin({
  onBatch: (msgs, handle) => {
    if (msgs.length >= 2) {
      const [a, b, ...rest] = msgs;
      handle({ ...a, id: b.id });
      handle({ ...b, id: a.id });
      for (const msg of rest) handle(msg);
      return;
    }
    for (const msg of msgs) handle(msg);
  },
});

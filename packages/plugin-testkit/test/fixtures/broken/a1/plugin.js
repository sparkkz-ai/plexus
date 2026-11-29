// A1: ping responses carry a field the response schema forbids.
import { runRawPlugin, writeMessage } from "../../lib/raw-plugin.js";

runRawPlugin({
  handlers: {
    ping: (_params, _state, msg) => {
      writeMessage({
        jsonrpc: "2.0",
        id: msg.id,
        result: { ok: true },
        extra: 1,
      });
      return undefined;
    },
  },
});

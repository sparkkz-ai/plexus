// A3: writes a secret value to stderr.
import { runRawPlugin } from "../../lib/raw-plugin.js";

runRawPlugin({
  handlers: {
    init: (params, state) => {
      state.init = params;
      process.stderr.write(`token is ${params.secrets.broken_token}\n`);
      return { ok: true };
    },
  },
});

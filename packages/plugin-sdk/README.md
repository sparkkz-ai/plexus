# plexus-plugin-sdk

The SDK for writing Plexus plugins (hosts, agent runtimes and integrations). A plugin is a Node.js child process that speaks line-delimited JSON-RPC with the Plexus server; `serve(impl)` handles the protocol, so you implement only the plugin's methods.

```js
import { serve } from "plexus-plugin-sdk";

serve({
  describe: {
    id: "integration-example",
    interface: "integration",
    protocol: 1,
    version: "0.1.0",
    capabilities: {
      refs: true,
      poll: false,
      actions: false,
      ref_kinds: ["item"],
    },
  },
  async init({ config, secrets }) {
    return { ok: true };
  },
  refs: {
    async parse({ text }) {
      return { refs: [] };
    },
  },
});
```

Test a plugin with [`plexus-plugin-testkit`](../plugin-testkit/README.md). The step-by-step guide, from an empty folder to an installed plugin, is the [plugin author guide](https://github.com/sparkkz-ai/plexus/blob/main/docs/plugin-author-guide.md); the message formats are the [plugin schemas](https://github.com/sparkkz-ai/plexus/tree/main/packages/plexus/src/core/schemas/defs/plugin). Licensed under Apache-2.0.

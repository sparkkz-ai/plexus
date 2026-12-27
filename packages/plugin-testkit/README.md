# plexus-plugin-testkit

The contract test kit for Plexus plugins, and the fake host, runtime and integration plugins the Plexus tests use. Run it against a plugin folder (one that holds a `plexus-extension.yaml`):

```sh
node packages/plugin-testkit/bin/plexus-plugin-testkit.js <plugin folder>            # run the contract scenarios
node packages/plugin-testkit/bin/plexus-plugin-testkit.js <plugin folder> --record   # record fixtures against the real service first
```

It prints a TAP stream and exits 0 only when every test passes. A test reported as skipped needs scenario input (`test/scenarios.yaml`, `test/config.yaml`, `test/secrets.yaml` and recorded fixtures in the plugin folder). The [bundled plugins](https://github.com/sparkkz-ai/plexus/tree/main/packages/plexus/plugins) have worked examples of these files in their `test/` folders; the [plugin author guide](https://github.com/sparkkz-ai/plexus/blob/main/docs/plugin-author-guide.md) walks through a first run. Licensed under Apache-2.0.

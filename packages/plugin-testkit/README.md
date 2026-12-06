# plexus-plugin-testkit

The contract test kit for Plexus plugins, and the fake host, runtime and integration plugins the Plexus tests use. Run it against a plugin folder (one that holds a `plexus-extension.yaml`):

```sh
npx plexus-plugin-testkit <plugin folder>            # run the contract scenarios
npx plexus-plugin-testkit <plugin folder> --record   # record fixtures against the real service first
```

It prints a TAP stream and exits 0 only when every test passes. A test reported as skipped needs scenario input (`test/scenarios.yaml`, `test/config.yaml`, `test/secrets.yaml` and recorded fixtures in the plugin folder). The scenarios are defined in [`spec/plugin/contract-tests.md`](https://github.com/sparkkz-ai/plexus/blob/main/spec/plugin/contract-tests.md); the [plugin author guide](https://github.com/sparkkz-ai/plexus/blob/main/docs/plugin-author-guide.md) walks through a first run. Licensed under Apache-2.0.

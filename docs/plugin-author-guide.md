# Plexus plugin author guide

Steps from an empty folder to an installed integration plugin. The example adds read-only refs for a fictional status page at `status.example.com`. The plugin rules are in `spec/plugin/`; each step names the section that defines it.

**1. Create the package.**

```sh
mkdir integration-statuspage && cd integration-statuspage
npm init -y
npm install plexus-plugin-sdk
```

**2. Write the manifest** (plugin/README.md 2.2). `plexus-extension.yaml`:

```yaml
id: integration-statuspage
version: 0.1.0
description: Status page incidents as refs
requires: {plexus: ">=1.0 <2"}
plugins:
  - {id: integration-statuspage, interface: integration, entry: {node: src/index.js}}
config_schema: config.schema.json
secrets: [{name: statuspage_token, description: "Read-only API token"}]
```

**3. Write the config schema** (plugin/layers.md 4). `config.schema.json`:

```json
{"$schema": "https://json-schema.org/draft/2020-12/schema", "type": "object",
 "required": ["page_id"], "additionalProperties": false,
 "properties": {"page_id": {"type": "string"}}}
```

**4. Implement the plugin** (plugin/README.md 5, plugin/integration.md 2). `src/index.js`:

```js
import { serve } from "plexus-plugin-sdk";
let cfg, token;
const RE = /https:\/\/status\.example\.com\/incidents\/([a-z0-9]+)/g;
serve({
  describe: { id: "integration-statuspage", interface: "integration", protocol: 1, version: "0.1.0",
              capabilities: { refs: true, poll: false, actions: false, ref_kinds: ["incident"] } },
  async init({ config, secrets }) { cfg = config; token = secrets.statuspage_token; return { ok: true }; },
  refs: {
    async parse({ text }) {
      const ids = [...new Set([...text.matchAll(RE)].map(m => m[1]))];
      return { refs: ids.map(id => ({ system: "statuspage", kind: "incident", id })) };
    },
    async get({ refs }, ctx) {
      const items = [];
      for (const ref of refs) {
        const r = await ctx.http(`https://api.status.example.com/pages/${cfg.page_id}/incidents/${ref.id}`,
                                 { headers: { authorization: `Bearer ${token}` } });
        if (r.status === 404) { items.push({ ref, ok: false, code: "not_found" }); continue; }
        const i = await r.json();
        items.push({ ref, ok: true, title: i.name, url: i.shortlink,
                     state: i.resolved_at ? "closed" : "active", state_label: i.status });
      }
      return { items };
    }
  }
});
```

**5. Record fixtures and write scenarios** (plugin/contract-tests.md 3, 4). Run once against the real API with recording on:

```sh
npx plexus-plugin-testkit . --record
```

This writes `test/fixtures/integration-statuspage/http.json`. Add `test/config.yaml` (`{integration-statuspage: {page_id: abc}}`), `test/secrets.yaml` (`{statuspage_token: fake}`) and `test/scenarios.yaml` with `refs.parse` samples.

**6. Run the contract kit** (plugin/contract-tests.md 5).

```sh
npx plexus-plugin-testkit .
```

Fix every failure. Tests reported as skipped need scenario input.

**7. Install** (plugin/README.md 2.6). Installing needs the user credential, so it happens in the dashboard. The command prints the dashboard link:

```sh
plexus package add ./integration-statuspage
```

The dashboard shows the install preview: the plugin, its interface and the secret it will receive. Confirm it, then set `statuspage_token` on the dashboard's Secrets page (`plexus secret set statuspage_token` prints that link). Set `plugins.integration-statuspage.page_id` in `config/settings.yaml` in the config folder.

**8. Check.** `plexus doctor` shows the plugin `ready`, the layer each config value came from, and no missing secret. Paste an incident URL as a ref on a job; the card chip shows its title and state.

**9. Publish** (optional). Publish to npm with provenance (`npm publish --provenance`). Users install it with `plexus package add integration-statuspage`.

To add actions, implement `actions.list`, `validate`, `preview` and `send` (plugin/integration.md 4), add `actions.valid`, `actions.invalid` and `actions.send` scenarios, and add any CLI write commands your system has to `agent_policy` (plugin/runtime.md 4.1).

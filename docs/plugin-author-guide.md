# Plexus plugin author guide

Steps from an empty folder to an installed integration plugin. The example adds read-only refs for a fictional status page at `status.example.com`. The exact shape of the manifest and of every message is in the JSON schemas in [`packages/plexus/src/core/schemas/defs/plugin/`](../packages/plexus/src/core/schemas/defs/plugin/), the contract kit checks a plugin against them, and the bundled plugins in [`packages/plexus/plugins/`](../packages/plexus/plugins/) are working examples.

**1. Create the package.**

```sh
mkdir integration-statuspage && cd integration-statuspage
npm init -y
npm install plexus-plugin-sdk
```

**2. Write the manifest** (`extension-manifest.schema.json`). `plexus-extension.yaml`:

```yaml
id: integration-statuspage
version: 0.1.0
description: Status page incidents as refs
plugins:
  - {id: integration-statuspage, interface: integration, entry: {node: src/index.js}}
config_schema: config.schema.json
secrets: [{name: statuspage_token, description: "Read-only API token"}]
```

**3. Write the config schema**. The dashboard draws a settings form for your plugin from this file (strings, numbers, booleans, enums, lists of scalars, nested objects and key/value maps; `description` becomes the help text, `default` the placeholder, `required` is marked; anything else becomes a YAML box), and shows your declared `secrets` as Set, Replace and Remove rows, so write clear descriptions. `config.schema.json`:

```json
{"$schema": "https://json-schema.org/draft/2020-12/schema", "type": "object",
 "required": ["page_id"], "additionalProperties": false,
 "properties": {"page_id": {"type": "string"}}}
```

**4. Implement the plugin** (`integration.schema.json`). `src/index.js`:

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

**5. Record fixtures and write scenarios**. The contract kit is part of the Plexus repository, not an npm package: clone it, run `npm ci` in it, and use its path for `<plexus>` below. Run the kit once against the real API with recording on:

```sh
node <plexus>/packages/plugin-testkit/bin/plexus-plugin-testkit.js . --record
```

This writes `test/fixtures/integration-statuspage/http.json`. Add `test/config.yaml` (`{integration-statuspage: {page_id: abc}}`), `test/secrets.yaml` (`{statuspage_token: fake}`) and `test/scenarios.yaml` with `refs.parse` samples.

**6. Run the contract kit**.

```sh
node <plexus>/packages/plugin-testkit/bin/plexus-plugin-testkit.js .
```

Fix every failure. Tests reported as skipped need scenario input.

**7. Install**. Installing needs the user credential, so it happens in the dashboard. The command prints the dashboard link:

```sh
plexus package add ./integration-statuspage
```

The dashboard shows the install preview: the plugin, its interface and the secret it will receive. Confirm it, then set `statuspage_token` on the dashboard's Secrets page (`plexus secret set statuspage_token` prints that link). Set `page_id` in Settings > Plugins > `integration-statuspage` > Settings, or as `plugins.integration-statuspage.page_id` in `config/settings.yaml` in the config folder.

**8. Check.** `plexus doctor` shows the plugin `ready`, the layer each config value came from, and no missing secret. Paste an incident URL as a ref on a job; the card chip shows its title and state.

**9. Share it** (optional). Push the folder to a git repository. Others install it with its address, and a branch or tag if they want a fixed version: `plexus package add https://git.example.com/me/integration-statuspage.git#v0.1.0`. Plexus clones it and installs the npm dependencies its `package.json` names, without running any script; a package that brings its own `node_modules` is taken as it is.

To add actions, implement `actions.list`, `validate`, `preview` and `send` (`integration.schema.json`), add `actions.valid`, `actions.invalid` and `actions.send` scenarios, and add any CLI write commands your system has to `agent_policy`.

**Start options** (host plugins). A host can offer its own choices for starting a session, such as a tab or a window. List them in `describe` under `capabilities.start_options`, each with an `id`, a `label`, two or more `choices` and a `default`:

```js
start_options: [
  {
    id: "open_in",
    label: "Open in",
    choices: [{ id: "tab", label: "A tab" }, { id: "window", label: "A window" }],
    default: "tab",
  },
]
```

`spawn` then receives a value for each in `options` (`{ open_in: "window" }`). Plexus draws the form in the start dialog and in Settings > Agent host, and keeps the user's default and any project's own value, so a new option needs no change outside the plugin. Values you stop offering are ignored. `spawn` also gets `foreground: true` when the user started the session themselves, so you can bring it forward then and not for a worker an agent starts.

**Coming to the front** (host plugins). On Windows a background program cannot raise a window, so a command that focuses your host does nothing there. If your host has a link scheme of its own, return `link: "myhost://..."` from `spawn` (when it should come forward) and from `focus`. The dashboard opens it in the user's browser, which may raise your host. Web links are refused.

**Browser sign-in** (optional, integrations only). If the system uses OAuth with PKCE, add an `x-oauth` key to the package manifest instead of asking the user to paste a token. Plexus runs the flow (a one-shot listener on `127.0.0.1`, state check, five minute limit), stores the tokens, refreshes the access token before it expires and restarts the plugin with the new one:

```yaml
secrets:
  - { name: chat_token, description: "Set by Sign in" }
  - { name: chat_refresh_token, required: false }
plugins:
  - { id: integration-chat, interface: integration, entry: { node: src/index.js }, secrets: [chat_token] }
x-oauth:
  authorize_url: https://chat.example/oauth/authorize
  token_url: https://chat.example/oauth/token
  scopes_default: [read]
  client_id_config: oauth_client_id   # a setting under plugins.integration-chat
  secret: chat_token                  # the plugin receives this in init.secrets
  refresh_secret: chat_refresh_token  # the plugin never receives this
  # optional: scopes_config, client_secret (a secret name), config_from_token: { member_id: user_id }
```

URLs must be `https` (or `http` on a loopback host) and every secret named must be declared by the package. The token endpoint is called with a form body and may answer `{access_token, refresh_token, expires_in, user_id}`; a failed refresh keeps the old token, so the plugin meets the service's refusal and returns `unauthorized`. Settings > Plugins then shows Sign in and Sign out for the plugin.

**Instruction text for hosts and runtimes** (host and runtime plugins). A plugin can teach the agents that run on it by declaring `fragments:` in its manifest (`- { file: fragments/worker.md, roles: [worker] }`). Plexus adds them to the role text of the selected host and runtime, and of every enabled plugin; for example the Orca host's worker fragment tells a worker to run `plexus session register --role worker` first, because Orca does not pass the session token to the worker. A fragment can also list `job_types: [...]` and `modes: [...]` (`standard`, `interactive`, `yolo`) beside `roles`; it then loads only for a session whose job has one of those types and whose run has one of those modes. A fragment that is not declared in the manifest is never loaded.

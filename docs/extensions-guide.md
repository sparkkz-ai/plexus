# Extensions guide

You can add to Plexus without changing it. This guide starts with which kind of extension you need, then builds an integration for a new service from start to finish.

## Choose the smallest thing that works

| You want to | Use | Where it goes |
|---|---|---|
| Change how your agents work | A [fragment, or your own version of a skill or role](user-guide.md#tell-the-orchestrator-how-you-triage-the-playbook) | `custom/` in your config folder |
| Add a kind of job, with its own fields and sections | A [job type](#job-types) | `custom/job-types/` |
| Change the colours | A [theme](theme-guide.md) | `custom/themes.yaml` |
| Bring in work from a service, or let agents send to it | An [integration plugin](#build-an-integration) | A package |
| Bring in work from a service that has no API you can use | A [source run by an agent](#other-things-a-package-can-hold) | A package |
| Run agent sessions in another app, or use another coding agent | A [host or runtime plugin](#agent-hosts-and-runtimes) | A package |
| Share any of these with other people | A [package](#share-it) | A folder or a git repository |

You can also ask an agent to do it. The `extend` skill teaches it everything here: "Write a Plexus integration for our status page."

## Job types

A file in `custom/job-types/`, named after the type. This one, `incident.yaml`, adds a type with one field and two sections:

```yaml
name: incident
title: Incident
description: Something is broken and people are waiting.
fields:
  type: object
  properties:
    severity: { type: string, enum: [low, high] }
sections:
  - { name: Timeline, mode: append }
  - { name: Cause, mode: replace }
```

Agents add entries to an `append` section and rewrite a `replace` section. `plexus job-type list` shows every type.

## Build an integration

The example connects a made-up status page at `status.example.com`. It shows incidents on cards, brings new ones in, and lets agents comment on them after you approve. It is complete, and it passes the test kit.

A plugin is a small Node program that Plexus starts and talks to. The SDK handles the talking, so you write only the functions. You need a clone of the Plexus repository with `npm ci` run in it. If you followed the [quickstart](quickstart.md), that is `~/plexus/app`, which is used below.

### 1. Make the folder

```sh
mkdir integration-statuspage
cd integration-statuspage
npm init -y
npm pkg set type=module
npm install --install-links $HOME/plexus/app/packages/plugin-sdk
```

The SDK is not on npm yet. `--install-links` puts a real copy in `node_modules`, which goes with your plugin wherever it is installed.

### 2. Describe it

`plexus-extension.yaml` says what the package holds:

```yaml
id: integration-statuspage
version: 0.1.0
description: Status page incidents on the board
plugins:
  - id: integration-statuspage
    interface: integration
    entry: { node: src/index.js }
config_schema: config.schema.json
secrets:
  - { name: statuspage_token, description: "API token that can read incidents and add comments" }
```

The `id` of an integration plugin starts with `integration-`. A secret that is not always needed gets `required: false`.

To let the user add more of a secret, each with a name, give it `named`:

```yaml
secrets:
  - name: chat_token
    required: false
    named:
      settings: [token, accounts.*.token]   # the settings that hold a name
      reserved: [none]                      # names that mean something else there
```

The token the user calls `work` is stored as `chat_token_work`, and the plugin receives it under that name in `init`. A plugin never receives a name that does not start with a secret it declares.

### 3. List its settings

Plexus draws the settings form from `config.schema.json`. Each `description` becomes the help text, each `default` the placeholder, and `required` is marked:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "required": ["base_url"],
  "additionalProperties": false,
  "properties": {
    "base_url": {
      "type": "string",
      "description": "Address of the status page, such as https://status.example.com"
    }
  }
}
```

Text, numbers, switches, choices, lists and simple maps get proper fields. Anything else gets a small YAML box.

### 4. Write the plugin

`src/index.js`:

```js
import {
  fail,
  invalid,
  isText,
  retryAfterSeconds,
  schemaError,
  serve,
} from "plexus-plugin-sdk";

const SYSTEM = "statuspage";
let base = "";
let token = "";

/** Calls the service: `{body}`, or `{failed}` with an answer for Plexus. */
async function call(ctx, path, options = {}) {
  let res;
  try {
    res = await ctx.http(`${base}/api${path}`, {
      ...options,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
    });
  } catch {
    return { failed: fail("unavailable", "The status page did not answer") };
  }
  if (res.ok) return { body: await res.json() };
  if (res.status === 401)
    return { failed: fail("unauthorized", "The token was refused") };
  if (res.status === 404)
    return { failed: fail("not_found", "There is no such incident") };
  if (res.status === 429)
    return {
      failed: {
        ...fail("rate_limited", "Too many requests"),
        retry_after_s: retryAfterSeconds(res) ?? 60,
      },
    };
  return { failed: fail("unavailable", `The status page answered ${res.status}`) };
}

const refOf = (id) => ({ system: SYSTEM, kind: "incident", id });

const COMMENT = {
  name: "incident.comment",
  summary: "Comment on an incident",
  target_schema: {
    type: "object",
    required: ["incident"],
    additionalProperties: false,
    properties: { incident: { type: "string", minLength: 1 } },
  },
};

/** What is wrong with a draft's shape, or null. */
function draftError({ action, target, content } = {}) {
  if (action !== COMMENT.name) return invalid("Unknown action", "/action");
  const e = schemaError(COMMENT.target_schema, target, "/target");
  if (e) return invalid(e.reason, e.field);
  if (!isText(content)) return invalid("Write a comment", "/content");
  return null;
}

serve({
  describe: {
    id: "integration-statuspage",
    interface: "integration",
    protocol: 1,
    version: "0.1.0",
    capabilities: { refs: true, poll: true, actions: true, ref_kinds: ["incident"] },
  },

  async init({ config, secrets }) {
    base = String(config.base_url ?? "").replace(/\/+$/, "");
    token = secrets.statuspage_token ?? "";
    if (!base) return invalid("base_url must be set", "/config/base_url");
    if (!token) return fail("unauthorized", "The secret statuspage_token is not set");
    return { ok: true };
  },

  refs: {
    // Finds incident links in text. No network calls here.
    async parse({ text }) {
      if (typeof text !== "string") return invalid("text must be text", "/text");
      const ids = [...text.matchAll(/\/incidents\/([a-z0-9-]+)/g)]
        .filter((m) => text.slice(0, m.index).endsWith(base))
        .map((m) => m[1]);
      return { ok: true, refs: [...new Set(ids)].map(refOf) };
    },

    // The title, link and state the cards show.
    async get({ refs }, ctx) {
      if (!Array.isArray(refs)) return invalid("refs must be a list", "/refs");
      const items = [];
      for (const ref of refs) {
        const r = await call(ctx, `/incidents/${ref.id}`);
        if (r.failed) {
          if (r.failed.code !== "not_found") return r.failed;
          items.push({ ref, ok: false, code: "not_found" });
          continue;
        }
        const { title, status, url } = r.body;
        const state = status === "resolved" ? "closed" : "active";
        items.push({ ref, ok: true, title, url, state, state_label: status });
      }
      return { ok: true, items };
    },
  },

  // New and changed incidents. Plexus keeps the cursor between polls.
  async poll({ cursor }, ctx) {
    if (cursor !== null && typeof cursor !== "string")
      return invalid("cursor must be text or null", "/cursor");
    const since = cursor ? `?since=${encodeURIComponent(cursor)}` : "";
    const r = await call(ctx, `/incidents${since}`);
    if (r.failed) return r.failed;
    const items = r.body.map((i) => ({
      key: i.id,
      kind: "alert",
      title: i.title,
      url: i.url,
      updated: i.updated,
      refs: [refOf(i.id)],
      // The first poll only takes stock: it reports no events.
      ...(cursor && { event: { type: i.status, text: `Now ${i.status}` } }),
    }));
    const latest = r.body.map((i) => i.updated).sort().at(-1);
    return { ok: true, items, cursor: latest ?? cursor ?? "" };
  },

  actions: {
    async list() {
      return { ok: true, actions: [COMMENT] };
    },

    // Checks a draft. Never sends anything.
    async validate(draft, ctx) {
      const wrong = draftError(draft);
      if (wrong) return wrong;
      const r = await call(ctx, `/incidents/${draft.target.incident}`);
      if (r.failed?.code === "not_found")
        return invalid(r.failed.reason, "/target/incident");
      return r.failed ?? { ok: true };
    },

    // What the user sees before approving.
    async preview(draft) {
      const wrong = draftError(draft);
      if (wrong) return wrong;
      const { target } = draft;
      return {
        ok: true,
        preview: {
          title: "Comment on an incident",
          target_label: `Incident ${target.incident}`,
          url: `${base}/incidents/${target.incident}`,
        },
      };
    },

    // Runs once, after the user approves. `id` lets the service refuse a repeat.
    async send(draft, ctx) {
      const wrong = draftError(draft);
      if (wrong) return wrong;
      const { id, target, content } = draft;
      const r = await call(ctx, `/incidents/${target.incident}/comments`, {
        method: "POST",
        body: JSON.stringify({ id, text: content }),
      });
      return r.failed ?? { ok: true, url: r.body.url };
    },
  },
});
```

What each function is for:

| Function | Called | Must |
|---|---|---|
| `init` | At start | Check the settings and secrets |
| `refs.parse` | Whenever text may hold links | Be quick, and make no network calls |
| `refs.get` | To show a card's pill, and every half hour | Answer for every reference it is given |
| `poll` | On the schedule | Return what changed since `cursor`, with no events the first time |
| `actions.list` | At start | Describe each action and its target |
| `actions.validate` | When an agent drafts, and again before sending | Check, and send nothing |
| `actions.preview` | When an agent drafts | Say in words what will happen |
| `actions.send` | Once, after approval | Send exactly what it was given |

Leave out what you do not need: set `refs`, `poll` or `actions` to `false` under `capabilities` and drop its functions.

Rules that the test kit checks:

- Answer `{ ok: true, ... }`, or a failure from `fail(code, reason)` or `invalid(reason, field)`. Use `unauthorized`, `not_found`, `rate_limited` or `unavailable` where they fit.
- Check what you are given. Input of the wrong type gets `invalid`.
- Use `ctx.http` for the network and `ctx.exec` for commands, so that tests can replay them. If a command prints a secret, pass `{ secretOutput: "<name>" }` so that logs and recordings hide it. `{ timeoutMs }` stops a command that takes too long; its result then has `timedOut: true`.
- If part of an integration cannot work until the user acts, such as one account of several, return `problems: ["<what to do>"]` from `init` and `poll` beside `ok: true`. The settings page and `plexus doctor` show them until a poll leaves them out.
- Never write a secret to the log.

The full message formats are the JSON schemas in [`schemas/defs/plugin`](../packages/plexus/src/core/schemas/defs/plugin/). The [bundled plugins](../packages/plexus/plugins/) are larger examples.

### 5. Test it

The test kit runs your plugin against saved answers from the service. Give it three files in `test/`. Settings, in `config.yaml`:

```yaml
integration-statuspage:
  base_url: https://status.example.com
```

A made-up token, in `secrets.yaml`:

```yaml
statuspage_token: not-a-real-token
```

And what to try, in `scenarios.yaml`:

```yaml
integration-statuspage:
  refs.parse:
    - text: "Down again: https://status.example.com/incidents/abc1"
      refs: [{ system: statuspage, kind: incident, id: abc1 }]
    - text: "Nothing to see here"
      refs: []
  refs.get:
    - refs:
        - { system: statuspage, kind: incident, id: abc1 }
        - { system: statuspage, kind: incident, id: gone }
  poll:
    - { cursor: null }
    - { cursor: "$previous" }
  actions.valid:
    - { action: incident.comment, target: { incident: abc1 }, content: "Looking into it." }
  actions.invalid:
    - { action: incident.comment, target: { incident: gone }, content: "Hello", field: /target/incident }
  actions.send:
    - { action: incident.comment, target: { incident: abc1 }, content: "Looking into it.", request: 6 }
```

The saved answers go in `test/fixtures/integration-statuspage/http.json`. Each one is used once, in order:

```json
{
  "interactions": [
    {
      "request": {
        "method": "GET",
        "url": "https://status.example.com/api/incidents/abc1"
      },
      "response": {
        "status": 200,
        "headers": { "content-type": "application/json" },
        "body": {
          "id": "abc1",
          "title": "Checkout is slow",
          "status": "investigating",
          "url": "https://status.example.com/incidents/abc1",
          "updated": "2026-12-01T09:30:00.000Z"
        }
      }
    }
  ]
}
```

`request: 6` in the scenarios is the position of the request that sends the comment, counting from 0.

Run the kit:

```sh
node $HOME/plexus/app/packages/plugin-testkit/bin/plexus-plugin-testkit.js .
```

Fix each `not ok`. A missing answer is named, with the address the plugin asked for. A skipped test only means the scenarios do not cover it.

**Record the answers.** Add `--record` to call the real service and save what it says, with secrets removed. Put real settings and a real token in `test/` first, and take the token out afterwards.

> **Warning:** recording calls the service for real, and that includes every action under `actions.send`. Take those out, or point them at something harmless.

### 6. Install it

```sh
plexus package add ./integration-statuspage
```

This prints a dashboard link, because only you can install something. The page lists what the package adds, and the secrets it will receive. Press **Install**, then:

1. Run `plexus restart`. A newly installed plugin starts with the server.
2. In Settings > **Plugins and packages**, press **Settings** on it. Fill in `base_url`, set the token, and press **Restart**.
3. Check that it says `ready`. If not, the reason and its log file are shown under it.

Press the refresh button at the top of the page. New incidents appear under **To triage**.

Its actions ask you first. Change that in Settings > **Send policy**, like any other integration's.

**After a change,** raise `version` in `plexus-extension.yaml`, install it again the same way, and restart. The same version again changes nothing.

## Share it

Push the folder to a git repository, `node_modules` included for now, because the SDK is not on npm yet. Others install it by address, with a branch or tag after `#`:

```sh
plexus package add https://git.example.com/me/integration-statuspage.git#v0.1.0
```

Plexus copies the package, runs none of its install scripts, and shows what it adds before anything is installed. Still, a plugin is a program that runs on your computer with your rights. Install only what you trust.

## Other things a package can hold

A package does not need a plugin. Each of these is a key in `plexus-extension.yaml`:

| Key | Holds |
|---|---|
| `skills` | Skill folders, each with a `SKILL.md`. One with the name of a built-in skill replaces it. |
| `fragments` | Text added to the instructions of the `roles` it names, and only for some `job_types` or `modes` if you list them |
| `job_types` | Job type files, as above |
| `schedules` | Sources run by an agent: a skill and a prompt, run every `interval` or at a `cron` time by a session that can only read and add inbox items |
| `dashboard` | A card drawn your own way (`cardRenderer`), or an extra entry on a card's menu (`action`) |
| `agent_policy` | Commands and MCP tools agents may not use |

Paths are inside the package.

**`agent_policy`.** If agents could reach your service another way, such as a command line tool or an MCP server, refuse its write commands here so that they go through your integration:

```yaml
agent_policy:
  - { action: { shell: [statusctl, comment] }, effect: deny, unless_direct: incident.comment }
  - { action: { mcp: statuspage, tool: add_comment }, effect: deny }
```

`unless_direct` names one of your own actions. When the user sets that action to `direct`, the command is allowed. Leave it off anything that cannot be undone.

## Browser sign-in

If the service supports OAuth with PKCE, users can press **Sign in** and never handle a token. Add this to the manifest:

```yaml
secrets:
  - { name: chat_token, description: "Set by Sign in" }
  - { name: chat_refresh_token, required: false }
plugins:
  - { id: integration-chat, interface: integration, entry: { node: src/index.js }, secrets: [chat_token] }
x-oauth:
  authorize_url: https://chat.example.com/oauth/authorize
  token_url: https://chat.example.com/oauth/token
  scopes_default: [read]
  client_id_config: oauth_client_id   # one of the plugin's own settings
  secret: chat_token                  # the plugin receives this one
  refresh_secret: chat_refresh_token  # the plugin never sees this one
```

Plexus runs the sign-in, keeps the tokens, renews them before they run out, and restarts the plugin with the new one. Optional keys are `scopes_config`, `client_secret` (the name of a secret) and `config_from_token`, which copies a value from the service's answer into a setting, such as `{ member_id: user_id }`. Addresses must be `https`.

## Agent hosts and runtimes

A **host** plugin is the app that sessions run in, such as Orca. A **runtime** plugin is the coding agent itself, such as Claude Code. They are built, tested and installed like an integration, with an `id` that starts with `host-` or `runtime-`. Start from the bundled ones and from `host.schema.json` and `runtime.schema.json`.

A host does its best with each feature and says what it can do. One that cannot open a certain session may open its window instead, and one with no windows can give the user a command to copy.

**Start options.** A host can offer its own choices for how a session opens. List them under `capabilities` in `describe`:

```js
start_options: [
  {
    id: "open_in",
    label: "Open in",
    choices: [
      { id: "tab", label: "A tab" },
      { id: "window", label: "A window" },
    ],
    default: "tab",
  },
]
```

Plexus draws the form, remembers the user's choice for every project or for one, and passes it to `spawn` in `options`. A new option needs no change to Plexus. `spawn` also gets `foreground: true` when the user started the session themselves.

**Coming to the front.** On Windows, a background program cannot raise a window. If your app has its own kind of link, return `link: "myhost://..."` from `spawn` and `focus`, and the dashboard opens it in the user's browser, which can. Web links are refused.

**Instructions.** A host or runtime can teach the agents that run on it, by listing `fragments` in its manifest. The Orca plugin does this to tell a worker how to register itself.

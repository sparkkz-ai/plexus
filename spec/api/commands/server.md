# Commands: server

Generated from `registry.json` by `tools/render.mjs`. Do not edit. Schemas, examples and common errors are in `registry.json` and `README.md`.

| Command | CLI | Effect, callers | Idempotent | Arguments | Result |
|---|---|---|---|---|---|
| `registry.list` | `plexus registry list` | read: agent, reviewer, user | yes | `group`?: string | {api, version, commands} |
| `server.stop` | `plexus stop` | user: user | no | — | {stopping} |
| `server.restart` | `plexus restart` | user: user | no | — | {restarting} |

## registry.list

The commands the caller's credential may call, with schemas.

Example:

```json
{ "input": { "group": "mail" }, "output": { "api": 1, "version": "1.0.0", "commands": [ "(5 entries)" ] } }
```

## server.stop

Stop the server cleanly.

The response is sent before shutdown starts.

Example:

```json
{ "input": {}, "output": { "stopping": true } }
```

## server.restart

Stop and start the server, for example after an update.

Example:

```json
{ "input": {}, "output": { "restarting": true } }
```


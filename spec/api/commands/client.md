# Commands: client

Generated from `registry.json` by `tools/render.mjs`. Do not edit. Schemas, examples and common errors are in `registry.json` and `README.md`.

| Command | CLI | Effect, callers | Idempotent | Arguments | Result |
|---|---|---|---|---|---|
| `init` | `plexus init` | client: local shell | yes | `data`?: string<br>`host`?: string<br>`runtime`?: string<br>`yes`?: boolean<br>`answers`?: string<br>`config`?: string<br>`login_item`?: boolean | — |
| `start` | `plexus start` | client: local shell | yes | `break_lock`?: boolean<br>`foreground`?: boolean | — |
| `mcp` | `plexus mcp` | client: local shell | yes | — | — |
| `open` | `plexus open` | client: local shell | yes | — | — |
| `restore` | `plexus restore <dir>` | client: local shell | no | `dir`: string<br>`data`?: string<br>`config`?: string | — |
| `uninstall` | `plexus uninstall` | client: local shell | yes | `yes`?: boolean | — |

## init

Create or repair the config folder, the data folder, credentials, plugins, permission files, skills and the login item. Safe to re-run.

Example:

```json
{ "input": { "yes": true }, "output": "(log of steps; exit 0)" }
```

## start

Start the server and wait until /health answers (15 s); with foreground, run it in this process.

Example:

```json
{ "input": {}, "output": "Plexus running at http://127.0.0.1:7420" }
```

## mcp

Run the MCP server on stdio.

Example:

```json
{ "input": {}, "output": "(MCP over stdio)" }
```

## open

Open the dashboard in the default browser with a one-time pairing link made with the user credential.

Example:

```json
{ "input": {}, "output": "(browser opens)" }
```

## restore

Restore a backup folder into empty data and config folders. No server may be running for the target.

Steps in cli.md section 6.3.

Example:

```json
{ "input": { "dir": "/Volumes/Backup/plexus-backup-20270303T104500", "data": "/home/dev/plexus-data" }, "output": "(exit 0)" }
```

## uninstall

Stop the server; remove the login item, permission files, skill registrations, the pointer file and both stored credentials. Keeps the data and config folders.

Example:

```json
{ "input": {}, "output": "(exit 0)" }
```


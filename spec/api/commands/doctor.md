# Commands: doctor

Generated from `registry.json` by `tools/render.mjs`. Do not edit. Schemas, examples and common errors are in `registry.json` and `README.md`.

| Command | CLI | Effect, callers | Idempotent | Arguments | Result |
|---|---|---|---|---|---|
| `doctor.run` | `plexus doctor` | read: agent, reviewer, user | yes | `only`?: string[]<br>`strict`?: boolean | {ok, findings} |

## doctor.run

Check the installation and data folder; each finding names a fix command where one exists.

Check ids are the named checks of the behaviour specification. Doctor writes nothing; each finding names the command that fixes it. When the server is down the CLI runs the checks that need no server, reading the data and config folders only, and adds a finding for the server.

Example:

```json
{ "input": {}, "output": { "ok": false, "findings": [ { "check": "backup", "severity": "warn", "message": "No backup yet", "fix": "Back up from the dashboard (Settings, Backup)" } ] } }
```


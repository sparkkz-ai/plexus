# Commands: plugins

Generated from `registry.json` by `tools/render.mjs`. Do not edit. Schemas, examples and common errors are in `registry.json` and `README.md`.

| Command | CLI | Effect, callers | Idempotent | Arguments | Result |
|---|---|---|---|---|---|
| `package.list` | `plexus package list` | read: agent, reviewer, user | yes | — | {packages} |
| `package.inspect` | `plexus package inspect <source>` | user: user | no | `source`: string | {id, version, requires, plugins, secrets, skills, job_types, plan_sha256, renderers, env_passthrough, agent_policy, schedules, overlays} |
| `package.add` | `plexus package add <source>` | user: user | keyed | `source`: string<br>`confirm`: Sha256 | Package |
| `package.remove` | `plexus package remove <id>` | user: user | yes | `id`: string | {removed} |
| `plugin.list` | `plexus plugin list` | read: agent, reviewer, user | yes | — | {plugins} |
| `plugin.enable` | `plexus plugin enable <id>` | user: user | yes | `id`: string | Plugin |
| `plugin.disable` | `plexus plugin disable <id>` | user: user | yes | `id`: string | Plugin |
| `plugin.restart` | `plexus plugin restart <id>` | user: user | no | `id`: string | Plugin |

## package.list

Installed extension packages, in install order.

Example:

```json
{ "input": {}, "output": { "packages": [] } }
```

## package.inspect

Fetch a package without enabling it and show what it would add.

plan_sha256 is the SHA-256 of the canonical JSON of the result without plan_sha256.

Errors:

- `not_found`: The source does not exist.
- `invalid`: plexus-extension.yaml is missing or invalid; details.errors lists schema errors.
- `conflict`: A plugin id is already provided by another installed package or by the core (plugin README 2.5 M5).
- `unavailable`: The download failed.

Example:

```json
{ "input": { "source": "example-team-pack@1.2.0" }, "output": { "id": "example-team-pack", "version": "1.2.0", "requires": ">=1.0 <2", "plugins": [], "secrets": [], "skills": [ "skills/release-notes" ], "job_types": [ "job-types/review.yaml" ], "renderers": [], "env_passthrough": [], "agent_policy": [], "schedules": [], "overlays": [], "plan_sha256": "(64 hex)" } }
```

## package.add

Install and enable a package whose inspect plan the user confirmed.

The dashboard runs package.inspect, shows the plan, and calls package.add with confirm set to its plan_sha256. Installing the same id and version again returns it unchanged.

Errors:

- `not_found`: The source does not exist.
- `conflict`: confirm differs from the current plan_sha256 (the package changed); details.plan holds the new plan.
- `invalid`: plexus-extension.yaml is missing or invalid (M1–M9, M11, M12; details.errors lists them), or requires does not match this Plexus version.
- `conflict`: A plugin id is already provided by another installed package or by the core (M5).
- `conflict`: A different version of the package is installed and live sessions use its plugins.
- `unavailable`: The download failed.

Example:

```json
{ "input": { "source": "example-team-pack@1.2.0", "confirm": "7d1e0c4b9a2f8e6d5c3b1a0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d" }, "output": "(Package)" }
```

## package.remove

Disable and remove a package.

Errors:

- `not_found`: The package does not exist.
- `conflict`: It supplies the selected host or runtime plugin, or plugins used by live sessions.

Example:

```json
{ "input": { "id": "example-team-pack" }, "output": { "removed": true } }
```

## plugin.list

Plugins with state, protocol and crash counts, their config schema and declared secrets.

Example:

```json
{ "input": {}, "output": { "plugins": [ { "id": "integration-github", "interface": "integration", "package": "integration-github", "version": "1.0.0", "protocol": 1, "state": "ready", "crashes_10m": 0, "last_error": null } ] } }
```

## plugin.enable

Enable a plugin and start it; resets its crash count.

Errors:

- `not_found`: The plugin does not exist.
- `invalid`: Its config fails its schema; details.errors lists them.
- `unavailable`: describe failed or reported another protocol; the plugin stays disabled with reason protocol_mismatch; details.state holds the plugin's state and details.state_reason its reason (config_invalid, init:<code>, protocol_mismatch).

Example:

```json
{ "input": { "id": "integration-github" }, "output": "(Plugin, enabled)" }
```

## plugin.disable

Stop and disable a plugin.

Errors:

- `not_found`: The plugin does not exist.
- `conflict`: It is the selected host or runtime plugin.

Example:

```json
{ "input": { "id": "integration-github" }, "output": "(Plugin, disabled)" }
```

## plugin.restart

Restart a plugin process.

Errors:

- `not_found`: The plugin does not exist.
- `conflict`: The plugin is disabled.
- `unavailable`: It failed to start; details.state holds the plugin's state and details.state_reason its reason (config_invalid, init:<code>, protocol_mismatch).

Example:

```json
{ "input": { "id": "integration-github" }, "output": "(Plugin, enabled)" }
```


# Commands: config

Generated from `registry.json` by `tools/render.mjs`. Do not edit. Schemas, examples and common errors are in `registry.json` and `README.md`.

| Command | CLI | Effect, callers | Idempotent | Arguments | Result |
|---|---|---|---|---|---|
| `config.show` | `plexus config show <key>` | read: agent, reviewer, user | yes | `key`?: string | {values} |
| `config.set` | `plexus config set <key> <value>` | user: user | yes | `key`: string<br>`value`: any<br>`layer`?: user \| local | {key, value, layer} |
| `secret.list` | `plexus secret list` | read: agent, reviewer, user | yes | — | {secrets} |
| `secret.set` | `plexus secret set <name>` | user: user | yes | `name`: string<br>`value`: string | {name, present} |
| `secret.delete` | `plexus secret delete <name>` | user: user | yes | `name`: string | {name, present} |
| `host.status` | `plexus host status` | read: agent, reviewer, user | yes | — | {host, runtime, capabilities, state} |
| `host.use` | `plexus host use <name>` | user: user | yes | `name`: string | {host} |
| `custom.list` | `plexus custom list` | read: agent, reviewer, user | yes | — | {resources, overlays} |
| `custom.propose` | `plexus custom propose` | local: agent, user | no | `paths`: string[]<br>`package`: string<br>`title`: string<br>`body`?: Markdown | Action |
| `config.propose` | `plexus config propose <name>` | local: agent | keyed | `name`: ProposalName<br>`reason`: string<br>`job`?: JobId<br>`run`?: RunId | Proposal |
| `config.applyProposal` | `plexus config apply-proposal <id>` | user: user | no | `id`: ProposalId<br>`confirm`: Sha256 | Proposal |
| `config.rejectProposal` | `plexus config reject-proposal <id>` | user: user | no | `id`: ProposalId<br>`note`: string | Proposal |
| `config.listProposals` | `plexus config list-proposals` | read: agent, reviewer, user | yes | `state`?: ProposalState[]<br>`job`?: JobId<br>`id`?: ProposalId<br>`limit`?: Limit<br>`cursor`?: Cursor<br>`name`?: ProposalName | page of Proposal |

## config.show

Merged config values with the layer each came from.

Secret values never appear; config holds secret names only. Values come from the config folder (plexus.yaml, config/settings.yaml, config/local.yaml) and the environment.

Errors:

- `not_found`: The key does not exist.

Example:

```json
{ "input": { "key": "retention.attachments_days" }, "output": { "values": { "retention.attachments_days": { "value": 90, "layer": "core" } } } }
```

## config.set

Set or remove a config value in the user or local layer, or the plexus.yaml keys proposals.custom and retention.*.

Writes config/settings.yaml (user) or config/local.yaml (local) in the config folder. The plexus.yaml keys proposals.custom and retention.* are written to plexus.yaml and the result layer is plexus.yaml. A change to a tracked file is committed to the config repository. Only the user may call it, so no agent can change these keys.

Errors:

- `invalid`: The key is in no config schema, or the value fails it (a plugins.<id>.<key> value fails that plugin's config schema; details.errors lists each failing key).
- `invalid`: The key is reserved: send_policy, reviewers, plugins (the enabled list; plugins.<id>.<key> settings can be set), packages, host, runtime, format_version, migrations (each has its own command), or any other plexus.yaml key except proposals.custom and retention.*.
- `invalid`: layer is local and the key is a plexus.yaml key.

Example:

```json
{ "input": { "key": "server.port", "value": 7421, "layer": "local" }, "output": { "key": "server.port", "value": 7421, "layer": "local" } }
```

## secret.list

Secret names declared by installed packages and by the running plugins, and whether each has a value. `declared_by` lists the ids of the packages that declare the name, sorted.

`declared_by` lists the ids of the installed packages that declare the name, sorted.

Example:

```json
{ "input": {}, "output": { "secrets": [ { "name": "github_token", "declared_by": [ "integration-github" ], "present": true, "backend": "keychain" } ] } }
```

## secret.set

Store a secret value in the OS secret store.

The value is never logged or returned. Plugins that declare the name are restarted, since secrets reach plugins only in init. The value is typed in the dashboard; the CLI link carries the name only.

Errors:

- `unavailable`: The OS secret store refused or is locked.

Example:

```json
{ "input": { "name": "github_token", "value": "(hidden)" }, "output": { "name": "github_token", "present": true } }
```

## secret.delete

Delete a secret from the OS secret store.

`name` must match the secret name pattern (data `config.md` section 7).

Example:

```json
{ "input": { "name": "github_token" }, "output": { "name": "github_token", "present": false } }
```

## host.status

Selected host and runtime plugins and their capabilities.

Example:

```json
{ "input": {}, "output": { "host": "host-orca", "runtime": "runtime-claude-code", "capabilities": { "spawn": "cli", "wake": "live", "completion_push": true, "focus": true, "whoami_env": [ "ORCA_TERMINAL" ] }, "state": "ready" } }
```

## host.use

Select the host plugin; regenerates permission files and skill registrations.

Errors:

- `not_found`: No installed host plugin host-<name> does not exist.
- `conflict`: Live sessions run on the current host; details.sessions lists them.

Example:

```json
{ "input": { "name": "tmux" }, "output": { "host": "host-tmux" } }
```

## custom.list

Resources in each layer, which layer wins, and overlay status.

Paths of the user layer are relative to the config folder. base_current is false when the target changed since the overlay's base; missing_headings lists overlay headings the target no longer has. A user-layer overlay's base.sha256 is the sha256 of its target here.

Example:

```json
{ "input": {}, "output": { "resources": [ { "kind": "skill", "name": "send", "layer": "core", "path": "skills/send/SKILL.md", "overrides": null, "sha256": "(64 hex)" } ], "overlays": [ { "path": "custom/overlays/skills/send.md", "target": "skill:send", "base_current": true, "missing_headings": [] } ] } }
```

## custom.propose

Draft an outward action that proposes user-layer files in the config folder upstream to a package's source.

The result is a draft; outbox.submit and the policy apply as for any action.

Errors:

- `not_found`: A path or the package does not exist.
- `unsupported`: No enabled integration can address the package source.

Example:

```json
{ "input": { "paths": [ "custom/overlays/skills/send.md" ], "package": "example-team-pack", "title": "Link the job card in PR descriptions" }, "output": "(Action, draft)" }
```

## config.propose

Propose config folder changes that the caller wrote in its workspace under work/proposals/<name>/.

A session with a run writes the proposal into jobs/<job>/runs/<run>/work/proposals/<name>/; a coordinator without a run (the job orchestrator) writes it into jobs/<job>/notes/proposals/<name>/ and run is null. The orchestrator, which has no job, proposes through a job: it names job and uses that job's notes/proposals/ folder. Inside, each file sits at the path it would have in the config folder, for example custom/skills/<skill>/SKILL.md. A file adds a config file or replaces it whole; a proposal cannot delete a file. job and run default to the caller session's. The server validates the files, records each file's hash and the hash of the config file it replaces, and sets the tier: protected when a file is plexus.yaml or custom/ui/tokens.css (always approved by the user; no setting changes this), else custom. With tier custom and proposals.custom set to auto in plexus.yaml, the server applies the proposal and commits at once (decision by policy, via auto) and the user reviews the commit afterwards. Otherwise the proposal waits in state proposed for config.applyProposal or config.rejectProposal and appears in needs-you. The folder stays after the decision as the record.

Errors:

- `usage`: job is missing and the caller's session has no job.
- `not_found`: The proposal folder does not exist.
- `invalid`: A path is not allowed (only plexus.yaml, config/settings.yaml, config/profile.md and files under custom/skills/, custom/fragments/, custom/overlays/, custom/job-types/, and custom/ui/tokens.css), a file is a symbolic link, larger than 256 KiB or identical to the config file, a file fails its schema or the layer rules, a protected section would change, or the folder is empty; details.errors lists them.
- `conflict`: A proposal with this name exists in the run (or, for a coordinator, in the job).

Example:

```json
{ "input": { "name": "release-notes-skill", "reason": "Add a release-notes skill" }, "output": { "id": "01JQ9D2KXM4N8P1R6T0V3W5Y7Z", "job": "node22", "run": "3", "name": "release-notes-skill", "state": "proposed", "reason": "Add a release-notes skill", "tier": "custom", "files": [ { "path": "custom/skills/release-notes/SKILL.md", "change": "add", "sha256": "(64 hex)", "base_sha256": null, "diff": "(unified diff)" } ], "sha256": "(64 hex)", "proposed_by": { "credential": "agent", "session": "01JQ8M2Z7V5K3N2R8T6W4Y1A9C" }, "decision": null, "commit": null, "created": "2027-03-03T11:02:00+00:00", "updated": "2027-03-03T11:02:00+00:00" } }
```

## config.applyProposal

Apply a proposal whose diff the user saw: write its files into the config folder and commit.

One config repository commit per proposal, whose message names the proposal, job and run, plus one custom/CHANGES.md entry per file under custom/ with the proposal's reason. Fails with conflict when a proposed file or a config file it replaces no longer has its recorded hash; the agent proposes again. Changes that need a restart (plugins, packages) take effect as the matching user commands would. The proposing session gets a notice.

Errors:

- `not_found`: The proposal does not exist.
- `conflict`: confirm differs from the proposal's sha256 (details.current), or a proposed file or the config file it replaces changed (details.paths).

Example:

```json
{ "input": { "id": "01JQ9D2KXM4N8P1R6T0V3W5Y7Z", "confirm": "9d2f6a81c07e4b35d1a8f0c26e7b93d4a5c1e08f72b64d9a3e0c5f18b27d6a49" }, "output": "(Proposal, state applied, commit set)" }
```

## config.rejectProposal

Reject a proposal; the note goes back to the proposing session.

The note goes to the proposing session's box as a notice with job and run set (to the job's role box if that session has ended).

Errors:

- `not_found`: The proposal does not exist.
- `conflict`: The proposal is not proposed.

Example:

```json
{ "input": { "id": "01JQ9D2KXM4N8P1R6T0V3W5Y7Z", "note": "Keep it under 40 lines." }, "output": "(Proposal, state rejected)" }
```

## config.listProposals

List config proposals, newest first, with their diffs.

Default state: proposed.

Example:

```json
{ "input": { "state": [ "proposed" ] }, "output": { "items": [ "(Proposal)" ], "next_cursor": null } }
```


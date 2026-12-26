# Doctor

`plexus doctor` checks the installation and both folders and prints one finding per problem, each with the command that fixes it. It writes nothing and runs with the server stopped. The check ids below are the only doctor ids; the data specification's rules run inside them (`operations.md` section 4).

## Invocation

| Form | Meaning |
|---|---|
| `plexus doctor` | All checks. With the server up, the CLI calls `doctor.run` (effect read). With the server down, the CLI runs the checks that need no server itself, reading both folders only, and adds a `server` finding. |
| `plexus doctor --check <id>` | One check (`only`), with `strict`: a `warn` also fails. Start-up failures name this form. |
| `plexus doctor --json` | Findings as JSON, `{check, severity, message, fix}` each, as the registry's `Finding` (`fix` is a string or null). The file path or key goes in `message`. |

Exit code (API `cli.md` section 5): 0 when no finding fails; 9 when any `error`, or with `--check` any `warn`, is reported.

## Checks

"Live" checks need the running server; with it down they are reported as `info: server not running; live check skipped`.

| Id | Live | Finding when | Severity | Fix |
|---|---|---|---|---|
| `node` | no | Node older than 22.13 | error | `Install Node 22.13 or later` |
| `server` | no | Server not running | error | `plexus start` |
| `lock` | no | Lock with a dead pid, another host, or a live pid that `/health` does not confirm | error | `plexus start --break-lock` |
| `port` | no | Configured port held by another process | error | `Set server.port in config/local.yaml` |
| `version_mismatch` | no | CLI version differs from `server.json` `version` | warn | `plexus restart` |
| `format_version` | no | Data rules (format, `migrations`, `user_version`); a migration a rollback must revert | error | Commands from migrations.md "Rollback" |
| `store` | no | Data rules (database integrity, git repositories, `.gitignore` lines, symlinks, runs and leases, worktrees) | error or warn | As the rule prints |
| `schema` | no | Data rules (cards, charters, runs, snapshots, size limits, zone 3 files, proposals) | error or warn | `Edit <path>: <pointer> <message>` |
| `config` | no | Data rules (`plexus.yaml`, effective settings with their layer, plugin config, keys of plugins not installed) | error or warn | `Edit <file>: <key>` |
| `review_config` | no | A `review` mode without a reviewer, or a reviewer missing from `reviewers` | error | `Edit <config>/plexus.yaml: send_policy.<outlet>.reviewer` |
| `plugin_protocol` | yes | A plugin `disabled` with `protocol_mismatch` or `identity_mismatch` | error | `Update plugin <id>` |
| `plugin_state` | yes | A plugin `failed` or `disabled` after crashes (error); the agent runtime's skills or permission files could not be written or installed (error); no `plexus` command on the server's PATH, which agents run by name (warn) | error or warn | `plexus plugin enable <id>` or `plexus plugin restart <id>`; `plexus restart`; `Install the plexus command globally, then run plexus restart` |
| `secrets` | no | A declared secret has no value; the agent file token is missing or not owner-only; the user token is missing | error | `plexus secret set <name>`, `plexus restart`, `plexus init` |
| `permissions` | no | A runtime permission file is missing or differs from what the runtime plugin would write now | warn | `plexus restart` |
| `agent_mcp` | no | A read grant in `agent_mcp` with no write list and no `allow`, so not applied (error); with the server running, a granted server the runtime plugin finds in neither its user nor its plugin MCP files (warn); each `access: write` grant, and each read grant without `allow` (info) | error, warn or info | `Edit <config>/plexus.yaml: agent_mcp.<role>.<server>.deny or agent_mcp.<role>.<server>.allow`; for an unknown server, `Edit <config>/plexus.yaml: agent_mcp.<role>.<server>` |
| `overlays` | no | An overlay's target changed since its base, or a heading it names is gone (warn); an operation skipped as "heading already exists: <h>" or "duplicate heading in target: <h>" (warn); an invalid overlay found on disk, including one whose target does not exist (plugin `layers.md` sections 2.3 and 3) (error) | warn or error | `Review <overlay path>` |
| `delivery` | yes | Overdue messages, with counts per mailbox and, for a box that was re-noticed, ` (re-sent N times, last YYYY-MM-DD HH:MMZ)` (mailbox.md, Overdue) | warn | `Open the dashboard header` |
| `schedules` | yes | An entry whose last 3 runs exited `failed` or `timeout` | warn | `plexus doctor --check schedules --json` |
| `backup` | no | No backup, or older than `backup.warn_after_days` | warn | `Back up from the dashboard (Settings, Backup)` |
| `size` | no | Data folder above `storage.warn_size_gb`, areas listed; a large history or journal file | warn | `Lower retention, or compact history from the dashboard` |
| `git_uncommitted` | no | Tracked changes uncommitted while the server is stopped | info | `plexus start` (start-up commits them) |

Fixes that are user-effect commands print as the CLI prints them: a dashboard link (API `cli.md` section 3).

Rules:

1. Every check runs even when another fails, except `node`, which stops the run when it fails.
2. Offline checks read files directly; `state.db` is opened read-only.
3. A fix is printed, never run.
4. Secret values never appear in output.

## Acceptance scenarios

DR-01. Given Node 20, then doctor prints one `node` error and exits 9.
DR-02. Given the server stopped, then doctor runs every offline check, reports live checks as skipped, adds a `server` error, and exits 9.
DR-03. Given a card with `status: blocked`, then `schema` names the file and pointer `/status`.
DR-04. Given a plugin setting in `config/local.yaml` that fails its schema, then `config` names the key and `config/local.yaml`.
DR-05. Given a plugin `disabled` after three crashes, then `plugin_state` prints the fix.
DR-06. Given an overlay whose target heading was removed, then `overlays` names the overlay and the heading.
DR-07. Given a backup 8 days old and no other finding, then `backup` warns and doctor exits 0; with `--check backup` it exits 9.
DR-08. Given any run of doctor, then the file hashes of both folders and `state.db` are unchanged.
DR-09. Given a missing declared secret, then `secrets` names it and no secret value appears in output.
DR-10. Given `--json`, then the output validates against the registry's `Finding` schema.
DR-11. Given `send_policy.github.mode: review` with no reviewer, then `review_config` is an error.
DR-12. Given `agent_mcp.worker.glean: {access: read}` and no package that denies a `glean` tool, then `agent_mcp` is an error naming `agent_mcp.worker.glean`, and the worker's permission files deny `glean`.
DR-13. Given a runtime plugin that refuses `installSkills`, then `plugin_state` is an error naming the plugin and the reason.
DR-14. Given no `plexus` command on the server's PATH, then `plugin_state` warns.

# Changelog

All notable changes are recorded here, in the [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) style.

## [Unreleased]

Changes since 0.1.0, from the iteration phase of real use.

### Added

- `integration-jira`: config key `auth` (`basic` default, or `bearer`). `basic` sends `me` (an email) and `tracker_token` (the bare API token) as Basic authentication; a `tracker_token` of the form `<email>:<api token>` still works. A `:` in the token no longer selects Jira Cloud; `bearer` selects Data Center.
- Dashboard: the board is drawn as rows and sections (`board.rows`), with a *To triage* strip for raw inbox items and due reminders, triage buttons (Create job, Dismiss, Start work / Start investigation / Start review), card menu, popup status buttons, an Outbox row, titles that link to the Jira issue, pull request or Slack message, `Status:` and `Next:` lines on cards, a Files list with View (`/view`) and Edit, a header Refresh that also runs every enabled integration's poll, and an integration health strip.
- Job types `ticket`, `fyi`, `alert` and `review`; job outcome `dismissed`; commands `job.addFile` and `job.removeFile` (`plexus job add-file`, `plexus job remove-file`).
- Orchestrator: `plexus session start-orchestrator` and the Start orchestrator button (an `orchestrator` model tier), `--replace` and the New orchestrator session button for a hand-over to a fresh session, the `/takeover` skill, and a `triage` skill that turns raw inbox items into readable job cards by the user's playbook (a fragment under `custom/fragments/`).
- Settings: schema-driven plugin settings forms with secret rows, plugin state and sign-in in the dashboard; `plugins.<id>.*` can be set with `plexus config set`.
- `integration-slack`: sign-in with OAuth (loopback PKCE, refresh), `backfill_hours`, and a poll that works without `search:read` (watched channels, direct and group conversations).
- `integration-jira`: a poll for issues assigned to you and issues tracked by open jobs, with `assigned`, `status_changed` and `commented` events from other people, and Basic authentication for a `<email>:<api token>` token (Jira Cloud).
- `integration-github`: options `watch`, `ignore_authors` and `own_pr_events`; a failed poll names its cause.
- Plugins: first-party fragments are loaded, so a worker on Orca learns to register itself; `plexus plugin oauth-start`, `oauth-status` and `oauth-sign-out`; `schedule.list` shows `last_error`; enabling a plugin and a finished sign-in poll at once.
- Mail: unacknowledged messages are re-noticed to a live recipient (`delivery.renotice_after`, `delivery.renotice_max`).
- Tray: a PX icon with two status dots, an `exit.log`, exit code 75 for an unrequested quit, and a launchd agent `plexus.tray` (`packages/tray/launchd`) that restarts it.
- Guides: an expanded user and operations guide, and `docs/development.md`.
- `plexus.yaml` key `send_policy.<outlet>.auto_when` (protected tier): rules that send a matching action as `auto` at submit, by `action`, target-field globs (`*`, `**`, `?`), `jobs` globs and an optional `until` instant. The approval records the rule as `approval.rule`; the dashboard shows "Sent without approval (auto: <rule>)". `policy.set` takes `auto_when` and `policy.show` lists the rules. Rules only loosen and are read at submit only. Without `auto_when`, nothing changes.
- `plexus.yaml` key `agent_mcp` (protected tier): grants a role (`worker`, `reviewer`, `orchestrator`, `job_orchestrator`) an MCP server with `access: read` or `write`, and optional `allow`, `deny` and `ask` (coordinators only) tool lists. A read grant denies the server's write list, which is the integration packages' MCP write denies plus `deny`; a read grant with neither a write list nor `allow` is not applied. Doctor check `agent_mcp` reports such a grant, an unknown server and each grant's residual risk. An applied proposal that changes `agent_mcp` regenerates the permission files. Without `agent_mcp`, nothing changes.

### Changed

- Sessions started with no placement run in folders beside the data folder: `orchestrator`, `workers`, `job-orchestrators`; a placement inside another Plexus's data folder or an orchestrator's folder is refused.
- A takeover marks the previous orchestrator `superseded`; a late `run.report` is accepted once for a run abandoned without one; the Orca host opens a coordinator terminal for a parentless orchestrator.
- `plexus start --foreground` is what the login item runs; the server's PATH comes from the login shell and plugins run under Electron-as-node when started by the tray.
- Runtime interface: the abstract `mcp` action takes an optional `tool` (`{mcp: <server>, tool?}`), and `allow` rules for one MCP server or tool reach roles `poll` and `reviewer`. The `permissions` parameter `allow_mcp` is removed: the core turns a poll schedule's `mcp_read` into those rules, and the Claude Code files it produces are unchanged. `runtime-claude-code` maps `plugin:<plugin>:<server>` names to `mcp__plugin_<plugin>_<server>`, writes each rule for a plugin server's user-scope twin as well, and in the launch form loads an excepted plugin server under its own key with `${CLAUDE_PLUGIN_ROOT}` replaced.
- `integration-github`, `integration-jira` and `integration-slack` deny the write tools of their MCP servers (`github`; `atlassian` and `claude_ai_Atlassian`; `plugin:slack:slack` and `slack`) through `agent_policy`, for every role. Coordinators lose these tools too; send through the outbox.

### Fixed

- Scheduler: a poll run for an integration whose `describe` declares `capabilities.poll: false` (such as `integration-jira`) ends `ok` without calling the plugin, so it no longer fails every 15 minutes with `unsupported`.
- Agent-run sources: a poll run now gets its schedule's `mcp_read` tools in its launch permissions; before, the core never sent them to the runtime. Launch files for a poll run with `mcp_read` are written under a subfolder of `.plexus/permissions/<runtime>/poll/` named by a hash of the list.
- The `agent_policy` rules of an enabled first-party plugin (for example the `gh` write denies of `integration-github`) now reach the agent permission files and `doctor`'s `permissions` check; before, only installed packages' rules did.
- Agent-run sources: a poll run now gets its schedule's `mcp_read` tools (`allow_mcp`) in its launch permissions; before, the core never sent them to the runtime. Launch files for a poll run with `mcp_read` are written under a subfolder of `.plexus/permissions/<runtime>/poll/` named by a hash of the list.
- `runtime-claude-code`: the folder-form MCP deny now also covers the servers of enabled Claude Code plugins (`mcp__plugin_<plugin>_<server>`, read from `enabledPlugins`, `installed_plugins.json` and each plugin's `.mcp.json`), so Orca workers no longer get plugin servers such as Slack. `CLAUDE_CONFIG_DIR` replaces `~/.claude`. The Plexus plugin's own server stays allowed.
- Slack poll timeouts and rate limits; stale plugin forms after enable or disable; the card popup printing "null"; the tray quitting silently.

## [0.1.0]

First release. Plexus is a local work assistant for people who run coding agents.

### Added

- A server on `127.0.0.1` that owns a data folder and a config folder, both git repositories, and keeps work as human-readable files.
- Jobs and a board, with an orchestrator, job orchestrators and short-lived worker agents started from written briefs.
- Plugins for agent hosts, agent runtimes and integrations, run as isolated child processes.
- An outbox: agents draft outward actions and nothing is sent until you approve it (`ask`, `review` or `auto` policies, hash-checked before sending).
- Mail and an inbox, a daily journal and an append-only audit trail.
- The `plexus` command, an MCP server for coding agents, a web dashboard and an optional tray app.
- `plexus-plugin-sdk` and `plexus-plugin-testkit` for plugin authors.

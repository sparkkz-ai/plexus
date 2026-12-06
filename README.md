# Plexus

Plexus is a local work assistant for developers who run coding agents. It coordinates agent sessions across hosts and harnesses, keeps work in human-readable files that survive any session, and ensures no outward action leaves your machine without your permission.

## What Plexus is

Plexus is designed for a developer working on a single machine with coding-agent hosts such as Orca or Claude Code:

- **Loopback server:** A single Node.js server running on `127.0.0.1` owns data writes, coordinates agent sessions, and executes approved outward actions.
- **Git-backed persistence:** Work is stored in local git repositories across two separate directories: a data folder (for jobs, cards, briefs, run reports, outbox actions, and daily journals) and a config folder (for settings, profiles, and custom extensions).
- **Hierarchical agent roles:** An orchestrator agent coordinates overall work; individual jobs can run their own job orchestrator and spawn short-lived worker agents to perform specific tasks from written briefs.
- **Modular plugin architecture:** Child-process plugins provide three extension interfaces: **Host** (where agent sessions run, such as Orca or Claude Code), **Agent runtime** (the agent harness), and **Integration** (external services such as GitHub).
- **Front ends:** A unified command registry powers the `plexus` CLI, an MCP (Model Context Protocol) server over stdio for coding agents, a web dashboard, and an optional Electron tray app.
- **A dashboard you work in:** a board of jobs drawn as rows and sections (incoming, in progress, to do, done), a *To triage* strip for raw items from integrations, cards with Status and Next lines, linked titles and related files, an outbox of actions waiting for your approval, a chat panel to the orchestrator, and settings (including schema-driven plugin settings and browser sign-in).
- **Integrations:** GitHub (pull requests and issues), Slack (read-only, signed in with OAuth) and a Jira skeleton bring items into an inbox; an orchestrator agent triages them into job cards by your own playbook.

## The safety model

1. **Loopback-only server & three file zones:** The server binds strictly to `127.0.0.1` with host and origin validation; persistent files are strictly partitioned into read-only Config (`1. Config`), server-managed Data (`2. Server-owned`), and agent workspaces (`3. Agent workspace`).
2. **Credential separation:** Working agents hold only session-scoped tokens; the user credential remains in the OS secret store or browser cookie, and agents never hold or receive it.
3. **Outward actions gated by policy:** Outward actions (such as PR comments, issues, or messages) are drafted in the outbox and gated by `ask`, `review`, or `auto` policies, with JCS `content_sha256` hash verification before sending.
4. **Isolated child-process plugins:** Plugins execute as separate child processes over line-delimited JSON-RPC with strictly allow-listed secrets and environment variables, and cannot write directly to config or data repositories.
5. **Full audit trail:** Every action, state transition, and run is durably recorded in git-versioned Markdown documents, immutable action snapshot commits, and append-only SQLite events.

## Install

### Prerequisites

- **Node.js:** `>= 22.13`
- **Git:** `>= 2.40`

### Global install

Install Plexus globally from npm:

```sh
npm install -g @sparkkz-ai/plexus
```

This installs the `plexus` command on your `PATH`. To run from a source checkout instead, see the [operations guide](docs/operations-guide.md#layout).

### Development workspace

To clone and run Plexus from source:

```sh
git clone https://github.com/sparkkz-ai/plexus.git
cd plexus
npm ci
npm test
npm run check:spec
```

Working on Plexus itself: keep the clone on `main` and make each change in a git worktree on an `iter/*` branch. The live install's app folder is a detached worktree of the same repository; it only moves to a merged `origin/main` (there is no build step) and the server is then restarted. [CONTRIBUTING.md](CONTRIBUTING.md) has the checkout table, and [docs/development.md](docs/development.md) the full loop, restarts, scratch servers and releases.

## Quick start

Follow these steps to initialize and run Plexus:

1. **Initialize configuration and data folders:**
   ```sh
   plexus init
   ```
   Interactive setup prompts for your preferred agent host and runtime plugins, initializes git repositories for both the data folder (default `~/plexus-data`; `--data <dir>` chooses another) and the config folder, generates credentials, and installs login startup (a launchd agent on macOS). Agent session folders (`orchestrator`, `workers`, `job-orchestrators`) are created beside the data folder when first needed. (Pass `--yes` for non-interactive setup with defaults).

2. **Start the local server:**
   ```sh
   plexus start
   ```
   Starts the background Plexus daemon listening on `127.0.0.1` (default port `7420`).

3. **Open the web dashboard:**
   ```sh
   plexus open
   ```
   Retrieves the user token from your OS secret store, generates an authenticated pairing link, and opens the dashboard in your default browser.

4. **Create a job and view the board:**
   ```sh
   plexus job create --id flaky-tests --title "Investigate test flakiness" --type task
   plexus board
   ```
   Creates a job card from the task template and displays the board rows and sections, cards, and items needing attention (`board.show`). The same board is in the dashboard.

5. **Start the orchestrator:** in the dashboard's Chat panel, press **Start orchestrator**. It triages the inbox, creates jobs and starts job orchestrators and workers; see the [user guide](docs/user-guide.md#working-with-agents).

6. **Verify system health:**
   ```sh
   plexus doctor
   ```
   Runs diagnostic health checks on Node.js, git, daemon connectivity, configuration schemas, and runtime permission files.

## Documentation & specifications

- **[User guide](docs/user-guide.md):** everyday use: the dashboard, jobs, agents, the inbox and triage, Slack and GitHub, troubleshooting.
- **[Operations guide](docs/operations-guide.md):** install layout, start at login, the tray app, backup, restore, update, uninstall.
- **[Development guide](docs/development.md):** working on Plexus through Plexus: worktrees, the live install, testing, releasing.
- **[Plugin author guide](docs/plugin-author-guide.md):** from an empty folder to an installed plugin.
- **[System Design](docs/design.html):** System design document covering architecture, data model, trust boundaries, plugins, and v1 scope (viewable in any web browser).
- **[Specification Set](spec/README.md):** Formal specification index, reading order, JSON Schemas, API registry, and check scripts.
- **[Build Plan](spec/plan/README.md):** 124 work items, milestones, lane charters, multi-agent execution guide, and brief templates.
- **[Security Policy](SECURITY.md):** Threat model, trust boundaries, credential separation, and private vulnerability reporting.

## Licence

Licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE) for the full license text.

Contributions are accepted under the Developer Certificate of Origin (DCO): sign off each commit with `git commit -s`.

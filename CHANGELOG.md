# Changelog

All notable changes are recorded here, in the [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) style.

## [Unreleased]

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

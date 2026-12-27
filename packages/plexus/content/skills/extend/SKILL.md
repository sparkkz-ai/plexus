---
name: extend
description: Help author a Plexus extension package or plugin - skills, instruction fragments, job types, agent-run sources, dashboard contributions, or a host, agent runtime or integration plugin - and test it with the contract kit. Use when the user wants to build, change or debug a package or plugin, or asks how to extend Plexus.
---
An extension package is a folder with `plexus-extension.yaml`. Non-code parts are files the layer resolver merges over the core. Code parts are plugins: child processes speaking JSON-RPC 2.0 over stdio, protocol 1.

## Choose the smallest form

| Need | Form |
|---|---|
| Change how agents work, for this user only | A config proposal of a skill, role or fragment (`propose` skill) |
| Share that change with a team | A package with `skills/`, `fragments/` |
| A new kind of job with extra fields and sections | A job type file under `job-types/` |
| Poll a system with no API token, using an agent | A `schedules[]` entry: a skill and prompt run by a `poll` session |
| Draw a card kind differently, or add a card menu item | A `dashboard[]` contribution: `cardRenderer` (draw only) or `action` (binds a `read` or `local` command) |
| Read or write an external system | An `integration` plugin: `refs`, `poll`, `actions` |
| Run sessions somewhere new | A `host` plugin |
| Support another agent harness | A `runtime` plugin |

## Package

- Work in a folder outside the data and config folders, such as a repository the user names, or in your run's `work/`.
- Manifest fields: `id`, `version`, `requires.plexus`, and any of `plugins`, `skills`, `fragments`, `job_types`, `schedules`, `dashboard`, `config_schema`, `secrets`, `agent_policy`. Every path is relative and inside the package.
- A skill folder holds `SKILL.md` with front matter `name` (equal to the folder name) and a `description` that says when to use it.
- A fragment names the roles it joins: `{file, roles}`. Add `job_types: [...]` or `modes: [...]` (`standard`, `interactive`, `yolo`) to load it only for sessions whose job has one of those types or whose run has one of those modes; omit them to load it for every job and run of those roles. Write it for an agent reader: short imperative rules, host-neutral, model tiers by name (`cheap`, `default`, `deep`).
- A skill with the name of a built-in one replaces it whole. It must keep the `send` skill's Approval section exactly, and no fragment or replaced skill may add a `## Rules` or `## Approval` section. A package cannot replace a role.
- `agent_policy` rules may only deny or ask. Add one for each write subcommand of a CLI your integration covers, and `{action: {mcp: <server>, tool: <tool>}, effect: deny}` for each write tool of its MCP server (under each name users give the server), so agents use the outbox instead. A deny rule of an integration package may name one of its own actions in `unless_direct`: when the user sets that action to `direct`, the rule becomes an allow. Leave it off commands that cannot be undone.

## Plugin

- Results are always `{ok: true, …}` or `{ok: false, code, reason}`; never let an exception cross the boundary. Return `unsupported` for an operation you do not implement.
- A plugin receives its config and declared secrets in `init` and has no callback into the server.
- Put caches in the plugin's work folder. Durable state goes in the poll cursor or `SessionRef.data`.
- Never let `actions.send` run outside the server's call, and never send from `validate` or `preview`.

## Test and install

- Run the contract test kit with recorded fixtures until it passes: `node packages/plugin-testkit/bin/plexus-plugin-testkit.js <plugin folder>`, from a clone of the Plexus repository.
- Installing is the user's step: `plexus package add <folder | git address>` prints the dashboard link, which shows the install preview first. Enabling a package changes `plexus.yaml`, so an agent can only propose it.
- After install, `plexus doctor` reports manifest, instruction and permission problems, each with a fix.

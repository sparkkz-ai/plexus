# Architecture

One page: the parts, where data lives, and the rules that keep it safe. The detail is in the code; [SECURITY.md](../SECURITY.md) has the full security model.

## Parts

```
 dashboard   CLI   MCP (agents)   tray
      \       |       |          /
       HTTP on 127.0.0.1 (one server process)
                   |
             invoke(command)
                   |
   core: jobs, runs, sessions, mail, inbox, outbox, config
        |                |                     |
   data and config   SQLite state      plugins, one process each
   folders (git)                       host / runtime / integration
```

- **Commands.** Everything a caller can do is a command in `core/registry/registry.json`. The CLI, HTTP API and MCP tools come from that file. Every call goes through `invoke` in `core/registry/invoke.js`: authenticate, check who may call it, validate the arguments, run the handler.
- **Plugins** run as separate processes and speak JSON-RPC over stdin and stdout. A **host** opens and focuses agent sessions (Orca, Claude Code). A **runtime** says how to launch an agent and what it may do (Claude Code). An **integration** reads from and writes to an outside service (GitHub, Jira, Confluence, Slack). Their messages are defined by the schemas in `core/schemas/defs/plugin/`, and the contract kit in `packages/plugin-testkit` checks a plugin against them.
- **Instruction text.** An agent's role text is put together from layers: the text in `content/`, then packages, then the user's own files in the config folder's `custom/`.
- **Sessions.** An orchestrator looks after everything, a job orchestrator looks after one job, and a worker does one run from a brief and writes a report. They talk through mailboxes on the server.

A module is a folder of `core/`, and modules never import in a circle (`test/core/imports` checks it). `core/records` reads stored jobs, runs, sessions and mail for every other module; `core/server` puts the modules together.

## Where data lives

| What | Where | Written by |
|---|---|---|
| Jobs, charters, history, briefs, reports, journal | Data folder: Markdown and JSON, in git | The server. Workers write only their report and `work/` folder |
| Sessions, messages, inbox items, outbox actions, events | SQLite in the data folder's `.plexus/`, not in git | The server |
| Settings, `plexus.yaml`, the user's custom skills and fragments | Config folder, in git | The user, or the server applying an approved proposal |
| Passwords and tokens | The operating system's secret store | The server |

Each thing has one home: nothing in the files is a copy of a database row.

A command writes its documents, then changes SQLite rows and records its events in one transaction. The events' lines in the journal and the job's Log are written straight after, before the reply. Git is the folders' history, not part of a write: everything that changed, by Plexus or by hand, is committed together every five minutes, before a backup and at shutdown.

## Safety rules

1. The server listens on `127.0.0.1` only and checks the `Host` and `Origin` of every request.
2. Agents and the user hold different credentials. An agent can never use a command reserved for the user, such as approving an action or changing a safety setting.
3. Text from outside (issues, pull requests, messages) is untrusted. Agents may be misled by it, so what an agent may do is enforced by the server and by the permission files Plexus writes, not by instructions alone. One session's message is data to another, with one exception: a worker's starter (the session that started it, or the holder of that session's role now) can change the worker's task within the job. The server decides this from its session records when the message is sent and marks the message (`isStarter` in `core/records/leases.js`). Such a message still approves nothing and grants nothing.
4. What the user approves is what is sent: an approval names the hash of the exact content.
5. Each outward action has a mode, for all projects or one (`send_policy` in `plexus.yaml`, read through `sendModeFor` in `core/config`). `direct` actions are done by the agent with `git` and `gh`; the permission files and the "Direct work" section of the instructions both come from that setting (`core/permissions/policy.js`). `ask` and `auto` go through the outbox, `deny` is refused.
6. Secret values never appear in logs, events, errors or results. A plugin receives only the secrets its manifest declares, and those the user added under a declared one (`core/secrets/named.ts`).

[The roadmap](roadmap.md) changes some of this.

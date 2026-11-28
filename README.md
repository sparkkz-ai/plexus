# Plexus

Plexus is an open source personal work assistant. An orchestrator agent, job orchestrators and workers run in an agent host (Orca, Claude Code and others). A local server coordinates them through a data folder, a command line, an MCP server and a dashboard. Hosts, trackers, channels and code hosts are plugins. Users add their own skills, rules, job types and dashboard changes.

This repository currently holds the design and the specification set. The implementation has not started.

| Path | Contents |
|---|---|
| `docs/design.html` | The system design: architecture, data model, functionality, security, extensibility and v1 scope. Open it in a browser. |
| `spec/README.md` | Index of the specification set: reading order, name owners and check scripts. |
| `spec/plan/` | The build plan: 124 agent-sized work items, milestones, lane charters, an execution guide for building with agents, and a build-brief template. |

To run the specification checks: `cd spec/tools && npm install && cd .. && node tools/check-all.mjs` (Node 22.13 or later).

## Licence

Apache-2.0. See `LICENSE`. Contributions are accepted under the Developer Certificate of Origin: sign off each commit with `git commit -s`.

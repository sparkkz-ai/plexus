# @sparkkz-ai/plexus

Plexus is a local work assistant for people who run coding agents: a server on `127.0.0.1` that owns a data folder and a config folder (both git repositories), runs plugins for agent hosts, agent runtimes and integrations, and lets agents draft outward actions that you approve before anything is sent. This package is the server, the `plexus` command, the MCP server and the dashboard.

```sh
npm install -g @sparkkz-ai/plexus
plexus init     # choose a host and runtime, create the folders, start the server
plexus open     # open the dashboard
plexus doctor   # check the installation
```

Needs Node 22.13 or later and git 2.40 or later. The package ships seven first-party plugins in `plugins/`: `host-orca`, `host-claude-code`, `runtime-claude-code`, `integration-github`, `integration-jira`, `integration-confluence` and `integration-slack`.

Documentation: the [user guide](https://github.com/sparkkz-ai/plexus/blob/main/docs/user-guide.md), the [operations guide](https://github.com/sparkkz-ai/plexus/blob/main/docs/operations-guide.md), the [plugin author guide](https://github.com/sparkkz-ai/plexus/blob/main/docs/plugin-author-guide.md) and the [architecture page](https://github.com/sparkkz-ai/plexus/blob/main/docs/architecture.md). Licensed under Apache-2.0.

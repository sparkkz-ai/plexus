# Plexus

Plexus helps one person keep track of several projects at once while coding agents do much of the work. It runs on your own computer. A board shows where each job is up to, what comes next and whether it needs you. Agents do the routine work, and nothing else leaves your machine until you approve it.

## What it does

- **Shows the state of everything at a glance.** Each job is a card with its status, its next step and anything waiting for you.
- **Collects incoming work.** Pull requests, issues, tickets and messages arrive from [GitHub, Jira, Slack and others](docs/integrations-guide.md), and an orchestrator agent sorts them by your own rules.
- **Runs agents for you.** An orchestrator starts workers with written briefs and keeps each card up to date. You can ask about any job and get the answer in its popup.
- **Keeps you in charge.** Agents push their own branches and open their own pull requests. Merges, comments, tickets and messages wait for your approval, unless you decide otherwise.
- **Keeps your work in plain files.** Jobs, notes, reports and settings are text files in two local git repositories.

You use it through a dashboard in your browser, the `plexus` command, and an optional tray app. Agent sessions run in Orca or in Claude Code on its own, and [you can add others](docs/extensions-guide.md).

## Documentation

| Guide | For |
|---|---|
| [Quickstart](docs/quickstart.md) | Installing, connecting GitHub and your first job |
| [User guide](docs/user-guide.md) | Everyday use, and every setting |
| [Integrations guide](docs/integrations-guide.md) | GitHub, Jira, Confluence and Slack: how they work and their settings |
| [Theme guide](docs/theme-guide.md) | Making your own colours |
| [Extensions guide](docs/extensions-guide.md) | Adding your own integration, skills or job types |
| [Operations guide](docs/operations-guide.md) | Folders, start at login, the tray app, backup, updates, uninstalling |

For people working on Plexus: [Contributing](CONTRIBUTING.md), [Development](docs/development.md), [Architecture](docs/architecture.md), [Releasing](docs/release.md) and the [Roadmap](docs/roadmap.md). Security reports: [SECURITY.md](SECURITY.md).

## Install

You need [Node.js](https://nodejs.org/) 22.18 or later, git 2.40 or later, and Claude Code. Plexus runs on Windows, macOS and Linux. It is not on npm yet, so install it from a clone:

```sh
git clone https://github.com/sparkkz-ai/plexus.git $HOME/plexus/app
cd $HOME/plexus/app
git switch --detach
npm ci
npm install --global ./packages/plexus
plexus init
```

The [quickstart](docs/quickstart.md) explains each step and what to do next.

## Development

Use a separate clone, not the one your own Plexus runs from:

```sh
git clone https://github.com/sparkkz-ai/plexus.git
cd plexus
npm ci
npm test
```

| Task | Command |
|---|---|
| Unit and acceptance tests | `npm test` |
| Dashboard tests in a real browser | `npm run test:ux` (once first: `npx playwright install chromium`) |
| Lint and formatting | `npm run lint` |
| Types | `npm run typecheck` |
| Commands named in the guides | `npm run check:docs` |
| Rebuild the dashboard after changing `packages/dashboard` | `npm run build -w packages/dashboard` |
| Build the tray app | `npm run build -w packages/tray` |

| Folder | Holds |
|---|---|
| `packages/plexus` | The server, the command line, the bundled plugins and the instructions agents receive |
| `packages/dashboard` | The React screens of the dashboard |
| `packages/tray` | The tray app |
| `packages/plugin-sdk`, `packages/plugin-testkit` | For writing and testing plugins |

The code runs directly in Node, with no build step except for the dashboard screens and the tray app. Make each change on its own branch in a git worktree; [Development](docs/development.md) describes the whole loop, including how to test without touching the Plexus you use.

## CI and releases

| Workflow | Runs | Does |
|---|---|---|
| [CI](.github/workflows/ci.yml) | Every pull request, and every push to `main` | Lint, types, guide checks, all tests on Linux and Windows, browser tests, the plugin test kit, and a trial install of the package. Pushes to `main` add macOS and the latest Node 22. A pull request that changes only Markdown or text files skips the unit tests. |
| [DCO](.github/workflows/dco.yml) | Every pull request | Checks that each commit is signed off |
| [Tray](.github/workflows/tray.yml) | Changes to `packages/tray`, and version tags | Builds the tray app for macOS and Windows, unsigned |
| [Release](.github/workflows/release.yml) | Version tags (`v*`) | Publishes the npm packages and the GitHub release. It has not been used yet: see [Releasing](docs/release.md). |

A pull request is squash-merged once every check passes. Nobody commits directly to `main`.

## Licence

[Apache License 2.0](LICENSE). Contributions are accepted under the Developer Certificate of Origin: sign off each commit with `git commit -s`.

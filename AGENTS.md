# AGENTS.md

Read this first. It applies to every agent working in this repository.

Plexus is a local work assistant for people who run coding agents. Its purpose is to help one person keep track of many projects, interruptions and tasks: state at a glance, little noise, instant answers, quick starts. A server on `127.0.0.1` owns a data folder and a config folder, runs plugins for agent hosts, runtimes and integrations, and lets agents draft outward actions that the user approves.

- [docs/architecture.md](docs/architecture.md): the parts, where data lives, the safety rules. Read it before changing the core.
- [docs/roadmap.md](docs/roadmap.md): what is being changed and why. Decisions there win over how the code works today.
- [docs/development.md](docs/development.md): worktrees, the live install, scratch servers.

**The code and its tests define the behaviour.** There is no separate specification. Comments that cite one (`API README 2.1`, `behaviour/jobs.md`, `plan PD3`) refer to files removed from the repository; remove such a citation when you change the code beside it. `git log -- spec` finds the old text.

## Map

| Path | Holds |
|---|---|
| `packages/plexus/src/core/` | The server, one folder per area |
| `packages/plexus/src/core/registry/registry.json` | Every command: arguments, result, errors, who may call it. The CLI, HTTP API and MCP tools are generated from it |
| `packages/plexus/src/front/`, `src/dashboard/` | CLI, HTTP and MCP front ends; the browser dashboard |
| `packages/dashboard/` | The dashboard's React screens (`.tsx`), built into `packages/plexus/src/dashboard/shell/assets/app/`. The built files are committed: after a change run `npm run build -w packages/dashboard` |
| `packages/plexus/content/` | Instruction text for the agents Plexus runs |
| `packages/plexus/plugins/` | Bundled host, runtime and integration plugins |
| `packages/plugin-sdk/`, `packages/plugin-testkit/` | For plugin authors |
| `packages/tray/` | Optional Electron tray app |

## Commands

| Task | Command |
|---|---|
| Install | `npm ci` |
| Lint, types | `npm run lint`, `npm run typecheck` |
| Unit tests | `npm test` |
| One test by name | `node --test --test-name-pattern="behaviour:JOB-04" "packages/*/test/**/*.test.{js,ts}"` |
| Dashboard tests in a browser | `npm run test:ux` |
| Docs and changelog fragments | `npm run check:docs`, `npm run check:changes` |
| Plugin contract kit | `node packages/plugin-testkit/bin/plexus-plugin-testkit.js <plugin folder>` |

## Rules

1. **Tests with every behaviour change**, in the same pull request. Never delete, skip or weaken a test to get a pass. If you changed the behaviour a test asserts, change the test and say why in the pull request.
2. **Tests are deterministic.** Use the injected clock and id generator and `packages/plexus/test/helpers/`. No real time, randomness, network or home folder.
3. **A new command or argument** goes in `registry.json`, its handler and a test. Nothing else needs a copy.
4. **Prefer less code.** Remove what a change makes unnecessary. No new runtime dependency without the owner's agreement.
5. **Runs on Windows, macOS and Linux.** Paths through `node:path`. Child processes with `execFile` or `spawn` and an argument array, never a shell string. Close files and databases before renaming or deleting them. No shell operators in npm scripts. LF line endings.
6. **New files are TypeScript** (`.ts`, strict), and an old file converts when you change it substantially. Node runs them directly, so use only syntax it can erase (no enums, namespaces or parameter properties) and import with the `.ts` ending. Exceptions that stay `.js`: files the browser loads from `src/dashboard`, and package and plugin entry points.
7. **Nothing private.** No employer names, hosts, ids, internal URLs or real tokens in code, tests, docs or commits. Use `example.com` and `example-org`.
8. **Leave the live install alone.** Never touch a running server, its data or config folders or the tray unless the task says so. Try things on a scratch server with its own port, folders and in-memory secret store, started from a stripped environment ([how](docs/development.md#testing)). Stop only processes you started.
9. **No outward actions** (push, pull request, comment) unless your task says so.

## Workflow

- One concern per branch, `iter/<id>-<slug>` or `fix/<slug>`, in its own git worktree from `origin/main`. Never switch branches in the main checkout. Remove the worktree after the merge.
- Commit with `git commit -s`, the subject starting with the id, and an `Assisted-by: <model id>` trailer.
- A change users can see updates `docs/` and adds `changes/<name>.md` ([format](changes/README.md)). Never edit `CHANGELOG.md`.
- Merge when every CI check is green: `gh pr merge <n> --squash --delete-branch`.
- Known flaky checks, which may be rerun with `gh run rerun <run> --failed`: Windows `SV-3-2` and `SV-8-7`, `helper:folders-03`, `UX-board-menu-02`, and a macOS job cancelled with "The job was not acquired by Runner of type hosted" (it never started).
- Report failure plainly. An accurate partial result is better than a claimed success.

Which model to use for which work: [docs/agent-models.md](docs/agent-models.md).

# AGENTS.md

Read this file first. It applies to every agent working in this repository: build workers, reviewers, integrators and orchestrators.

## Project

Plexus is a local work assistant for people who run coding agents. A server on `127.0.0.1` owns a data folder and a config folder (both git repositories), runs plugins for agent hosts, agent runtimes and integrations, and lets agents draft outward actions that the user approves before anything is sent. It ships as the npm package `@<scope>/plexus` (command `plexus`), an SDK and contract test kit for plugin authors, and an optional Electron tray app.

The specification under `spec/` defines every name, format, command and behaviour. The code implements it, and the two must agree: a difference is a defect in one of them, fixed in a pull request that changes both where needed. **The spec is in sync with the code as of 2026-12-06** (end of the iteration phase, WRAP-1).

The build is past its 124 planned items and in the **iteration phase**: real use, small fixes (see "Iteration conventions"). The plan under `spec/plan/` is history plus the item-run rules; new work is not an item.

## Repository map

| Path | Holds |
|---|---|
| `spec/` | The specification set. Start at `spec/README.md`. `spec/api/registry.json` is the command registry |
| `spec/plan/` | The original build plan: `README.md`, `items.md`, `execution.md`, `build-brief.md` |
| `packages/plexus/` | Main package: `bin/plexus.js`, `src/core/<module>/`, `src/front/{cli,mcp,http}/`, `src/dashboard/`, `content/` (instruction text, copy of `spec/instructions/core`), `migrations/`, `plugins/<plugin-id>/` (`host-orca`, `host-claude-code`, `runtime-claude-code`, `integration-github`, `integration-jira`, `integration-confluence`, `integration-slack`), `test/` |
| `packages/plugin-sdk/` | `plexus-plugin-sdk`: `serve(impl)` and the protocol module |
| `packages/plugin-testkit/` | Contract test kit and the fake plugins |
| `packages/tray/` | Electron tray app (`launchd/` holds the macOS agent installer); not published to npm |
| `spikes/` | Spike scripts and findings; not shipped |
| `scripts/` | Repository checks (spec coverage, registry copy, docs commands, CI checks), icon renderer |
| `docs/` | `user-guide.md`, `operations-guide.md`, `development.md`, `plugin-author-guide.md`, `release.md`, `design.html` |

A running install keeps its own checkout and folders; see `docs/development.md` and `docs/operations-guide.md`. Never touch a running server, its data or config folders, or the tray from a task unless the task says so.

## Commands

All commands run unchanged in PowerShell, `cmd.exe`, bash and zsh.

| Task | Command |
|---|---|
| Install | `npm ci` |
| Lint and format check | `npm run lint` |
| Type check | `npm run typecheck` |
| All unit and acceptance tests | `npm test` |
| One test by name | `node --test --test-name-pattern="behaviour:JOB-04" "packages/*/test/**/*.test.js"` |
| Dashboard (browser) tests | `npm run test:ux` |
| Spec, docs and coverage checks | `npm run check:spec`, `npm run check:docs`, `npm run check:coverage` |
| Registry copy after a `registry.json` change | `npm run sync:registry` |
| Plugin contract kit | `npx plexus-plugin-testkit <plugin folder>` |
| Plan checks | `node spec/plan/tools/check-plan.mjs` |

`npm run test:e2e` is a placeholder that exits 0; the end-to-end coverage is in the `test/` folders and the `*.ux.js` browser tests.

## Rules

1. **Spec and code move together.** A change to behaviour, a command, a schema, a config key or instruction text changes `spec/` in the same pull request (or a spec pull request merged first), and `npm run check:spec` passes. `packages/plexus/content/` must stay byte-identical to `spec/instructions/core` (parity test), and the vendored copies of `spec/api/registry.json` and the schemas must match (`npm run sync:registry`). The CI check `spec-frozen` refuses only an `item/*` branch that changes `spec/`; `iter/*` and `fix/*` branches may.
2. **Use only names the spec defines.** A new command, argument, error code, event type, config key, path or enum value is added to the spec (registry, schema, prose) in the same change, not invented in code alone. When two spec files disagree, stop and ask.
3. **Tests first, or in the same pull request.** Item branches commit tests before code. Name each test `<source>:<id>` (`behaviour:JOB-01`, `api:C5`, `kit:P3`, `ux:UX-board-04`, `plan:<id>`). Never delete, skip or weaken a test; if a test asserts old behaviour you changed, change it in the same pull request and say why. `tests-frozen` guards `item/*` branches.
4. **Write only under your brief's Outputs** and their tests. Shared files take append-only changes unless the brief says otherwise.
5. **No new runtime dependency.** Runtime dependencies are `yaml`, `markdown-it`, `ajv`, `ajv-formats`, pinned exactly. A dev dependency needs a reason in the report. Do not change `package-lock.json` unless your brief allows it.
6. **Deterministic tests.** Use the injected clock and id generator and the helpers in `packages/plexus/test/helpers/`. No real time, randomness, network or home folder.
7. **Commits:** `git commit -s` (DCO sign-off) under the configured git identity, subject starting with the work id (item id, or the iteration id such as `UI-7`), trailer `Assisted-by: <model id>`. Branches: `item/<id>-<slug>` for plan items, `iter/<id>-<slug>` for iteration work.
8. **Windows-safe code.** Paths through `node:path`. Child processes with `execFile` or `spawn` and an argument array, never a shell string; spawn `process.execPath` for Node scripts. Close files and databases before rename or delete; retry `EPERM`, `EBUSY`, `EACCES`. Bind to `127.0.0.1`. Write LF. Platform-only tests use `onlyOn`/`skipOn` from `test/helpers/platform.js`.
9. **Windows-safe scripts.** No `&&`, `||`, `VAR=value cmd`, `rm`, `cp`, `sed`, `grep`, `$(...)` or shell globs in npm scripts, briefs or acceptance. A multi-step check is a Node script run with `node`.
10. **Match the surrounding code.** JavaScript ES modules with JSDoc types; no build step. Comment only where the reason is not evident.
11. **No outward actions.** Do not push, open pull requests, or post anywhere unless your brief says so.
12. **One item per session.** At about 60 percent context, commit what passes, write a `partial` report and stop.
13. **No private or employer-specific content** (names, hosts, ids, internal URLs, real tokens) anywhere in the repository, including examples, tests, docs and commit messages. Use `example.com`, `example-org` and made-up names.

## Iteration conventions

- **Branches and worktrees.** `iter/<id>-<slug>` (or `fix/<slug>`), each in its own git worktree (made by hand, for example `git worktree add ../px-<name> -b iter/<id>-<slug> origin/main`, or by the host for a `new_worktree` placement, in whatever folder the host chooses). Never run `git checkout` or `git switch` in the main checkout: a running install may be started from it. Remove the worktree after the merge.
- **Pull requests.** Small, one concern. Tests change in the same pull request; list what changed and why. A new or changed command or argument needs `spec/api/registry.json` updated and `npm run sync:registry` run (the generated `spec/api/commands/*.md` and the vendored copies follow). Wait for all CI checks green (about 15 to 20 minutes; Windows unit is the slow leg), then squash-merge with `gh pr merge <n> --squash --delete-branch`.
- **Known CI flakes**, rerun with `gh run rerun <run> --failed` from an account that may rerun jobs: a macOS `unit` or `package` job cancelled with no steps run and the annotation "The job was not acquired by Runner of type hosted even after multiple attempts" (GitHub had no macOS arm64 runner free; no test hangs; these legs run on pushes to main only, and pull requests run unit on Linux and Windows with Node 22.13.0), Windows `SV-3-2` (wincred) and `SV-8-7`, `helper:folders-03` once, `UX-board-menu-02`.
- **Live checks** use a scratch server on its own port and folders (for example port 7431, data under a scratch folder, an in-memory secret store), started from a **stripped environment** like the tray's or the login item's (no inherited `ORCA_*`, `PLEXUS_*` or `PATH` extras): a scratch server that inherits a terminal's environment hides real bugs. Stop only the processes you started, by numeric PID. Never use the owner's server, data, config or tray.
- **Reports and handover.** Work notes live outside this repository (the build coordinator's folder). Spec and docs describe the system as built; they are updated when behaviour changes, not afterwards.

## Reporting

Write the report at the path your brief gives, in the format of `spec/plan/execution.md` section 6.2: Result, What was done, Evidence, Self-check (the ten lines of section 5.3), Diff size, Test changes after the tests-first commit, Open questions, Proposed outward actions, Context. Then send one `worker_done` to the session that started you, with the report path. Report failure plainly; a `partial` report with accurate notes is better than a claimed success.

Questions go to the session that started you with `orca orchestration ask`; end your turn and wait for the answer.

## Where things live

- `spec/README.md`: spec reading order and name owners. `spec/plan/`: items, execution rules and the brief template (item runs only).
- `docs/user-guide.md` (everyday use), `docs/operations-guide.md` (install layout, launchd, tray, backup, troubleshooting), `docs/development.md` (working on Plexus through Plexus), `docs/plugin-author-guide.md`, `docs/release.md`, `CHANGELOG.md`.
- A changed user-visible behaviour updates `docs/` and adds a changelog fragment `changes/<name>.md` (format in `changes/README.md`; never edit `CHANGELOG.md` directly) in the same pull request. `npm run check:docs` verifies every `plexus ...` command written in `docs/*.md` against the registry.

## Models

Coordinators map a tier to a model when starting a session. The agent runtime and model ids depend on the machine; use the table for the platform you are on. In the iteration phase the usual worker is a sub-agent (Sonnet class) started by the coordinator with a written brief, and reviews and design work use the `deep` tier.

| Tier | Use for | Avoid for |
|---|---|---|
| cheap | Size S items marked `cheap` in `items.md`: skeleton, licence and community files | Any item touching credentials, approval, permission files or concurrency |
| default | Size S and M items marked `default`; lane orchestrators; integrators; documentation reviews | Items marked `deep`; reviews of code |
| deep | Items marked `deep` and all L items; the build coordinator; every code review; escalated runs | Routine S items where a lower tier passed |

### On Windows: OpenCode with OpenRouter

All three tiers run in the `opencode` agent (version 2): the coordinator starts a worker with `--agent opencode --model <model id>`. Model ids use opencode's `provider/model` form.

| Tier | Model | Cost note | Context notes |
|---|---|---|---|
| cheap | `openai/gpt-6-luna` | Lowest cost; not yet measured | Not yet measured; keep read lists short |
| default | `google/gemini-3.8-flash` | Mid cost; not yet measured | Not yet measured |
| deep | `google/gemini-4-carbon` | Highest cost; not yet measured | Not yet measured |

### On macOS: GitHub Copilot

All three tiers run in the `copilot` agent. Use low-complexity work (summaries, file analysis, search) on `claude-haiku-4.5`.

| Tier | Preferred model | Cost note | Context notes |
|---|---|---|---|
| low (summaries, analysis, search) | `claude-haiku-4.5` | Not yet measured | Not yet measured |
| cheap | `claude-sonnet-5.5` | Not yet measured | Not yet measured |
| default | `claude-sonnet-5.5` | Not yet measured | Not yet measured |
| deep | `claude-opus-5.5` | Not yet measured | Not yet measured |

#### Setting the model (tested 2026-12-01)

Orca rejects `--model` for `copilot` (`worker-start` and `agent launch` both fail with "does not support launch-time model selection"). A structured worker (`worker-start --agent copilot`, the default) runs `copilot --acp`; Orca sets its model itself to `claude-opus-5.5`, effort `medium`, ignoring `~/.copilot/settings.json`. Do not use that path unless Opus is what you want.

For any other model, start a terminal-surface agent, switch its model with `/model`, then dispatch to it:

1. `orca agent launch --agent copilot --surface terminal --worktree <selector> --json` and note `outcome.handle`. It starts on the settings default, `claude-sonnet-5.5`, with `--yolo` (Orca's `agentDefaultArgs.copilot`), so there is no trust or approval prompt.
2. If the tier is not Sonnet: `orca terminal send --terminal <handle> --text "/model <model id>" --enter`. Copilot prints "Model changed from … to …"; check the footer with `orca terminal read --terminal <handle>`.
3. `orca orchestration worker-start --environment local --spec-file <spec> --terminal <handle>`. Pass no `--agent`, `--model` or `--worktree`: Orca refuses `--agent` and `--model` with `--terminal`, and without `--worktree` it uses the terminal's own workspace.

The worker then reports with `worker_done` as usual. A terminal worker is one long-lived conversation, so use a fresh terminal for each item and close it afterwards (`orca terminal close --terminal <handle>`). Do not use `launch --model`, `terminal create --command "copilot --model …"` (needs a trust answer and per-command approvals), or a `/model` message sent as task text to a structured worker (it is passed as text, not run).

The `Assisted-by:` trailer names the model the worker actually ran on; confirm it from the terminal footer or the worker's own report.

Record measured cost and context limits per tier here after the first sprint, and revise the tier assignments in `items.md` if a tier fails more often than the escalation rule allows.

## Escalation (coordinator-run items)

The full rules are `spec/plan/execution.md` sections 1.2 and 5.4. In short:

1. A failed attempt is a run that ends `failed`, ends `partial` with no new passing scenario, ends without a report, is stopped as stuck, or receives its second `changes` review.
2. After 2 failed attempts at one tier, the next run uses the next tier in the Models table: `cheap` to `default`, `default` to `deep`.
3. After 2 failed attempts at `deep`, the coordinator splits the item or sends it to the project owner.
4. An item part uses at most 5 sessions across all tiers; then it goes to the project owner.
5. An item that touches credentials, approval, hashes or permission files runs at `deep` whatever its row says.
6. A spec defect found during an item run goes to the coordinator as a spec change request (file, section, problem, proposed text); outside item runs, fix it in a spec pull request. Class B changes (new names, changed behaviour, security rules) are decided by the project owner.

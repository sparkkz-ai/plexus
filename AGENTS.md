# AGENTS.md

Read this file first. It applies to every agent working in this repository: build workers, reviewers, integrators and orchestrators.

## Project

Plexus is a local work assistant for people who run coding agents. A server on `127.0.0.1` owns a data folder and a config folder (both git repositories), runs plugins for agent hosts, agent runtimes and integrations, and lets agents draft outward actions that the user approves before anything is sent. It ships as the npm package `@<scope>/plexus` (command `plexus`), an SDK and contract test kit for plugin authors, and an optional Electron tray app.

The specification under `spec/` defines every name, format, command and behaviour. The code implements it. Where the code and `spec/` differ, the code is wrong.

## Repository map

| Path | Holds |
|---|---|
| `spec/` | The specification set. Read only. Start at `spec/README.md` |
| `spec/plan/` | The build plan: `README.md`, `items.md` (work items), `execution.md` (how the build runs), `build-brief.md` |
| `packages/plexus/` | Main package: `bin/plexus.js`, `src/core/<module>/`, `src/front/{cli,mcp,http}/`, `src/dashboard/`, `content/`, `migrations/`, `plugins/<plugin-id>/`, `test/` |
| `packages/plugin-sdk/` | `plexus-plugin-sdk`: `serve(impl)` and the protocol module |
| `packages/plugin-testkit/` | Contract test kit and the fake plugins |
| `packages/tray/` | Electron tray app; not published to npm |
| `e2e/` | End-to-end tests: real server, fake plugins, temporary folders |
| `spikes/` | Spike scripts and findings; not shipped |
| `scripts/` | Repository checks (spec coverage, registry copy, CI checks) |
| `docs/` | User, operations and plugin author guides |

## Commands

All commands run unchanged in PowerShell, `cmd.exe`, bash and zsh.

| Task | Command |
|---|---|
| Install | `npm ci` |
| Lint and format check | `npm run lint` |
| Type check | `npm run typecheck` |
| All unit and acceptance tests | `npm test` |
| One test by name | `node --test --test-name-pattern="behaviour:JOB-04" "packages/*/test/**/*.test.js"` |
| Spec checks | `npm run check:spec` |
| Plugin contract kit | `npx plexus-plugin-testkit <plugin folder>` |
| End-to-end tests | `npm run test:e2e` |
| Plan checks | `node spec/plan/tools/check-plan.mjs` |

## Rules

1. **Never edit `spec/`.** A spec defect is reported to your coordinator with file, section, problem and proposed text. A CI check refuses an item branch that changes `spec/`.
2. **Use only names the spec defines.** When a command, argument, error code, event type, config key, path or enum value is missing, or two spec files disagree, stop and ask. Do not invent a name.
3. **Tests first.** Commit the tests for your item before any code. Name each test `<source>:<id>` (`behaviour:JOB-01`, `api:C5`, `kit:P3`, `ux:UX-board-04`). Do not delete, skip or weaken a test from that commit; if a test seems wrong, report it.
4. **Write only under your brief's Outputs** and their tests. The shared files listed in `spec/plan/execution.md` section 2 take append-only changes.
5. **No new runtime dependency.** Runtime dependencies are `yaml`, `markdown-it`, `ajv`, `ajv-formats`, pinned exactly. A dev dependency needs a reason in the report. Do not change `package-lock.json` unless your brief allows it.
6. **Deterministic tests.** Use the injected clock and id generator and the helpers in `packages/plexus/test/helpers/`. No real time, randomness, network or home folder.
7. **Commits:** `git commit -s` (DCO sign-off) under the configured git identity, subject starting with the item id, trailer `Assisted-by: <model id>`. Branch `item/<id>-<slug>`.
8. **Windows-safe code.** Paths through `node:path`. Child processes with `execFile` or `spawn` and an argument array, never a shell string; spawn `process.execPath` for Node scripts. Close files and databases before rename or delete; retry `EPERM`, `EBUSY`, `EACCES`. Bind to `127.0.0.1`. Write LF. Platform-only tests use `onlyOn`/`skipOn` from `test/helpers/platform.js`.
9. **Windows-safe scripts.** No `&&`, `||`, `VAR=value cmd`, `rm`, `cp`, `sed`, `grep`, `$(...)` or shell globs in npm scripts, briefs or acceptance. A multi-step check is a Node script run with `node`.
10. **Match the surrounding code.** JavaScript ES modules with JSDoc types; no build step. Comment only where the reason is not evident.
11. **No outward actions.** Do not push, open pull requests, or post anywhere unless your brief says so.
12. **One item per session.** At about 60 percent context, commit what passes, write a `partial` report and stop.

## Reporting

Write the report at the path your brief gives, in the format of `spec/plan/execution.md` section 6.2: Result, What was done, Evidence, Self-check (the ten lines of section 5.3), Diff size, Test changes after the tests-first commit, Open questions, Proposed outward actions, Context. Then send one `worker_done` to the session that started you, with the report path. Report failure plainly; a `partial` report with accurate notes is better than a claimed success.

Questions go to the session that started you with `orca orchestration ask`; end your turn and wait for the answer.

## Where to find the plan

- `spec/plan/items.md`: every item with inputs, outputs, dependencies, acceptance, size and tier.
- `spec/plan/execution.md`: roles, lanes, integration points, merge protocol, model policy, run management, Windows notes.
- `spec/plan/build-brief.md`: the brief template.
- `spec/README.md`: spec reading order and name owners.

## Models

Coordinators map an item's tier to a model when starting a session. The agent runtime and model ids depend on the machine running the build; use the table for the platform you are on.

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

## Escalation

The full rules are `spec/plan/execution.md` sections 1.2 and 5.4. In short:

1. A failed attempt is a run that ends `failed`, ends `partial` with no new passing scenario, ends without a report, is stopped as stuck, or receives its second `changes` review.
2. After 2 failed attempts at one tier, the next run uses the next tier in the Models table: `cheap` to `default`, `default` to `deep`.
3. After 2 failed attempts at `deep`, the coordinator splits the item or sends it to the project owner.
4. An item part uses at most 5 sessions across all tiers; then it goes to the project owner.
5. An item that touches credentials, approval, hashes or permission files runs at `deep` whatever its row says.
6. Spec defects and missing names go to the coordinator as spec change requests; class B requests (new names, changed behaviour, security rules) are decided by the project owner.

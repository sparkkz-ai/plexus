# Contributing to Plexus

Thank you for helping. This guide covers setting up a workspace, how changes are made, signing off commits, and tests.

Read [AGENTS.md](AGENTS.md) as well: its rules apply to people and agents alike. By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Decisions are made as described in [GOVERNANCE.md](GOVERNANCE.md).

Do not report security vulnerabilities in issues or pull requests; follow [SECURITY.md](SECURITY.md).

## Setup

You need Node.js 22.18 or later and git 2.40 or later.

```sh
git clone https://github.com/sparkkz-ai/plexus.git
cd plexus
npm ci
npm test
```

All commands run unchanged in PowerShell, `cmd.exe`, bash and zsh.

| Task | Command |
|---|---|
| Install | `npm ci` |
| Lint and format check | `npm run lint` |
| Type check | `npm run typecheck` |
| All unit and acceptance tests | `npm test` |
| One test by name | `node --test --test-name-pattern="behaviour:JOB-04" "packages/*/test/**/*.test.{js,ts}"` |
| Docs commands | `npm run check:docs` |
| Validate changelog fragments | `npm run check:changes` |
| Plugin contract kit | `node packages/plugin-testkit/bin/plexus-plugin-testkit.js <plugin folder>` |

## How changes are made

One concern per pull request, on an `iter/<id>-<slug>` or `fix/<slug>` branch in a git worktree: see [docs/development.md](docs/development.md). Tests and docs change in the same pull request as the code. The code and its tests define the behaviour; there is no separate specification. A pull request is squash-merged when every check passes, and no one commits directly to `main`.

### Repositories and checkouts at a glance

| Path | What | Rule |
|---|---|---|
| `~/hacks/plexus` (any path) | The development clone of the repository | Stay on `main`. Never `git checkout` here; make a worktree. |
| `~/hacks/px-<name>`, or the folder the host chose for a `new_worktree` placement | A worktree per branch, from `origin/main` | All edits and checks happen here; remove it after the merge. Location is the host's choice (Orca: its own workspace folder). |
| `~/plexus/app` | A detached worktree of the **same** repository; the live server runs this code | Never edit. After a merge: `git fetch`, `git checkout --detach origin/main`, `npm ci` if the lockfile changed, restart the server. There is no build step (only the tray app is built). |
| `~/plexus/data`, the OS config folder, `~/plexus/orchestrator`, `workers`, `job-orchestrators` | Live data, settings and agent session folders | Not for experiments. |

Agents that change Plexus are placed in a worktree of the development clone (`new_worktree`), never in the app checkout. A test server needs its own port, its own folders and an in-memory secret store, because the OS keychain entry is shared with the live server.

## Changelog

A user-visible change adds a fragment file `changes/<name>.md` in the same pull request. Do not edit `CHANGELOG.md`: every pull request appending to it conflicts with the others. The format is in [changes/README.md](changes/README.md); `npm run changelog` folds the fragments into `CHANGELOG.md` at release.

## Commits and the DCO

Plexus is licensed under Apache-2.0 and uses the [Developer Certificate of Origin](https://developercertificate.org/) instead of a contributor licence agreement. Sign off every commit:

```sh
git commit -s
```

This adds a `Signed-off-by:` trailer certifying that you have the right to submit the change. The `dco` check fails a pull request with any commit that lacks it.

- Start the subject with the branch's id.
- If an AI model helped write the change, add the trailer `Assisted-by: <model id>`.
- Do not rewrite a commit a reviewer has already seen.

## Tests

- Every behaviour change comes with a test, named `<area>:<id> <what it shows>`, for example `behaviour:JOB-01`.
- Do not delete, skip or weaken a test to get a pass. If a test asserts behaviour you changed, change it and say why in the pull request.
- Tests are deterministic: use the injected clock and id generator and the helpers in `packages/plexus/test/helpers/`. No real time, randomness, network or home folder.

## Code

- New files are TypeScript, which Node runs directly without a build step; older files are JavaScript with JSDoc types and convert when they change substantially.
- No new runtime dependency. The runtime dependencies are `yaml`, `markdown-it`, `ajv` and `ajv-formats`, pinned exactly. A new dev dependency needs a reason in the pull request.
- Windows-safe: paths through `node:path`; child processes with `execFile` or `spawn` and an argument array, never a shell string; bind to `127.0.0.1`; write LF line endings.
- npm scripts use no shell operators or Unix-only commands; a multi-step check is a Node script run with `node`.

## Issues

Use the issue forms: bug report, feature request, or plugin issue. Security reports go through [SECURITY.md](SECURITY.md), never a public issue.

# Contributing to Plexus

Thank you for helping. This guide covers setting up a workspace, the item workflow every change follows, signing off commits, and writing tests first.

Read [AGENTS.md](AGENTS.md) as well: its rules apply to people and agents alike. By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Decisions are made as described in [GOVERNANCE.md](GOVERNANCE.md).

Do not report security vulnerabilities in issues or pull requests; follow [SECURITY.md](SECURITY.md).

## Setup

You need Node.js 22.13 or later and git 2.40 or later.

```sh
git clone https://github.com/sparkkz-ai/plexus.git
cd plexus
npm ci
npm test
npm run check:spec
```

All commands run unchanged in PowerShell, `cmd.exe`, bash and zsh.

| Task | Command |
|---|---|
| Install | `npm ci` |
| Lint and format check | `npm run lint` |
| Type check | `npm run typecheck` |
| All unit and acceptance tests | `npm test` |
| One test by name | `node --test --test-name-pattern="behaviour:JOB-04" packages/plexus/test` |
| Spec checks | `npm run check:spec` |
| Plugin contract kit | `npx plexus-plugin-testkit <plugin folder>` |
| End-to-end tests | `npm run test:e2e` |
| Plan checks | `node spec/plan/tools/check-plan.mjs` |

## The specification comes first

The specification under [`spec/`](spec/README.md) defines every name, format, command and behaviour. The code implements it; where they differ, the code is wrong.

- Do not change `spec/` in an item pull request. The `spec-frozen` check refuses an `item/` branch that changes a file under `spec/`.
- If the spec is wrong, incomplete or contradicts itself, open a spec change request instead (see [GOVERNANCE.md](GOVERNANCE.md)).
- Use only names the spec defines: commands, arguments, error codes, event types, config keys, paths and enum values. If a name you need is missing, ask; do not invent one.

## The item workflow

Work is planned as items in [`spec/plan/items.md`](spec/plan/items.md). Each item is one pull request (plan decision PD5).

1. **Pick an item** whose dependencies have merged. Its row lists inputs, outputs, dependencies and acceptance.
2. **Branch** from current `main` as `item/<id>-<slug>`, where the slug is two to four lowercase words joined by hyphens, for example `item/DS-3a-document-grammar`. A fix run uses `item/<id>-fix-<n>`.
3. **Commit the tests first** (see below), then the code. Write only under the item's outputs and their tests.
4. **Rebase** on `origin/main` and rerun `npm test` before review.
5. **Review.** A reviewer reads the diff and gives a verdict, `approve` or `changes`, before the pull request is opened.
6. **Open the pull request** titled `<id> <title>`, using the pull request template: the report's Result line, the reviewer verdict and the self-check.
7. **Merge.** The pull request is squash-merged when the required checks pass. No approving GitHub review is required; the pull request is the record of the work. No one commits directly to `main`.

The required checks are `lint`, `typecheck`, `unit`, `check:spec`, `contract-kit`, `e2e`, `dco`, `spec-frozen` and `tests-frozen`, and the branch must be up to date with `main`. The full protocol is in [`spec/plan/execution.md`](spec/plan/execution.md) section 4.

## Commits and the DCO

Plexus is licensed under Apache-2.0 and uses the [Developer Certificate of Origin](https://developercertificate.org/) instead of a contributor licence agreement. Sign off every commit:

```sh
git commit -s
```

This adds a `Signed-off-by:` trailer certifying that you have the right to submit the change. The `dco` check fails a pull request with any commit that lacks it.

- The first commit's subject is `<id> Add tests for <title>`; later subjects are `<id> <imperative summary>`.
- If an AI model helped write the change, add the trailer `Assisted-by: <model id>`.
- Do not rewrite a commit a reviewer has already seen.

## Tests first

Tests are written before the code, in the same item, and committed before the code on the branch (plan decision PD4).

- The first commit holds only tests and fixtures, and those tests fail at that commit.
- Every acceptance scenario becomes one `node:test` case named `<source>:<id>`, for example `behaviour:JOB-01`, `api:C5`, `kit:P3` or `ux:UX-board-04` (plan decision PD3). `npm run check:spec` lists scenario ids that have no test.
- Do not delete, skip or weaken a test from the first commit. The `tests-frozen` check refuses it. If a test seems wrong, say so in the pull request.
- Tests are deterministic: use the injected clock and id generator and the helpers in `packages/plexus/test/helpers/`. No real time, randomness, network or home folder.

## Code

- JavaScript ES modules with JSDoc types; no build step. Match the surrounding code.
- No new runtime dependency. The runtime dependencies are `yaml`, `markdown-it`, `ajv` and `ajv-formats`, pinned exactly. A new dev dependency needs a reason in the pull request.
- Windows-safe: paths through `node:path`; child processes with `execFile` or `spawn` and an argument array, never a shell string; bind to `127.0.0.1`; write LF line endings.
- npm scripts use no shell operators or Unix-only commands; a multi-step check is a Node script run with `node`.

## Issues

Use the issue forms: bug report, feature request, or plugin issue. Security reports go through [SECURITY.md](SECURITY.md), never a public issue.

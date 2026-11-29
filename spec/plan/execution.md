# Plexus v1 execution guide

This guide says how agents build the plan in `items.md` in Orca: roles, lanes, integration checkpoints, branches and merges, the use of lower-cost models, run records, and Windows and macOS rules. Every rule can be checked by a person or a script.

Terms:

- **Orca**: a multi-agent IDE. It creates git worktrees, starts agent sessions in them, and carries mail between sessions (`orca orchestration` commands). A **coordinator** session starts **workers**; each worker reports once with a `worker_done` message.
- **Build folder**: a separate git repository, `plexus-build/`, holding briefs, reports, status boards and logs. It is not the product repository and is not published.
- **Run**: one session's attempt at one item, numbered from 1 per item. Numbers never repeat.
- **SCR**: a spec change request, a file describing a defect in `spec/` and the proposed fix.

## 1. Roles

### 1.1 What each role may do

| Role | Tier | Count | May | May not | Decides |
|---|---|---|---|---|---|
| Build coordinator | deep | 1 | Start and stop any session; write briefs; push item branches; open and squash-merge pull requests after review; revert on `main`; file and classify SCRs; edit boards and the log | Edit product code or tests; merge a change to `spec/`; change an item's acceptance | Item order within the dependency graph; tier escalation; which lanes get orchestrators; SCR class (4.6) |
| Lane orchestrator | default | 0 to 3 | Write briefs for its lane; start build workers and reviewers for its lane within its slot count; verify reports; edit its lane's board | Merge; push; start work outside its lane | Order of its lane's ready items; whether a report goes to review |
| Build worker | item's tier | up to 4 | Write files under the brief's Outputs and their tests; commit on its branch; run local commands | Push; open pull requests; change `spec/`; change a tests-first test without reporting it; add a runtime dependency | Implementation choices inside its Outputs |
| Reviewer | deep | up to 1 | Read the item worktree, diff and specs; run tests; write `review.md` | Edit the worktree; push; merge | Verdict `approve` or `changes`, with numbered findings |
| Integrator | default | up to 1 | Check out `main` at a named commit in its own worktree; run checkpoint tests; write the integration report and test-only reproductions on `integrate/I<n>-<date>` | Fix product code; merge | Whether a checkpoint passed; which item owns each failure |

A person, the project owner, is above the coordinator. Only the person approves a change to `spec/` (plan decision PD1), decides class B SCRs and the open decisions OD1 to OD4, and edits `AGENTS.md` section "Models".

### 1.2 Escalation path

1. A blocked build worker asks the session that started it (`orca orchestration ask`). It never guesses a missing name.
2. A lane orchestrator answers questions about its lane's code. It forwards to the coordinator questions about a spec defect, another lane's files, a shared file, or the tier.
3. The coordinator answers or files an SCR. It forwards to the person class B SCRs, security questions the specs do not settle, open decisions, and items that failed twice at tier `deep`.
4. The person answers in the coordinator's chat or in the SCR file; the coordinator records the answer in the daily log.

A question waits at most one coordinator loop (6.4) before it is answered or forwarded.

### 1.3 Orca mapping

The person starts the coordinator: an Orca agent session in the build folder, at tier `deep`, told to read `AGENTS.md` and this guide. Its first command creates the Orca run that holds all build mail: `orca orchestration run-create --objective "Plexus v1 build"`. A replacement coordinator rebinds with `orca orchestration run-use` (6.5).

| Role | Started by | Worktree | Display name | Worktree name | Mail it sends | Released when |
|---|---|---|---|---|---|---|
| Coordinator | the person | build folder | `coord` | — | `reply` | never; restarted daily |
| Lane orchestrator | coordinator, `--keep-open` | `--worktree new-top-level` on `main`, read only | `lane:<lane>` | `px-lane-<lane>` | `ask`, `escalation`, `worker_done` when idle | its lane has no ready or running item |
| Build worker | coordinator or lane orchestrator | `--worktree new-top-level` from `main` | `build:<id>#<n>` | `px-<id>-<n>` | `ask`, `escalation`, one `worker_done` | report read; worktree kept until merge |
| Reviewer | coordinator or lane orchestrator | the item's, `--worktree path:<worktree>` | `review:<id>#<n>` | — | one `worker_done` | `review.md` read |
| Integrator | coordinator | `--worktree new-top-level` at the checkpoint commit | `integrate:I<n>` | `px-I<n>-<date>` | one `worker_done` | report read |

Build worker start (one line; the model id is the item tier's row in `AGENTS.md` "Models"):

```
orca orchestration worker-start --spec-file plexus-build/runs/DS-3a/1/brief.md
  --task-title "build:DS-3a#1" --display-name "build:DS-3a#1"
  --worktree new-top-level --repo name:plexus --base-branch main --name px-DS-3a-1
  --agent claude --model <model id for the tier> --setup skip --json
```

Rules:

- Pass the brief as a file with `--spec-file`, never inline; the file is the record of what was asked.
- Save the JSON receipt as `dispatch.json` in the run's folder in the build folder (6.1): task id, dispatch id, worktree path, terminal handle.
- Orca names a new worktree's branch itself. The worker's first step is `git branch -m item/<id>-<slug>`.
- A reviewer reuses the item's worktree, so `--name`, `--repo` and `--base-branch` are not passed.
- Read progress with `orca orchestration worker-read`, mail with `orca orchestration check`; answer with `orca orchestration reply --id <message id>`.
- After the report is read, `orca orchestration worker-release`. After the branch merges, `orca worktree rm`. Never remove a worktree holding commits that are not on a pushed branch.
- Orca 1.4.278 allowed two levels below the coordinator (SP-2); children join the coordinator's Run, and a child's `worker_done` goes to the worker that started it. A lane orchestrator's brief must say it is asked to start workers, because Orca's preamble forbids helpers otherwise. If a lane orchestrator's `worker-start` is refused, the coordinator starts the worker from the lane's brief and forwards the report path to the lane orchestrator.
- A worker cannot `run-use` its own Run (`worker_cannot_coordinate_own_run`). After `run-use`, the old coordinator's `check` is refused (`consumer_fenced`) and the whole Run mailbox, read and unread, belongs to the new one.
- Instructions to a worker go in the brief file. Claude's auto mode may refuse a command that a mailed message asks for.

## 2. Lane charters

Items in a lane merge in the order given. An item may merge before an earlier-listed one only when neither depends on the other and their Outputs differ.

**Shared files** belong to no lane: root `package.json`, `package-lock.json`, `biome.json`, `tsconfig.json`, `.gitattributes`, `.github/workflows/ci.yml`, `packages/plexus/src/core/registry/handlers.js` (the index of command handler modules), and `packages/plexus/test/helpers/`. Any item may append to `handlers.js` (one import and one map entry per module) and add a script line to `package.json`. Any other change to a shared file needs the coordinator's approval written in the brief.

Paths below are relative to `packages/plexus/` unless they start with `packages/`, `.github/` or a root file. Each lane also owns the tests matching its folders.

### 2.1 Core spine

- **Items:** SK-1 to SK-4; DS-1, DS-2, DS-3a, DS-3b, DS-4, DS-5a, DS-5b, DS-6 to DS-9; RG-1a, RG-1b, RG-2 to RG-4, RG-5a, RG-5b, RG-6, RG-7; SV-1 to SV-6; SE-1a, SE-1b, SE-2, SE-3a, SE-3b, SE-4, SE-5; OB-1, OB-2a, OB-2b, OB-3, OB-4.
- **Files:** repository root, `spec/`, `scripts/` and `.github/workflows/ci.yml` (SK items only); `bin/`; `src/core/` folders `ids`, `rank`, `jcs`, `schemas`, `store`, `events`, `render`, `git`, `cards`, `config` (except its `commands` subfolder, which is the Layers lane's), `registry`, `jobs`, `runs`, `intake/items`, `server`, `auth`, `secrets`, `sessions`, `mail`, `needs-you`, `roles`, `outbox`, `policy`; `src/front/cli/` (not `client/init`, `client/login`, `client/uninstall`, `client/restore`), `src/front/mcp/`, `src/front/http/`.
- **Merge order:** SK-1; SK-2, SK-4; SK-3; DS-1, DS-2; DS-3a, DS-4, DS-9; DS-3b; DS-5a, DS-6; DS-5b; DS-7, DS-8; RG-1a; RG-1b; RG-2, RG-3, RG-4, RG-5a, RG-7; RG-5b; RG-6; SV-3; SV-2; SV-1; SV-4, SV-5; SV-6; SE-1a; SE-1b; SE-2, SE-3a; SE-3b; SE-4, SE-5; OB-1; OB-2a; OB-2b; OB-3, OB-4.
- **Exit check:** I1, I2 and I3 passed; I4 passed with `integration-fake`.

### 2.2 Plugins

- **Items:** PS-1, PS-2, PS-3a, PS-3b, PS-4, PS-5a, PS-5b, PS-6; RC-1, RC-2; HC-1a, HC-1b, HC-2; HO-1a, HO-1b, HO-2; IG-1a, IG-1b, IG-2, IG-3; IJ-1; IS-1.
- **Files:** `packages/plugin-sdk/`, `packages/plugin-testkit/`; `src/core/supervisor/`, `src/core/packages/`; `plugins/<plugin-id>/` except `fragments/`.
- **Merge order:** PS-1; PS-2; PS-3a; PS-3b; PS-4; PS-5a; PS-5b; PS-6; RC-1, HC-1a, HO-1a, IG-1a (each after its spike); RC-2, HC-1b, HO-1b, IG-1b; IG-2; IG-3, IJ-1, IS-1; HC-2, HO-2.
- **Exit check:** `npx plexus-plugin-testkit <folder>` passes for the three fakes and every first-party plugin on three platforms; HC-2 and HO-2 output recorded; I7 passed.

### 2.3 Operations

- **Items:** SC-1a, SC-1b, SC-2; OP-1a, OP-1b, OP-2, OP-3a, OP-3b.
- **Files:** `src/core/` folders `scheduler`, `intake` (not `intake/items`), `storage`, `migrations`, `doctor`; `migrations/`; `src/front/cli/client/restore/`.
- **Merge order:** SC-1a; SC-1b, OP-2; OP-1a, OP-3a; SC-2, OP-1b; OP-3b.
- **Exit check:** I6 passed; every doctor id in `behaviour/doctor.md` has a test.

### 2.4 Layers

- **Items:** LY-1, LY-2, CT-1, LY-3a, LY-3b, LY-4.
- **Files:** `src/core/` folders `layers`, `assembler`, `proposals`, and the `commands` subfolder of `src/core/config/`; `content/`; `plugins/*/fragments/`.
- **Merge order:** LY-1; LY-2; CT-1, LY-4; LY-3a; LY-3b.
- **Exit check:** `kit:L-1` to `kit:L-5`, `behaviour:CP-01` to `CP-15`, `api:CP1` to `CP11` pass; `check-instructions.mjs` passes on `content/`.

### 2.5 Dashboard

- **Items:** DB-0, DB-1a, DB-1b, DB-2a, DB-2b, DB-3, DB-4, DB-5, DB-6a, DB-6b, DB-7a, DB-7b, DB-8, DB-9, DB-10.
- **Files:** `src/dashboard/`; `test/dashboard/`. The page reaches the server only through `/api/q/`, `/api/cmd/` and `/api/events`, and imports nothing from `src/core/` except the JCS module for the hash check.
- **Merge order:** DB-0; DB-1a; DB-1b; DB-2a, DB-4; DB-2b, DB-5; DB-3, DB-6a; DB-6b, DB-7a; DB-7b; DB-8, DB-9; DB-10.
- **Exit check:** every `ux:` scenario except `UX-tray-` passes on Linux CI; I5 passed.

### 2.6 Tray

- **Items:** TR-1a, TR-1b, TR-2, TR-3, TR-4a, TR-4b.
- **Files:** `packages/tray/`; `.github/workflows/tray.yml`.
- **Merge order:** as listed.
- **Exit check:** `ux:UX-tray-01` to `UX-tray-12` pass, with UX-tray-11 and UX-tray-12 recorded as run by hand; unsigned macOS and Windows builds from CI; signed builds once OD1 and OD2 are decided.

### 2.7 Packaging

- **Items:** PK-1a, PK-1b, PK-2, PK-3, PK-4, PK-5.
- **Files:** `src/front/cli/client/` folders `init`, `login`, `uninstall`; `packages/plexus/package.json` (PK-5); for PK-4, the version-check files in `src/core/server/` and `src/core/doctor/` that its brief names.
- **Merge order:** PK-1a; PK-2; PK-5; PK-1b; PK-3; PK-4.
- **Exit check:** I7 passed.

### 2.8 Project

- **Items:** OS-1 to OS-6; E2-1 to E2-4.
- **Files:** root `LICENSE`, `NOTICE`, `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `GOVERNANCE.md`, `CHANGELOG.md`; `.github/` except `workflows/ci.yml` and `workflows/tray.yml`; `docs/`; `e2e/`.
- **Merge order:** OS-1, OS-4; OS-2, OS-3; OS-5; OS-6; E2-1; E2-3; E2-2; E2-4.
- **Exit check:** I8 passed; the E2-4 release checklist is complete.

### 2.9 Spikes

- **Items:** SP-1 to SP-9. **Files:** `spikes/<id>/`. **Merge order:** any.
- **Exit check:** each `FINDINGS.md` answers its question with command output from the platforms `items.md` names; each finding that changes a spec or the plan is filed as an SCR before the blocked item's brief is written.

## 3. Integration points

A checkpoint runs on `main` once its items have merged. It passes when CI is green on all six platform and Node combinations at that commit and its tests pass. Test names follow plan decision PD3 (`behaviour:JOB-01`, `api:C5`, `kit:P3`, `ux:UX-board-04`), so tests are selected by name:

```
node --test --test-name-pattern="^(behaviour:ZN-|api:R[1-6]$)" packages/plexus/test
```

The integrator runs each checkpoint in a fresh worktree at the commit and writes `integration/I<n>/<date>.md`: the commit, the commands, pass and fail counts per platform with the CI run link, and for each failure the test name and its owning item (the item whose Acceptance names the scenario).

On failure:

1. The coordinator stops merging into the lanes that own the failing tests. Other lanes continue.
2. For each owning item it starts a fix run: the next run number, branch `item/<id>-fix-<n>`, a brief naming the failing tests and the integration report.
3. If `main` is red on a test that passed before a merge, the coordinator reverts that merge the same day unless a fix merges first.
4. The checkpoint re-runs after the fixes merge. After three failures it goes to the person.

| # | Checkpoint | Lanes | Items merged | Tests that must pass |
|---|---|---|---|---|
| I0 | Skeleton | Core spine, Project | SK-1 to SK-4, OS-1 | CI green on six combinations; `check:spec`; `dco` refuses an unsigned commit; the coverage script lists every scenario id |
| I1 | Store with command registry | Core spine | DS-1 to DS-9, RG-1 to RG-4, RG-5a, RG-7 | `api:R1`–`R6`; `api:V1`–`V11` for existing commands; `behaviour:ZN-01`–`07`; the `behaviour:SRV-` cases of DS-7; `behaviour:JOB-01`–`07`, `JOB-17`; one command through CLI, MCP and HTTP gives equal results |
| I2 | Registry with server and credentials | Core spine | I1, SV-1 to SV-6 | `behaviour:SRV-01`–`13`; `behaviour:AUTH-` file, user and pairing cases; `api:C1`–`C4`, `H1`–`H9`, `P1`–`P4`, `E1`–`E4`, `X1`–`X6`, `X9`, `X12`–`X14` |
| I3 | Plugin supervisor with fake host and the session lifecycle | Core spine, Plugins, Layers | I2, PS-1 to PS-6, LY-1, LY-2, RG-6, SE-1 to SE-3 | `kit:` P, H, R and I tests against `host-fake`, `runtime-fake`, `integration-fake`; `kit:S1`–`S8`; `behaviour:PL-01`–`04`; `kit:L-1`–`L-4`; `api:C5`, `C11`–`C17`, `SM1`–`SM8`; `behaviour:RS-` cases of SE-1 and SE-2; `behaviour:MB-01`–`15` |
| I4 | Outbox with integration fixtures | Core spine, Plugins | I3, SE-4, SE-5, OB-1 to OB-4; then IG-1, IG-2 | With `integration-fake`: `behaviour:AC-01`–`28`, `api:O1`–`O14`, `C6`–`C10`, `V8`, `behaviour:NY-01`–`09`, `RL-01`–`09`. Then with `integration-github` fixtures: `kit:I1`–`I11` and one action drafted, approved with the user credential and sent |
| I5 | Dashboard with server | Dashboard, Core spine | I2, DB-0 to DB-5; later DB-6 to DB-10 | Through the DB-0 harness on Linux: `ux:UX-README-01`–`15`, `UX-board-01`–`15`, `UX-inbox-outbox-01`–`15`; later the other `ux:` files |
| I6 | Operations and layers with the server | Operations, Layers, Core spine | I3, SC-1, SC-2, OP-1 to OP-3, LY-3, LY-4, CT-1 | `behaviour:SCH-01`–`11`, `IN-01`–`11`, `ST-01`–`15`, `MG-01`–`08`, `DR-01`–`11`, `CP-01`–`15`; `api:CP1`–`CP11`; `kit:L-5` |
| I7 | Real plugins and install | Plugins, Packaging | RC-1, RC-2, HC-1, HO-1, IG-3, IJ-1, IS-1, PK-1 to PK-5 | Contract kit on every first-party plugin on three platforms; `api:X15`, `X16`; the packed tarball runs `init --yes` and `doctor` on three platforms; HC-2 and HO-2 output recorded by a person |
| I8 | End to end and release | All | E2-1 to E2-4, TR-1 to TR-4 | `e2e/` on three platforms; `e2e/security/`; `e2e/ui/` on Linux; the PD3 coverage script reports no missing id and fails CI on one; the tray exit check |

### 3.1 Build order, sprints 1 to 3

A wave starts when the items it needs have merged. Items in a wave run in parallel within the limit of 5.7.

| Sprint | Wave | Items | Then |
|---|---|---|---|
| 1 | 1 | SK-1; SP-1 to SP-9 (branches from the first commit); OS-4 | — |
| 1 | 2 | SK-2, SK-4, OS-1, OS-2, OS-3 | — |
| 1 | 3 | SK-3, DS-1, DS-2, PS-1 | I0 |
| 1 | 4 | DS-3a, DS-4 (after SP-1), DS-9, PS-2 | — |
| 1 | 5 | DS-3b; then DS-5a, LY-1; then DS-5b | Sprint 1 exit (plan README 5) |
| 2 | 1 | DS-6, DS-8, PS-3a, LY-2, DB-0, SV-3 (after SP-4) | — |
| 2 | 2 | DS-7, PS-3b | — |
| 2 | 3 | RG-1a, PS-4 | — |
| 2 | 4 | RG-1b, PS-5a | — |
| 2 | 5 | RG-2, RG-3 (after SP-8), RG-4, RG-5a, RG-7, PS-5b | I1 |
| 2 | 6 | RG-5b, SV-2, SV-1, PS-6 | — |
| 2 | 7 | RG-6 | Sprint 2 exit |
| 3 | 1 | SV-4 (after SP-7), SV-5, RC-1 and HC-1a (after SP-3) | — |
| 3 | 2 | SV-6, SE-1a, DB-1a, HC-1b | I2 |
| 3 | 3 | SE-1b, OB-1, DB-1b | — |
| 3 | 4 | SE-2, SE-3a, OB-2a, DB-2a | — |
| 3 | 5 | SE-3b, OB-2b, DB-2b | I3 |
| 3 | 6 | SE-4, SE-5, OB-3, DB-3 | I4 with `integration-fake` |

## 4. Merge and branch protocol

### 4.1 Branches

- Each item part has one branch `item/<id>-<slug>` from current `main`, for example `item/DS-3a-document-grammar`; the slug is two to four lowercase words joined by hyphens.
- A fix run uses `item/<id>-fix-<n>`. Spec changes use `spec/SCR-<nnn>-<slug>`; plan changes use `plan/<slug>`; both need a person's approval.
- No one commits directly to `main`. A coordinator revert (section 3, step 3) is a pull request that merges on green CI without review.

### 4.2 Commits

- The first commit holds only tests and fixtures: `<id> Add tests for <title>`. Later subjects are `<id> <imperative summary>`.
- Every commit carries `Signed-off-by:` (`git commit -s`). Workers commit under the git identity of the person who operates the build; that person's sign-off certifies the Developer Certificate of Origin for agent-written code. Each commit also carries `Assisted-by: <model id>` (question Q2).
- A worker never rewrites a commit the reviewer has seen.

### 4.3 Pull requests and CI gates

After a report is verified, the coordinator pushes the branch and opens the pull request: title `<id> <title>`, body the report's proposed text plus the review verdict. No approving review is required to merge: the pull request is a record, and the coordinator merges it when the required checks pass. Branch protection on `main` requires only the checks below, with no required reviews:

| Check | Fails when |
|---|---|
| `lint`, `typecheck`, `unit` | Any job fails on any of the six combinations |
| `check:spec` | Any spec check fails, or the registry copy differs (PD2) |
| `contract-kit` | Any plugin fails the kit |
| `e2e` (from E2-1) | Any end-to-end test fails |
| `dco` | A commit lacks `Signed-off-by` |
| `spec-frozen` | An `item/` branch changes a file under `spec/` |
| `tests-frozen` | A test file from the branch's first commit is deleted, a test name in it is removed, or a `skip`, `todo` or `only` option is added outside `test/helpers/platform.js`. The label `test-change-approved`, set by the coordinator after the reviewer accepts the reason, overrides it |
| Up to date | The branch is behind `main` |
| Review | No `approve` verdict for the head commit |

SK-3 adds `spec-frozen` and `tests-frozen` as scripts in `scripts/ci/`.

The coordinator **squash-merges**. The message is the pull request title, a blank line, the report's Result line, and the branch commits' `Signed-off-by` and `Assisted-by` trailers.

### 4.4 Rebasing

- Before review, the worker rebases on `origin/main`, reruns `npm test`, and reports the base commit.
- After review, if `main` moved, the coordinator rebases. A clean rebase with green CI keeps the review; a rebase with conflicts sends the conflicted files back to the reviewer.
- Only the coordinator force-pushes, only to `item/` branches, only with `--force-with-lease`.

### 4.5 Conflicts

- In the item's own Outputs: the item's worker resolves it in a fresh run.
- In `handlers.js` or `package.json` scripts: keep both sides; the coordinator may do this itself.
- In any other file: two items wrote one file. The later item rebases after the earlier merges, and the coordinator writes the cause on both lanes' boards.

### 4.6 Spec defects

`spec/` is read-only to every agent (PD1). A worker that finds a spec wrong, incomplete or self-contradictory stops work on the affected part and asks. The coordinator writes `requests/SCR-<nnn>.md`:

```markdown
# SCR-007: <one-line problem>
- Found by: build:DS-3a#1
- File and section: spec/data/documents.md 1.3, rule 8
- Problem: <what is wrong, quoted>
- Proposed text: <exact replacement>
- Items blocked: <ids>
- Class: A | B
- Decision: pending | accepted | rejected, by <coordinator | person>, <date>
```

| Class | Meaning | Decided by | Effect on blocked items |
|---|---|---|---|
| A | The spec contradicts itself and the name-owner table in `spec/README.md` says which file wins; or a typo, broken link or wrong id range | Coordinator | Continue with the owner's text, citing the SCR in the report |
| B | A new name, changed behaviour, a security rule, or anything else | Person | Parked until the spec pull request merges |

Each SCR becomes a pull request on `spec/SCR-<nnn>-<slug>`, opened by the coordinator and approved by a person. After merge, `npm run check:spec` must pass.

### 4.7 Missing names and shared needs

- A name the code needs and the spec lacks (command, argument, error code, event type, config key, path, enum value) is a class B SCR. The worker does not invent it, even as a constant crossing a module boundary. Names private to one module are the worker's choice.
- A need for a change in another lane's file goes under Open questions in the report. The coordinator adds it to that lane's next brief or, if it blocks, writes a one-file brief for the owning lane and makes the blocked item wait. The constraint is written on both boards.

## 5. Cheaper-model policy

Most items are built at tiers `cheap` and `default`. Such models follow explicit instructions, lose track in long contexts, and report failure as confidently as success. These rules keep tasks small, give the worker mechanical self-checks, and make every claim checkable by a stronger model.

### 5.1 Briefs and read lists

- An item fits its tier when it meets the size-by-tier rule at the top of `items.md` (`cheap`: S; `default`: S or M; `deep`: up to L). `plan/tools/check-plan.mjs` enforces it.
- A brief is at most 1,200 words, excluding the report template.
- The read list names at most 8 files or sections, with section numbers, most needed first. For `cheap` and `default` items it totals at most about 20,000 words, counted by the brief writer with `wc -w` over the sections.
- The brief lists every scenario id in full, never a range or "subset". For a "subset" in `items.md`, the brief writer chooses the ids and the reviewer checks the choice.
- The brief names each function the item calls from earlier items, with file and signature copied from merged code.

### 5.2 Tests first and small diffs

- Tests are committed before any code (PD4) and fail at that commit; the report gives its SHA.
- The code diff excluding tests and fixtures is at most 800 changed lines (`git diff --shortstat <tests-commit>..HEAD -- . ":!**/test/**" ":!**/fixtures/**"`). Over 1,200 lines, the item is sent back for splitting unless the reviewer accepts the reason.

### 5.3 Self-check

The worker answers each line `yes` or `no`, with evidence, in its report:

1. The branch is `item/<id>-<slug>`, rebased on `origin/main`.
2. The first commit holds tests only; every scenario id in the brief has one `node:test` case named `<source>:<id>`.
3. `git diff --name-only origin/main...HEAD -- spec/` prints nothing.
4. No test from the first commit was removed or weakened; each change is listed with its reason.
5. No name outside the spec was added (commands, errors, events, config keys, paths).
6. No new runtime dependency; `package-lock.json` unchanged unless the brief allows it.
7. Every written file is under the brief's Outputs.
8. `npm run lint`, `npm run typecheck`, `npm test`, `npm run check:spec` pass; summaries pasted.
9. Tests use no real clock, randomness, network or home folder.
10. Paths use `node:path`; no shell strings; no platform-only commands (7.2, 7.3).

### 5.4 Retry and escalation

| Outcome | Failed attempt? | Next |
|---|---|---|
| Report `done`, review `approve` | No | Merge |
| Report `partial`, new scenarios passing and committed | No | Next run, same tier, from the branch; at most 3 runs per part at one tier |
| Report `partial` with no new passing scenario, `failed`, or no report | Yes | Next run, same tier, or escalate on the second failure |
| Review `changes` | The second one is | One fix run at the same tier, then escalate |
| Stopped as stuck (5.9) | Yes | As above |

**Escalation rule: N = 2.** After two failed attempts at one tier, the next run uses the next tier (`cheap` to `default`, `default` to `deep`). After two at `deep`, the coordinator splits the item or sends it to the person. One failure is often a bad session that a fresh one fixes; a second on the same brief points at the model or the brief, and a third try at the same tier costs more than one stronger run. The escalated run's read list includes the earlier reports and review findings. Each escalation is written on the board with its reason.

### 5.5 Reviewer pass

Every item pull request gets a `deep` reviewer before merge; there is no sampling. PD5 already requires one review per item. Lower-tier workers report wrong results confidently, and a defect missed at review is found at a checkpoint, where it costs a fix run in every lane built on it. A review reads a diff of at most about 1,000 lines, a fraction of a build session's cost. Exceptions: the coordinator reviews spike findings; documentation items (OS-2, OS-3, OS-6) are reviewed at `default`.

The reviewer's brief holds the item brief, the report, the diff command and this checklist. `review.md` starts with `Verdict: approve` or `Verdict: changes`, then numbered findings with file, line, the spec text broken, and the fix.

1. Each scenario in the brief has a test that checks the scenario's "then" clause in full.
2. Tests from the first commit are unchanged, or each change is justified.
3. Behaviour, error codes and names follow the spec text for each scenario.
4. Nothing is written outside Outputs; no spec change; no new dependency.
5. For `deep` items: credentials, approval, hashes and permission rules follow `api/README.md` section 2 and the design's security tests.
6. Path handling, file locking, line endings and spawning follow section 7.
7. The report's claims match the branch: commits, files, test counts.

### 5.6 Budgets

| Unit | Budget | When exceeded |
|---|---|---|
| Item part, S | 1 build session + 1 fix session | Escalate (5.4) |
| Item part, M or L | 2 build sessions + 1 fix session | Escalate (5.4) |
| Any item part, all tiers | 5 sessions | Stopped and sent to the person |
| Lane, per sprint | Sum of its planned items' budgets | Written on the board and in the daily log; the person is told that day |
| Cost | Per-session estimates per tier in `AGENTS.md` "Models" | Estimated cost per lane reported at each sprint exit |

Reviewer and integrator sessions are not counted against items.

### 5.7 Parallelism

- At most 4 build workers at once in total, plus 1 reviewer and 1 integrator; at most 3 build workers on a single Windows machine (disk and antivirus contention, section 7).
- At most 1 build worker per module folder named in Outputs.
- At most 2 build workers per lane, unless their Outputs are disjoint and the coordinator writes the exception on the board. A lane orchestrator stays within the slot count on its board.

### 5.8 Fresh sessions and context hygiene

- One session builds one item part, then ends.
- At about 60 percent context, or when the harness compacts the conversation, the worker commits what passes, writes a `partial` report, and signals done.
- The coordinator starts a fresh session of itself each day and whenever its context passes about 70 percent; it reads the boards instead of remembering.
- Workers run single tests by name (`node --test --test-name-pattern="behaviour:JOB-04"`) and full runs with `--test-reporter=dot`; they read only the first failure of a failing run.
- Workers read only the sections in the read list, and never `api/commands/*.md` when the brief gives the registry slice.

### 5.9 Detecting a stuck or looping worker

Each loop, the coordinator or lane orchestrator checks every running worker with `orca orchestration worker-read` and `git -C <worktree> log --oneline`. A worker is stuck when:

| Signal | Threshold |
|---|---|
| No commit | 60 minutes after start without the tests-first commit, or 90 minutes after the last commit |
| Same failure | One test fails in 4 consecutive runs with no code change between them |
| Repetition | The same command or edit 3 times in the last 20 tool calls |
| Test edits | A file from the tests-first commit is edited before the code passes it |
| Context | Over 80 percent with no report |

The coordinator sends: "Stop. Commit what passes, write report.md with Result partial, and send worker_done." If no `worker_done` arrives within 15 minutes, it runs `orca orchestration worker-stop`, records a failed attempt, and inspects the branch before the next run.

### 5.10 Preventing test-weakening and spec drift

- `tests-frozen` (4.3) refuses deleted or skipped tests. The reviewer accepts a test change only when the test contradicts the spec, and then an SCR or plan correction is filed.
- The PD3 coverage script lists every scenario id without a test, so a dropped scenario shows.
- `spec-frozen` refuses spec changes on `item/` branches; `check:spec` and the registry copy check (PD2) catch code and registry divergence.
- The reviewer checks each new string naming a command, error code, event, config key or path against the spec's name owners. An invented name gets `changes`.

## 6. Run management

### 6.1 Build folder

```
plexus-build/
├── README.md                       how to start the coordinator; machine pre-flight results (7.4)
├── board/<lane>.md                 one status board per lane
├── runs/<item-id>/<n>/
│   ├── brief.md                    from plan/build-brief.md
│   ├── dispatch.json               Orca start receipt
│   ├── report.md                   worker report (6.2)
│   └── review.md                   reviewer verdict and findings
├── integration/I<n>/<date>.md      checkpoint reports
├── requests/SCR-<nnn>.md           spec change requests
└── log/<yyyy-mm-dd>.md             coordinator's daily log
```

The worker writes only `report.md` in the build folder, at the path the brief gives.

### 6.2 Report format

The report extends the `build-brief.md` template. Sections, in order:

- **Result:** `done`, `partial` or `failed`, in one line.
- **What was done:** files and modules; commits (short SHA and subject); the tests-first commit SHA.
- **Evidence:** `npm test` summary (tests, passed, failed, skipped) and the exit status of `lint`, `typecheck`, `check:spec`; scenario ids covered; platform and Node version.
- **Self-check:** the ten lines of 5.3.
- **Diff size:** `git diff --shortstat` for code and for tests.
- **Test changes after the tests-first commit:** each with its reason, or `none`.
- **Open questions:** spec defects (file, section, problem, suggested fix); needs in other lanes' files; assumptions.
- **Proposed outward actions:** pull request title and body.
- **Context:** how full; sessions used on this item; `fresh session recommended: yes | no`.

### 6.3 Status board

The coordinator keeps one file per lane; a lane orchestrator may edit its own. A row changes when the item's state changes.

```markdown
# Lane: core spine
Orchestrator: lane:core (slots 2) | Budget sprint 2: 18 sessions, used 11 | Next checkpoint: I1 after RG-5a

| Item | State | Run | Tier | Session | Branch / PR | Notes |
|---|---|---|---|---|---|---|
| DS-7 | merged | 1 | deep | — | #41 | |
| RG-1a | review | 2 | deep | review:RG-1a#2 | item/RG-1a-invoke-pipeline, #44 | run 1 partial |
| RG-1b | blocked | — | deep | — | — | needs RG-1a |

## Ordering constraints added
- RG-7 after RG-5a: both change `src/core/registry/handlers.js` beyond appending (2027-04-08)

## Open SCRs
- SCR-007 (A, accepted)
```

States: `blocked` (a dependency not merged), `ready`, `running`, `report` (being verified), `review`, `changes`, `approved` (waiting for CI or rebase), `merged`, `parked` (waiting on a person or a class B SCR).

### 6.4 The coordinator's daily loop

Start of day, in a fresh session:

1. Read `AGENTS.md`, sections 1, 4, 5 and 6 of this guide, every board, the last two daily logs and open SCRs.
2. Run `orca orchestration check` and `orca orchestration worker-list --json`. Every `running` row must have a live worker and every live worker a row; mismatches are handled as crashes (6.5).
3. Merge the board's `approved` items whose checks are green.
4. Start any checkpoint whose items have all merged.
5. Choose ready items within 5.7, preferring the longest remaining chain (`node plan/tools/check-plan.mjs` prints it). Write briefs; start workers.

Every 30 to 60 minutes:

6. `orca orchestration check`; answer or forward questions (1.2).
7. Stuck detection (5.9).
8. For each `worker_done`: verify the report against the branch (commits exist, the first touches only tests, `npm test` passes at the head), then start the reviewer or the next run (5.4).
9. For each `review.md`: on `approve`, push and open or update the pull request; on `changes`, start a fix run.

End of day:

10. Update every board. Write `log/<date>.md`: merges, checkpoint results, escalations, SCRs, budget used per lane, decisions needed from the person.
11. Release settled workers; remove worktrees of merged branches.

### 6.5 Recovery after a crashed session

| Crashed | Recovery |
|---|---|
| Coordinator | The person starts a new coordinator in the build folder. It runs `orca orchestration run-list` and `run-use` to rebind the build run, then follows 6.4 from step 1. All state is in the build folder. |
| Lane orchestrator | The coordinator starts a new one, which reads its board and the run folders of its `running` and `report` items. |
| Build worker | The worktree and commits remain. The coordinator reads `git -C <worktree> status` and `log`, commits nothing for the worker, and starts the next run with the branch and the last report (or "no report") in the brief. It counts as a failed attempt only if no new scenario passes. |
| Reviewer | A new reviewer for the same head commit. |
| Integrator | Re-run the checkpoint at the same commit. |
| Orca | After restart, `orca orchestration worker-list --json` shows survivors; `running` rows without a live worker are crashed workers. |

When an Orca command's result is unknown (a start or send that may not have happened), check it with `orca orchestration request-show` or repeat it with `--retry-request <id>`, never by issuing it again.

## 7. Windows and macOS development

CI runs macOS, Windows and Linux, each with Node 22.13 and the latest 22.x: plan README section 2 (Tooling, CI row), implemented by SK-3 in `.github/workflows/ci.yml`.

### 7.1 Repository settings

- `.gitattributes` (SK-1) sets `* text=auto eol=lf`, so text files are LF in every checkout whatever `core.autocrlf` is. Fixture folders tested byte for byte (`spec/data/examples/**`, `**/test/fixtures/**`) are `-text`. `*.png`, `*.ico`, `*.icns`, `*.db` are `binary`.
- Code writes LF and reads CRLF and CR as LF (`data/documents.md` 1.1). Tests compare exact bytes.
- No symbolic links: `git ls-files -s` shows no mode `120000`.
- No two paths differ only in case. No path contains `:`, `*`, `?`, `"`, `<`, `>`, `|`, a trailing dot or space, or a reserved name (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`). File names hold ids and `YYYY-MM-DD` dates, never times.
- Repository paths are under 160 characters from the root, so a checkout under a short root stays within the Windows 260-character limit.

### 7.2 Code

- Build paths with `node:path`. Paths in documents, git arguments and URLs use `/`; convert at the boundary.
- Spawn with `execFile` or `spawn` and an argument array, never a shell string. Run Node scripts by spawning `process.execPath`, not `npx` or `npm`. A `.cmd` file runs through `cmd.exe /d /s /c` (`plugin/README.md` section 3); Node refuses to spawn `.cmd` or `.bat` directly.
- Stop children through their protocol (`shutdown`, HTTP stop), then `kill()`. Windows has no catchable `SIGTERM`.
- Bind to `127.0.0.1`, never `localhost` or `0.0.0.0`; this also avoids the Windows firewall prompt.
- Modes `0600` and `0700` apply on POSIX. On Windows use the owner-only ACL method SP-4 records, tested on the Windows runner.
- Windows refuses to rename over or delete a file another process holds open, and antivirus scanners open new files briefly. Close handles before rename or delete. Retry `EPERM`, `EBUSY` and `EACCES` on rename and delete with the backoff SP-1 measures (until then: 5 tries, 50 ms doubling). Close SQLite databases, and so their `-wal` and `-shm` files, before removing a test folder. Remove test folders with `fs.rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })`.
- Temporary folders: `fs.mkdtemp(join(os.tmpdir(), 'px-'))`.
- Platform-only tests use `onlyOn` and `skipOn` from `test/helpers/platform.js` (SK-4), so `tests-frozen` can tell a platform skip from a weakened test.

### 7.3 Commands in briefs, acceptance and CI

- Every command is an `npm run <script>`, `npx <package bin>`, `node <file>` or `git` command that runs unchanged in PowerShell, `cmd.exe`, bash and zsh.
- No `&&` or `||` (Windows PowerShell 5.1 lacks them), no `VAR=value cmd`, no `rm`, `cp`, `mv`, `sed`, `grep`, `cat`, no `$(...)`, no shell globs. A multi-step check is a Node script run with `node`.
- npm runs scripts under `cmd.exe` on Windows. Quote with double quotes and let Node expand globs: `"test": "node --test \"packages/*/test/**/*.test.js\""`.
- Tests set their own environment variables, or a Node launcher script does; never the npm script line.

### 7.4 Pre-flight checklist

Each machine passes its list before it runs a build worker. The coordinator records the result per machine in the build folder's `README.md`.

| Check | macOS | Windows |
|---|---|---|
| Node 22.13+, npm 10+, git 2.40+ | `node --version`, `npm --version`, `git --version` | Same; if PowerShell blocks `npm.ps1`, use `npm.cmd` or set the execution policy `RemoteSigned` for the current user |
| Line endings | `git config --global core.autocrlf` prints `input` or nothing | prints `false` or `input` |
| Long paths | — | `git config --global core.longpaths` prints `true`; registry value `LongPathsEnabled` is 1 |
| Worktree root | Orca workspaces folder path under 60 characters | Under 30 characters (for example `D:\ow\`), on a Dev Drive where available |
| Antivirus | — | Repository, Orca workspaces folder, npm cache and `%TEMP%` excluded from Microsoft Defender real-time scanning, or on a Dev Drive in performance mode (needs an administrator) |
| Fresh clone | `npm ci` then `npm test` passes on `main` | Same, timed; over twice the macOS time points to scanning or path problems |
| Secret store tools | `security` on `PATH` | `powershell -NoProfile -Command $PSVersionTable.PSVersion` runs |
| Orca and agent | `orca orchestration --help` and the agent CLI run | Same |
| Git identity | `git config user.name` and `user.email` are the build operator's (4.2) | Same |

### 7.5 Platform allocation

Items whose acceptance names Windows behaviour (SP-1, SP-4, SP-5, SP-6, SV-3, PK-2, TR-1a to TR-4b) run on a Windows machine, or on macOS with the Windows CI job as the acceptance run; the report says which. Other items run on either platform.

## 8. Worked example: DS-3a

DS-3a parses and renders front matter and sections, normalises line endings, and enforces size limits. Tier `default`, size M, core spine lane, depends on DS-2.

### 8.1 Brief

After DS-2 merges, the lane orchestrator writes `plexus-build/runs/DS-3a/1/brief.md` from the template:

```markdown
# Build DS-3a: Document grammar

## Task
Build DS-3a of the Plexus v1 build plan: front matter and section grammar parse and
render, CRLF and CR read as LF, size limits. Rename your branch to
`item/DS-3a-document-grammar`. Base: `main` with DS-2 merged.

## Read first, in this order
1. `AGENTS.md`.
2. `spec/data/documents.md` 1.1 to 1.5 (encoding, front matter, grammar, entries, limits).
3. `spec/data/documents.md` 2, 3 and 6 (kinds, job card, brief and report).
4. `packages/plexus/src/core/schemas/index.js`: `validate(kind, value)` only.
5. `packages/plexus/test/helpers/README.md`: temporary folders.

Use only names the specifications define. When a name is missing or two
specifications disagree, stop and ask; do not invent a name.

## Rules
- Write only under `packages/plexus/src/core/store/documents/` and
  `packages/plexus/test/core/store/documents/`. Do not change `spec/`.
- Tests first, committed before code. Name each test `data:<case>`.
- No new runtime dependency; parse YAML with `yaml` as 1.2 says.
- `git commit -s`; subjects start with `DS-3a`. Do not push.

## Acceptance
- `npm run lint`, `npm run typecheck`, `npm test`, `npm run check:spec` pass.
- Each document example under `spec/data/examples/` of a kind in section 2 parses
  and renders back byte for byte.
- CRLF and CR copies of `examples/jobs/node22/job.md` parse equal to the LF file.
- Each limit in 1.5 whose excess is `invalid` is accepted at its bound and refused
  one past it, and the refused write changes nothing.
- Duplicate section names are invalid; a heading inside a fence is not a section.

## Report
Write `plexus-build/runs/DS-3a/1/report.md` in the format of execution.md 6.2,
then send worker_done with the report path.
```

`data/documents.md` has no numbered scenarios, so the brief names tests `data:<case>`; the reviewer checks that each acceptance line has a test.

### 8.2 Worker steps

1. `git branch -m item/DS-3a-document-grammar`; `npm ci`.
2. Read the five read-list entries.
3. Write the tests: round-trip over the examples, CRLF and CR, one per limit row, duplicate sections, fenced headings. `npm test` shows them failing. Commit `DS-3a Add tests for document grammar`.
4. Write `parse.js`, `render.js` (rule 7 output, rule 8 single-section rewrite) and `limits.js`, running single tests by name until each passes.
5. Run lint, typecheck, `npm test`, `check:spec`. Commit `DS-3a Parse and render documents`.
6. `git fetch origin`; `git rebase origin/main`; `npm test`.
7. Write the report; send `worker_done`.

### 8.3 Report (extract)

```markdown
- **Result:** done.
- **What was done:** src/core/store/documents/{parse,render,limits,index}.js and tests.
  Commits: a1b2c3d DS-3a Add tests for document grammar (tests first);
  d4e5f6a DS-3a Parse and render documents.
- **Evidence:** npm test: 214 tests, 214 passed, 0 failed, 0 skipped (macOS, Node 22.13);
  lint, typecheck, check:spec exit 0. Cases: 12 example round-trips, CRLF, CR,
  17 limit rows, duplicate sections, fenced heading.
- **Self-check:** 1 yes (rebased on 9f8e7d6) … 10 yes.
- **Diff size:** code 412 insertions; tests 386 insertions.
- **Test changes after the tests-first commit:** none.
- **Open questions:** documents.md 1.3 rule 8 inserts a missing known section at its
  canonical position, but 3.2 gives no position for job type sections. Suggest 3.2
  states it.
- **Context:** about 45 percent; 1 session; fresh session recommended: no.
```

### 8.4 Verification, review and merge

1. The lane orchestrator verifies the report against the worktree: both commits exist, the first touches only tests, `npm test` passes at the head. It sets the row to `report` and forwards the open question.
2. The coordinator files SCR-003, class B, since the answer adds behaviour. No DS-3a test depends on it, so DS-3a continues; the SCR lists RG-5b, which writes job type sections, as blocked.
3. The reviewer, at `deep` in the item worktree, writes `Verdict: changes` with one finding: the limit tests check the error code but not that the refused write changed nothing, which `documents.md` 1.5 requires. Run 2, at the same tier, adds the assertion; the reviewer writes `Verdict: approve`.
4. The coordinator pushes the branch, opens "DS-3a Document grammar", waits for the required checks, and squash-merges.
5. The row becomes `merged`. DS-3b becomes `ready` once SP-1 has merged. The terminal is released and the worktree removed.

## 9. Risks and open questions

### 9.1 Risks

| Risk | Mitigation |
|---|---|
| Spike findings (SP-2, SP-3, SP-4) change host, runtime or credential items | Spikes run first; a finding that changes a spec is an SCR before the blocked brief is written |
| Orca's nesting cap stops lane orchestrators from starting workers | The coordinator starts workers from the lane's briefs (1.3) |
| Antivirus and file locking make Windows CI flaky | Retry rules (7.2); SP-1 measures the rate; a test failing only on Windows twice in a week gets a fix run on its owning item |
| Conflicts in shared files | Append-only rule (section 2); ordering constraints on boards |
| Lower-tier models weaken tests or invent names | Tests first, `tests-frozen`, `spec-frozen`, a `deep` review of every merge |
| Class B SCRs pile up | The daily log lists pending class B SCRs for the person |
| Escalations exceed the budget | Budgets (5.6); cost per lane at each sprint exit |

### 9.2 Open questions for Stuart

Each has a recommended answer; "yes" takes it.

**Q1. Reviewer coverage.**
- (a) A `deep` reviewer on every merge, docs at `default` (recommended, 5.5).
- (b) `deep` items always; one in three of the others.
- (c) A person reviews every pull request.

**Q2. Agent attribution.** The DCO sign-off must name a person.
- (a) The build operator's identity and sign-off, plus `Assisted-by: <model id>` (recommended).
- (b) As (a) without the trailer.
- (c) A bot identity as author, with the operator's `Signed-off-by`.

**Q3. Lane orchestrators.**
- (a) Only for core spine, plugins and dashboard, while the lane has three or more ready or running items (recommended).
- (b) One for every lane with work.
- (c) None; the coordinator writes every brief.

**Q4. Escalation threshold.**
- (a) N = 2 (recommended, 5.4).
- (b) N = 1.
- (c) N = 3.

**Q5. Windows machines.**
- (a) One Windows machine for the Windows items of 7.5 and spot checks; Windows CI for the rest (recommended).
- (b) Workers spread across Windows and macOS for all items.
- (c) Windows CI only.

**Q6. Sprint capacity.** Plan README section 5 says "three to five agent sessions a day", and sprint 1 holds 27 item parts.
- (a) The figure is per parallel slot: four slots give 12 to 20 sessions a day, and the sprints stand; correct the wording in plan README section 5 (recommended).
- (b) The figure is the total; move LY-1, DS-5b, OS-2 and OS-3 to sprint 2.

**Q7. Spec pull requests.**
- (a) A person approves every SCR pull request, class A included; class A items continue meanwhile (recommended, PD1).
- (b) The coordinator merges class A SCR pull requests after a reviewer agent approves.

**Q8. Model table.** No build worker starts until `AGENTS.md` "Models" is filled; spikes and SK items wait for it. Fill it before sprint 1.

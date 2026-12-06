<!--
Everyday changes (iter/* or fix/* branches): replace the sections below with
"What and why", "Spec, docs and tests changed" (list each test change and why)
and "Checks run" (exact commands and results). One concern per pull request;
every commit signed off (git commit -s), with Assisted-by: <model id> for AI
help. The sections below are for planned item/* branches only.

Title: <id> <title>, for example "DS-3a Document grammar".
Branch: item/<id>-<slug>. Every commit is signed off (git commit -s).
-->

## Item

- **Item id:** <!-- e.g. DS-3a, from spec/plan/items.md -->
- **Branch:** `item/<id>-<slug>`

## Result

<!-- The report's Result line: done, partial or failed. -->

## Reviewer verdict

<!-- Verdict: approve | changes, with the reviewer and the head commit reviewed. -->

## Self-check

<!-- spec/plan/execution.md section 5.3. Answer each line yes or no, with evidence. -->

1. The branch is `item/<id>-<slug>`, rebased on `origin/main`:
2. The first commit holds tests only; every scenario id in the brief has one `node:test` case named `<source>:<id>`:
3. `git diff --name-only origin/main...HEAD -- spec/` prints nothing:
4. No test from the first commit was removed or weakened; each change is listed with its reason:
5. No name outside the spec was added (commands, errors, events, config keys, paths):
6. No new runtime dependency; `package-lock.json` unchanged unless the brief allows it:
7. Every written file is under the brief's Outputs:
8. `npm run lint`, `npm run typecheck`, `npm test`, `npm run check:spec` pass; summaries pasted:
9. Tests use no real clock, randomness, network or home folder:
10. Paths use `node:path`; no shell strings; no platform-only commands:

## Notes

<!-- Test changes after the tests-first commit, open questions, anything the reviewer should know. -->

---
type: task
status: waiting
title: Upgrade the build to Node 22
refs:
  - {system: github, kind: pr, id: example-org/app#412, role: primary}
  - {system: github, kind: issue, id: example-org/app#398, role: related}
labels: [project:build]
waiting_on: CI runner image from example-team
rank: a0V
created: 2027-03-02T09:14:00+00:00
ext: {}
---
## Card

PR #412 open; waiting for the CI runner image.

## Summary

Move the app's build, tests and CI images from Node 20 to Node 22. Scope is the
build tooling and CI configuration only; application code changes are tracked
separately.

## Where I am

PR #412 updates the engines field, the lockfile and the CI matrix. Unit tests
pass locally on Node 22. CI fails because the shared runner image still ships
Node 20.

## Next steps

- When the new runner image is published, re-run CI on PR #412.
- Ask for review once CI is green.

## Decisions

- 2027-03-02 Keep Node 20 in the CI matrix until the release after next, so older deployments stay tested.
- 2027-03-03 Pin the lockfile format to version 3.

## Sessions

- job_orchestrator 3QZ1A9GF live, orca "node22", since 2027-03-02 09:20
- worker 2N4H6CDE ended run 3, orca "node22 run 3", 2027-03-03 10:02–10:41

## Log

- 2027-03-02 09:14 created: Upgrade the build to Node 22
- 2027-03-02 09:20 session 3QZ1A9GF started (job_orchestrator)
- 2027-03-03 10:02 run 3 created
- 2027-03-03 10:40 proposal ci-triage proposed: Add a fragment for CI log triage
- 2027-03-03 10:41 run 3 done
- 2027-03-03 10:45 action 0B3D6F9H pr.create sent: https://github.com/example-org/app/pull/413
- 2027-03-03 11:02 status active → waiting: CI runner image from example-team
- 2027-03-03 11:15 proposal ci-triage applied: Add a fragment for CI log triage

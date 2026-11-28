---
title: Update CI images and lockfile for Node 22
---
# Brief: node22 run 3

## Goal

Update the engines field, the lockfile and the CI matrix of example-org/app to
Node 22, on branch feature/node22 in the worktree /home/dev/src/app-node22.

## Context

The application already runs on Node 22 locally. CI uses the shared runner image.

## Constraints

- Draft the PR as an outward action; do not push.

## Output

The report at runs/3/report.md, with test output under Evidence.

## Definition of done

Unit tests pass on Node 22; the PR draft is submitted.

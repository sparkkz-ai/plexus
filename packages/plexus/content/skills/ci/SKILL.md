---
name: ci
description: Carry a code change from commit through push and pull request to green checks and a mergeable state, yourself with git and gh or as Plexus outbox actions (push, pr.create, ci.rerun, pr.merge). Use when a run's brief ends in a pull request, when a check fails or a branch falls behind, or when a flaky job needs a rerun.
---
Carry a code change through to a pull request that is green and mergeable. The Direct work section of your instructions says which steps you do yourself. A step it does not list is an outbox action (`send` skill): submit it and wait for its `sent` notice before the next step.

1. Branch from `origin/main`, not the local `main`. Merge `origin/main` into the branch before the first push if it is behind.
2. Commit, then push.
   - Direct: `git push -u origin HEAD`, from your own branch. Never the default branch, never forced.
   - Outbox: `github push` with target `{repo, branch, worktree, head}`, `head` being the full sha of the commit.
3. Open the pull request. A worker opens the one its brief asks for; it does not leave it for its coordinator.
   - Direct: `gh pr create --base <base> --title "<title>" --body-file <file>`. Then put it on the card: `job.setFields <job> --add-refs '[{"system":"github","kind":"pr","id":"<owner>/<repo>#<n>","role":"related"}]'`.
   - Outbox: `github pr.create` with target `{repo, head, base}` and content `# <title>` then the body. The server adds it to the card.
4. Read the pull request: `ref.get` on its ref returns `detail: {branch, checks, head_sha, mergeable}`, where `checks` is `passing`, `failing`, `running` or `none`, and `mergeable` is `clean`, `conflicting`, `behind`, `blocked` or `unknown`. `gh pr checks <n>` and `gh pr view <n> --json mergeable,mergeStateStatus` are reads and are allowed. CI takes minutes: wait with an until-loop, not repeated short sleeps.
5. If a check fails, read its log, fix the cause, commit and push again. If `mergeable` is `behind` or `conflicting`, merge `origin/main` into the branch, resolve conflicts, run the tests, commit and push again. Never rebase, never `git reset --hard`, never bare `git stash`: a push is never forced.
6. `checks: running` or `mergeable: unknown` is not a result. Read again later.
7. Rerun a job only when its log shows a known flaky failure (a hang to a time limit, a runner failure) and not a defect in your change. `run_id` is the number in the run's URL (`gh run list --branch <branch>`). Do not push an empty commit to force a rerun.
   - Direct: `gh run rerun <run_id> --failed`, for a run on your branch.
   - Outbox: `github ci.rerun` with target `{repo, run_id, branch}` and a one-line reason as the content. The integration refuses it unless the run is finished, did not succeed and is on `branch`.
8. Repeat until `checks` is `passing` and `mergeable` is `clean`, or until you meet a failure you cannot fix. Then report.
9. Merging is the user's, unless Direct work or an `auto_when` rule for `github pr.merge` allows it. Where a rule applies, draft `github pr.merge` with target `{repo, number, base, head_sha, method, delete_branch}` and submit it. The integration refuses the merge unless the pull request is open, not a draft, its head is unchanged, `mergeable` is `clean` and all checks passed. "Unavailable, try again" means GitHub is still computing mergeability: retry later. Otherwise name the merge under Proposed outward actions.

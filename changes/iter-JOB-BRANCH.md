---
section: fixed
---

Plexus now recognises when a pull request on a job's card has been merged, so it cleans up the finished worktree. A merged pull request for another branch of the same job no longer counts. The `pushed_by_job` condition also holds for the branch of a worktree Plexus made for the job.

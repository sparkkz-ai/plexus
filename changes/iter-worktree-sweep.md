---
section: fixed
---

Worktrees of finished workers are removed after their pull request merges. Check W4 now also passes when the newest sent `pr.create` action for the worktree's branch names a pull request that GitHub reports as merged, which covers squash merges. The new scheduler entry `core:worktree-sweep` (every 15 minutes) applies W1 to W4 to the worktrees of ended sessions and asks the host to remove those that pass; worktrees of open pull requests and of sessions that are not ended are never touched, nothing is forced, and branches are kept unless git considers them merged.

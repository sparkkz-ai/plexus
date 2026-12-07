---
section: added
---

`send_policy.<outlet>.auto_when[].require` takes the ownership conditions `plexus_worktree` (Plexus created the push's worktree for the action's job) and `pushed_by_job` (the same job already pushed the branch through the outbox). Every listed condition must hold for the rule to match; a condition that cannot be evaluated fails, and the outlet's mode applies. Unknown or repeated names are refused at load, `config.propose` and `policy.set`.

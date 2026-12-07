---
section: fixed
---

CLI: an array argument now accepts one JSON array (`plexus policy set github --auto-when '[{...},{...}]'`) as well as one item per repeated flag. A `new_worktree` placement with `base: main` is based on `origin/main` when the local `main` is strictly behind it, and the host records this as `ref.data.base`.

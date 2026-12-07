---
section: added
---

`ref.get` on an open or draft GitHub pull request returns `detail` `{checks, head_sha, mergeable}`: `checks` is `passing`, `failing`, `running` or `none` for the head commit's check runs, and `mergeable` is `clean`, `conflicting`, `behind`, `blocked` or `unknown`. Agents can watch CI and conflicts through Plexus instead of `gh`. State format 2 adds `ref_cache.detail` (migration `0002-ref-cache-detail`, applied at start-up); rows cached before the upgrade have a null `detail` until the next refresh.

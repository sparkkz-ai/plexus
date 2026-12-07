---
section: fixed
---

Outbox: a `pr.merge` target now carries `head`, the pull request's branch, set and checked by the GitHub integration, so an `auto_when` rule with `require: [pushed_by_job]` can match a merge of a branch the job pushed.

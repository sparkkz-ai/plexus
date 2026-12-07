---
section: added
---

Outbox: a submitted action that waits for approval now lists, as `auto_skipped` in `outbox.show` and in the approval view, each `auto_when` rule whose action and target matched but which did not send it, with the reason (a `require` condition, `jobs` or `until`).

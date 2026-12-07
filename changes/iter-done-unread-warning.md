---
section: changed
---

`session.done` still succeeds when the session's own box has unacknowledged messages, and now adds a `warning` to its result naming the count, so a worker reads them before it is released.

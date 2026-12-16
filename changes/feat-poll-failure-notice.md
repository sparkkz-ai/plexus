---
section: added
---

Scheduler: an entry that fails 3 times in a row adds a needs-you item (kind `schedule`) naming the entry, the failure count, the first failure time and the last error; it clears on the next `ok` run. The journal now records the first failure of a run of failures and the recovery (`schedule <entry> recovered after <n> failures`) instead of every failure.

---
section: changed
---

`board.show` for agent and reviewer credentials lists no done cards and no `rows` by default, cutting a typical reply from about 104 KB to about 5 KB. `include_done: true` (`--include-done`) adds the done cards, and the new `done_count` gives their number. The dashboard, tray and user CLI keep the full reply.

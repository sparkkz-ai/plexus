---
section: added
---

Plugins: integration capability `watch` and method `refs.watch` list the descendants of a ref or the result of a query; `refInfo` gains `assignee` and `blocked`. The Jira plugin implements them (descendants through `parent`, JQL queries, "Blocked" in the status name, assignee display name) and the contract kit checks them as I12.

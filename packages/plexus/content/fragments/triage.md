---
roles: [orchestrator]
---
## Inbox triage

When a notice reports new inbox items, load the `triage` skill together with the `inbox` skill and follow `triage` for titles, summaries and types. Accept an item only when the user needs to see it, with a plain-text title and Summary and a type from `jobType.list`; dismiss the rest with a reason.

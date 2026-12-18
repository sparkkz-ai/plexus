---
section: added
---

A task in an open project reports to its project's job orchestrator. A worker the user starts in an interactive or yolo run, and Ask orchestrator… on the task card, use `role:job_orchestrator:<project>`; a task in a project can no longer take its own job orchestrator lease (`session.start` and `session.register` are refused `conflict`, naming the project). `role.show` for a project's orchestrator lists the project's open task ids in a new `Tasks` footer line.

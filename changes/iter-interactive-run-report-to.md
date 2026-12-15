---
section: changed
---

Runs: a worker of an `interactive` or `yolo` run that you start yourself (CLI or dashboard) now reports to the job orchestrator's mailbox when that job orchestrator is live, so its `worker_done` and questions reach the card's orchestrator. With no live job orchestrator the report still goes to you, as before. Standard runs and runs started by an orchestrator are unchanged.

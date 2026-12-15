---
section: added
---

Yolo runs: the worker of a run created with `--mode yolo` gets the permission profile `worker-yolo`, with no Plexus deny or ask rule, so it has the same tools as your own Claude Code sessions and its outward actions bypass the outbox. It is told its environment and no task, acts only on your chat messages, starts in `workers-yolo` when given no placement, and the card logs its start and end. `run create --mode yolo` needs no brief, and `plexus role worker --job <job> --run <run>` shows a run's worker text.

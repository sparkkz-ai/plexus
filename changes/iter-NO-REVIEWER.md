---
section: changed
---

Removed the reviewer agent: the send policy mode `review`, the `reviewers` and `send_policy.<outlet>.reviewer` keys, the `reviewer` role with its `pxr_` credential, the `review-outward` skill and the setting `review.decision_timeout_minutes`. Only you approve or reject an action. An older `plexus.yaml` still works: `review` now means `ask`, the other keys are ignored, and `plexus doctor` names each one. `plexus outbox approve` and `reject` in a terminal now print a link to the action's screen.

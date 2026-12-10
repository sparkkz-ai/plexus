---
section: changed
---

Outbox: drafts are no longer listed in the Outbox tab, the header count or a card's popup, and the server discards a draft nobody submitted, with the reason "Never submitted", when its session ends or after `outbox.draft_ttl_hours` (default 24) once its session is no longer live. The drafting session gets the usual notice.

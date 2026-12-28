---
section: fixed
---

An orchestrator or worker left idle in Orca is no longer marked lost when Orca stops its process, and still gets its messages. A session marked lost is live again as soon as it calls Plexus, instead of having the call refused.

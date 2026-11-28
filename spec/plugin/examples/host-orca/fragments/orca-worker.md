## Finishing on Orca

After `plexus session done`, send Orca's completion message once, with the task and dispatch ids from your start message: `orca orchestration send --type worker_done …`. The Plexus mailbox is the record; this only wakes your coordinator.

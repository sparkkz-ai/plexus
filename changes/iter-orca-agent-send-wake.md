---
section: fixed
---

Orca host: a worker or job orchestrator that runs as an Orca chat is woken with `orca agent send`, so Orca no longer escalates "Worker stopped without reporting" after each idle turn of a job orchestrator, and a woken worker that has finished no longer opens a follow-up dispatch. A worker that runs as a terminal is still woken through its dispatch. The plugin contract kit's H2 check now takes the last command given the spawn's environment as the launch.

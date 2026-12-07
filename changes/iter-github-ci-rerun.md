---
section: added
---

`integration-github`: a `ci.rerun` action reruns the failed jobs of a finished, unsuccessful GitHub Actions workflow run on a branch (target `{repo, run_id, branch}`, content a one-line reason), so an agent can retry a flaky job through the outbox instead of pushing an empty commit. An `auto_when` rule with `require: [pushed_by_job]` can allow it for the job's own branches. The GitHub token now also needs the Actions read and write permission.

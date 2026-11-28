# Plan: Node 22 build

1. Set `engines.node` to `>=22`.
2. Regenerate the lockfile with npm 10 (lockfile version 3).
3. Add Node 22 to the CI matrix; keep Node 20 until the release after next.
4. Run the unit tests on Node 22 locally.
5. Draft the PR as an outward action.

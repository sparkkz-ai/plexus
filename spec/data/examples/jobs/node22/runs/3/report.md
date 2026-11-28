---
result: done
context: {used: "40%", fresh_recommended: false}
---
# Report: node22 run 3

## Result

done: the lockfile, engines field and CI matrix are updated, and the PR draft is submitted.

## What was done

- Set `engines.node` to `>=22` in package.json.
- Regenerated package-lock.json (lockfile version 3).
- Added Node 22 to the CI matrix; kept Node 20.
- Drafted and submitted action 0B3D6F9H (github pr.create).

## Evidence

    $ npm test
    # tests 214
    # pass 214

## Open questions

None.

## Proposed outward actions

Action 0B3D6F9H, submitted, awaiting approval.

## Context

40% used; fresh session recommended: no.

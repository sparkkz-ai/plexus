# Build brief template

The coordinator copies this template into a run's `brief.md`, fills in the fields in angle brackets from the item's row in `items.md`, and starts one build agent at the item's model tier. The brief must stand alone: the agent has not read the plan.

```markdown
# Build <item id>: <item title>

## Task

Build <item id> of the Plexus v1 build plan from the specifications. <Goal, from the Item column.>

Repository: <repository path>. Branch: `item/<item id>-<slug>`, from `main` after <dependency ids> merged.

## Read first, in this order

1. `spec/README.md`: reading order, name owners, check scripts.
2. `spec/plan/README.md` sections 1, 2 and 6: layout, tooling, plan decisions.
3. The item's inputs: <Inputs column, one per line>.
4. The code of the modules this item calls: <folders of the dependency items>.

Use only names the specifications define. When a name is missing or two specifications disagree, stop and ask the coordinator; do not invent a name.

## Rules

- Write only under: <Outputs column>, and the tests for them. Do not change any file under `spec/`.
- Write the tests first, one `node:test` case per scenario, named `<source>:<id>` (plan decision PD3). Commit them before the code. Do not change a test to make it pass; if a test seems wrong, report it.
- Use the injected clock and id generator; no real time, randomness or network in tests.
- No new runtime dependency. A dev dependency needs a reason in the pull request.
- Match the surrounding code. Comment only where the reason is not evident from the code.
- Commits carry a DCO sign-off (`git commit -s`).
- No outward actions: do not push, open a pull request, or post anywhere unless this brief says so.

## Acceptance

All must pass on your machine; CI checks all three platforms:

- `npm run lint`, `npm run typecheck`, `npm test`, `npm run check:spec`.
- <Acceptance column, each scenario range expanded to ids>.
- <For a plugin item: `npx plexus-plugin-testkit <plugin folder>`.>

## Report

Write `<run folder>/report.md` with these sections:

- **Result:** done, partial or failed, in one line.
- **What was done:** files and modules added or changed; commits (short SHA and subject).
- **Evidence:** the test command output summary: number of tests, passed, failed, skipped; the list of scenario ids now covered.
- **Open questions:** spec defects found (file, section, what is wrong, suggested fix); assumptions made.
- **Proposed outward actions:** the pull request title and body, as a draft.
- **Context:** how full your context is, and `fresh session recommended: yes | no`.

If the session fills before the item is done, commit the passing tests and code, write the report with Result `partial`, list what remains and the next step, and stop.
```

## Filling the template

| Field | Source |
|---|---|
| Item id, title, goal | `items.md`, the item's row |
| Dependency ids | Deps column; each must be merged |
| Inputs | Inputs column, as paths under `spec/` |
| Outputs | Outputs column |
| Acceptance | Acceptance column, plus the conditions at the top of `items.md` |
| Model tier | Tier column; use `deep` for any item that touches credentials, approval or permission files, whatever the column says |
| Spike items | Replace the Acceptance section with "Write `spikes/<id>/FINDINGS.md`: question, answer, evidence (command output, platform, versions), effect on the plan." and the Outputs with `spikes/<id>/` |

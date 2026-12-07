---
section: changed
---

Changelog: a user-visible change adds a fragment `changes/<name>.md` instead of editing `CHANGELOG.md`, so pull requests no longer conflict on it. `npm run changelog` folds the fragments into `## [Unreleased]` and deletes them; `npm run check:changes` validates them. See `changes/README.md`.

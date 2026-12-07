# Changelog fragments

A user-visible change adds one file here instead of editing `CHANGELOG.md`, so pull requests do not conflict on the changelog.

## Format

`changes/<name>.md`, where `<name>` is the branch name with `/` replaced by `-`, or any unique slug.

```md
---
section: fixed
---

Scheduler: a poll run for an integration without `capabilities.poll` ends `ok`.
```

- `section` is `added`, `changed` or `fixed`.
- The body is the bullet text: one paragraph of Markdown, without the leading `- `.
- This `README.md` is not a fragment.

## Release

`npm run changelog` appends each fragment, in file-name order, to its section under `## [Unreleased]` in `CHANGELOG.md` (creating the section if absent) and deletes the fragment files. Run it as part of the release steps in `docs/release.md`.

`npm run check:changes` validates the fragments without changing anything: each must have a valid `section` and some text. CI does not require a fragment on every pull request.

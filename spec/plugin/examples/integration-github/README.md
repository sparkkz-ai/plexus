# Example: integration-github (v1)

Behaviour: integration.md 5. Files: `plexus-extension.yaml`, `config.schema.json`, `src/index.js` (skeleton), and, not shown, `fragments/github.md` (how agents name PRs and draft a push) and `ui/pr-chip.js`.

| Method | Mapping |
|---|---|
| `init` | `GET /user`; 401 → `unauthorized`; network error → ok |
| `refs.parse` | PR and issue URLs, `<o>/<r>#<n>` |
| `refs.get` | `GET /repos/{o}/{r}/pulls/{n}`, falling back to `/issues/{n}` |
| `poll` | Search API, three queries plus tracked refs; sets `review_requested`, `assigned` |
| `actions.*` | `pr.create`, `comment`, `review`, `push`, `pr.merge`, `ci.rerun` |

Contract tests that must pass: A1 to A5, P1 to P11, I1 to I11, M1 to M12.

Scenarios to supply (`test/scenarios.yaml`): `refs.parse` (URL and short forms naming one PR → one ref, I1); `refs.get` with one 404 (I2); two poll pages (I3, I4); a 429 page (I5); valid and invalid drafts for each action, including push on the default branch (`invalid`), push with a moved HEAD (`conflict`), a clean `pr.merge` with passed checks, and a `ci.rerun` of a failed run on its branch (I7); `actions.send` for `comment` and `pr.create` (I10); `pr.create` against an existing PR → `already_existed`.

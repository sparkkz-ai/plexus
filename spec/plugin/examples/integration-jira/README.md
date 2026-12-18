# Example: integration-jira (next)

A Jira-like tracker at a configured `base_url`. Behaviour: integration.md 6. The name `jira` is the integration name in refs, actions and `send_policy`.

| Method | Mapping |
|---|---|
| `refs.parse` | `<base_url>/browse/<KEY>-<n>` and bare `<KEY>-<n>` for configured projects only |
| `refs.get` | Issue fetch; status category → `open`/`active`/`closed`; parent or epic as `parent`; assignee display name; `blocked` when the status name contains "Blocked" |
| `refs.watch` | `children_of`: descendants level by level with `parent in (…)`; `query`: JQL unchanged |
| `poll` | Assigned query plus tracked keys, updated since cursor − 2 min; set `assigned` |
| `actions.*` | `comment.add`, `issue.transition`, `issue.edit`, `issue.create`, `issue.link` |

Contract tests that must pass: A1 to A5, P1 to P11, I1 to I12, M1 to M12.

Scenarios: `refs.parse` with `ABC-12`, a URL to the same issue (one ref), and `UTF-8` (no ref) (I1); a `refs.watch` query over a recorded search page (I12); two poll pages, the second containing a change made by `me` that must be omitted (I4, integration.md PL4); `issue.transition` to a name that is not available (I7, `invalid` at `/target/to`); `comment.add` and `issue.transition` sends (I10). The kit config uses `auth: bearer`, so its sends are Data Center text bodies; the ADF path is covered by the unit tests.

The built plugin implements `poll` as integration.md 6 describes and declares `poll: true`; the kit then runs I3 and I4 on the scenarios `poll` (a null cursor, then `$previous`).

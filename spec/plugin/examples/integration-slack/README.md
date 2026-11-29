# Example: integration-slack (next)

Behaviour: design section 6 worked example, plus integration.md 7.

| Method | Mapping |
|---|---|
| `refs.parse` | Message permalinks → kind `message`, id `<channel>:<ts>` |
| `refs.get` | Channel name and first line as title; state `open` |
| `poll` | Search for `<@member_id>` since the `mentions` cursor; each watched channel's history since its own cursor; keys `<channel>:<ts>` |
| `actions.*` | `message.post {channel}`, `message.reply {channel, thread_ts}`; `validate` checks membership; `send` returns the permalink |

Contract tests that must pass: A1 to A5, P1 to P11, I1 to I11, M1 to M12. I11 reports skipped for Slack, which rejects a token with HTTP 200; the plugin's own tests cover the `invalid_auth` mapping.

Scenarios: a permalink → one ref (I1); first poll returns no events and a cursor with one key per channel and a `mentions` key (I3); a second poll page (I4); `message.post` to a channel the user is not in → `invalid` at `/target/channel` (I7); `message.reply` send with the content unchanged in the request body (I10).

Example policy (from the design): `send_policy: {slack: {mode: ask, actions: {message.reply: review}, reviewer: chat-reviewer, chat_approval: true}}`.

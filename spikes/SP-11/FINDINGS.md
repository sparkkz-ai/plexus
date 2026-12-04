# SP-11: server-side Slack MCP without a model (2026-12-05)

Question: can the Plexus server call `https://mcp.slack.com/mcp` itself, so an integration can poll Slack with no agent or model?

Result: **yes.** `spike.mjs` ran end to end against the real workspace.

## Evidence
- OAuth metadata is standard: `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server` on `mcp.slack.com`. Authorize `https://slack.com/oauth/v2_user/authorize`, token `https://slack.com/api/oauth.v2.user.access`, PKCE S256, `client_secret_post` listed but a public client works.
- The registered Xero client `145809127170.11947028122935` accepts a **loopback redirect on a random port** (`http://127.0.0.1:<port>/`, as the Copilot CLI uses). Okta sign-in happened in the browser.
- The authorize request must send **`scope=<space separated>`**. `user_scope=` fails with "Invalid permissions requested / No scopes requested".
- The token response carries the **full approved scope set** whatever was asked (including write scopes). Access token lasts 12 h (`expires_in: 43200`); a `refresh_token` is returned; refresh works and **rotates** the refresh token (store the new one every time).
- MCP: `initialize` (protocol `2025-06-18`), `notifications/initialized`, `tools/list` (30 tools), `tools/call`. Plain JSON-RPC over POST, `Authorization: Bearer`. No session id was required to work.
- Results are **not structured**: `structuredContent` is absent. Content is one text item holding JSON with a markdown string, e.g. `{"messages":"Channel: #x (C...)\n\nName <email>: [2026-12-04 14:27:04 NZDT]\n> text..."}`. The server must parse markdown text, which is brittle (timestamps are rendered, not raw `ts`).

## Implications
- Auth plumbing is the cost: loopback PKCE flow, secret-store storage of a rotating refresh token, refresh before expiry. The user signs in once through the dashboard.
- Polling with `slack_read_channel` (`oldest`/`latest` take a ts, `limit` up to 100) and `slack_search_public_and_private` is feasible, but parsing the rendered text for cursor values is fragile. Prefer the `oldest` filter plus dedupe by (channel, author, timestamp text) and test against format drift.
- Even with the MCP server's tools, Slack's Web API (`conversations.history`, raw `ts`) would be cleaner if its scopes were granted to this client; not tested (the token carries `channels:history` etc., so calling `https://slack.com/api/conversations.history` with this user token is worth a follow-up check).

## Web API follow-up (tested)
With the same MCP-client token (after a refresh):
- `auth.test` ok; `conversations.history` **ok**, returning raw `ts` values (`1796347624.087419`). Channel polling can use `oldest=<ts>` with a clean cursor and no text parsing.
- `search.messages` fails with `missing_scope search:read` (the token has the granular `search:read.public/private/im/mpim` scopes, not legacy `search:read`). Mentions therefore cannot come from that method. Untested alternatives: the newer `assistant.search.context`, or the MCP `slack_search_public_and_private` (text result), or scanning watched channels and DMs for `<@member_id>`.
- Verdict: poll channels through the Web API with the MCP OAuth token; keep MCP only where the Web API lacks a scope (mentions search).

## Not covered
Rate limits, token expiry mid-poll, enterprise/shared channels.

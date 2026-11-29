# Credentials, session tokens and browser sign-in

This file covers the lifecycles of credentials: when each token is minted and revoked, and how a browser signs in. The token formats, the request checks (`Host`, `Origin`, `X-Plexus-Client`), the effect classes and the caller restrictions are defined in the API specification (README section 2, `http.md` sections 2 and 5), and their tests are in its `acceptance.md`.

## Credentials

There are three credential kinds. The server builds the caller from the credential alone; a request cannot claim a session, `from` or `actor`.

| Credential | Token | Identifies | Reaches the server from |
|---|---|---|---|
| Agent | File token, `.plexus/agent.token` | No session; events it causes have actor `agent` | Sessions the user starts by hand, until they register; the user's own shell |
| Agent | Session token (`pxa_`), `PLEXUS_TOKEN` or, for a registered hand-started session, the session token cache | One session and its role | Every session the server or a coordinator starts, and every registered session |
| Reviewer | Reviewer token (`pxr_`), `PLEXUS_TOKEN` | One reviewer session and one action | The reviewer session |
| User | User token in the OS secret store; browser cookie `plexus_session` | The user | The tray app (token); the dashboard (cookie). Never the CLI or MCP server. |

The runtime permission files deny every spawned session reading `.plexus/agent.token` and the session token cache, and deny agents the commands `plexus open`, `plexus init`, `plexus restore` and `plexus uninstall` (plugin specification, `runtime.md` section 4).

## Session token lifecycle

```
                session.start | poll run start | session.register
 (none) -------------------------------------------------------> valid
                                                                   |
            session ended | session.release | re-register |  restore
                                                                   v
                                                                revoked
```

| Rule | Value |
|---|---|
| Mint at `session.start` | The server mints a token bound to the new session id and role, stores only its SHA-256 in `sessions.token_sha256`, and passes the token to the host plugin's `spawn` in `env.PLEXUS_TOKEN`. With `spawn: agent-tool` it is inside the returned host call. It appears in no other result, event or log line. |
| Mint for a poll run | The scheduler mints one for each poll session it starts (intake.md). |
| Mint at `session.register` | Called with the file token. The server returns the new token in the result. The CLI or MCP server that called it writes it to the session token cache, an owner-only file in `<OS cache dir>/plexus/sessions/` keyed by the host session id from `whoami`; the CLI and the MCP server of that host session read it there on later calls (API `cli.md` section 2). The returned `PLEXUS_TOKEN` environment line is an optional override. A repeat `session.register` for the same host ref returns the same session with a new token and revokes the old one. |
| Valid | While the session is `starting` or `live`. A call from a `lost` session is refused `forbidden` (API README section 2.4); the session returns to `live` only by host reconciliation (runs-sessions.md). |
| Revoke | In the transaction that ends or releases the session, or issues it a new token. A `lost` session's token is refused but not revoked; it works again when the session is `live`. |
| Restart | A server restart does not revoke tokens. |
| Restore | `plexus restore` revokes every session token in the restored database. |

A caller presenting the file token is `{credential: agent}` with no session. It may run `read` and `local` commands except those that act on the caller's session (API README section 2.4).

## Reviewer token lifecycle

The server mints a reviewer token when it starts a reviewer session (actions.md, "Review flow") and stores only its SHA-256. It is revoked when the review ends for any reason listed there, and when its session ends. A reviewer token is valid only for its own action.

## File token

`plexus init` writes `.plexus/agent.token` (owner-only). Start-up creates it if missing. `auth.rotate {credential: agent}` (effect user) writes a new file; session tokens are unchanged, so live sessions keep working. A hand-started session that has not yet registered must read the new file.

## Pairing link

```
            auth.pairingLink (user)
 (none) ----------------------------> issued --GET /pair, valid--> used (browser session created)
                                        |
                                        +--60 s elapse | server restart--> expired
```

| Rule | Value |
|---|---|
| Issuer | `auth.pairingLink`, effect user, called by the tray app and by `plexus open` (which opens the link and never prints it). |
| Code | 32 random bytes, base64url, kept in server memory only. One use; 60 s lifetime. |
| Valid use | Deletes the code; inserts a `browser_sessions` row with the SHA-256 of a new cookie value; sets the cookie (API `http.md` section 5). |
| Used, expired or unknown code | 403 page; no cookie. |

Several codes may be live at once. Each browser that pairs gets its own row.

## Browser sessions

| Rule | Value |
|---|---|
| Lifetime | 30 days after the last successful request with the cookie (sliding). |
| Restart | Rows survive a restart, so a signed-in browser stays signed in. |
| `auth.signOut {all?}` | Deletes the calling browser's row, or every row with `all: true`. |
| `auth.rotate {credential: user}` | Writes a new user token to the secret store and deletes every row. The tray app re-reads the token from the store. |
| `plexus init` re-run | Does not replace an existing user token or file token. |

## Events

`auth.changed` for `auth.signOut` and `auth.rotate`. Token values, pairing codes and cookie values never appear in events or logs.

## Acceptance scenarios

AUTH-01. Given a worker started with `session.start`, when the host plugin's recorded env is inspected, then `PLEXUS_TOKEN` starts `pxa_`, and the server stores only its SHA-256.
AUTH-02. Given a live worker, when it is released, then its token is refused 401 afterwards.
AUTH-03. Given a live session marked `lost` by reconciliation, then its token is refused `forbidden`; when reconciliation finds it again, the same token works.
AUTH-04. Given a session token and a server restart, then the token still authenticates as the same session.
AUTH-05. Given a hand-started orchestrator, when it calls `session.register` with the file token twice, then both calls return the same session, the second token works and the first is refused.
AUTH-06. Given `auth.rotate {credential: agent}`, then the old file token is refused and a live worker's session token still works.
AUTH-07. Given a reviewer session, when its action is edited, then the reviewer token is refused.
AUTH-08. Given an issued pairing link and a server restart, when the link is opened, then the response is 403.
AUTH-09. Given a signed-in browser and a server restart, when the browser calls the API, then it is still `user`.
AUTH-10. Given two signed-in browsers, when `auth.rotate {credential: user}` runs, then both cookies are refused and the old user token is refused.
AUTH-11. Given a browser cookie last used 31 days ago (injected clock), then it is refused.
AUTH-12. Given a restored data folder, then every session token from the backup is refused.

# Commands: auth

Generated from `registry.json` by `tools/render.mjs`. Do not edit. Schemas, examples and common errors are in `registry.json` and `README.md`.

| Command | CLI | Effect, callers | Idempotent | Arguments | Result |
|---|---|---|---|---|---|
| `auth.whoami` | `plexus auth whoami` | read: agent, reviewer, user | yes | — | {credential, session, client} |
| `auth.pairingLink` | `plexus auth pairing-link` | user: user | no | — | {url, expires_at} |
| `auth.signOut` | `plexus auth sign-out` | user: user | yes | `all`?: boolean | {signed_out} |
| `auth.rotate` | `plexus auth rotate <credential>` | user: user | no | `credential`: agent \| user | {credential, at} |

## auth.whoami

The caller as the server sees it.

Example:

```json
{ "input": {}, "output": { "credential": "agent", "session": "(Session)", "client": "cli" } }
```

## auth.pairingLink

A one-time sign-in link for a browser, valid 60 seconds.

Used by plexus open and the tray app's Open dashboard and Copy sign-in link. No client prints the link to a terminal.

Example:

```json
{ "input": {}, "output": { "url": "http://127.0.0.1:7420/pair?code=3q2-7wE9xYzA1bC4dE5fG6hI7jK8lM9nO0pQ1rS2tU3", "expires_at": "2027-03-03T10:46:00+00:00" } }
```

## auth.signOut

End the calling browser's cookie session, or every browser session.

Example:

```json
{ "input": { "all": true }, "output": { "signed_out": 2 } }
```

## auth.rotate

Replace the agent file token or the user token. The old token stops working at once.

agent: writes a new .plexus/agent.token. Session tokens are not changed; a session token ends with its session. user: writes a new token to the OS secret store and ends every browser session; the tray app reads the new token from the store.

Example:

```json
{ "input": { "credential": "user" }, "output": { "credential": "user", "at": "2027-03-03T10:50:00+00:00" } }
```


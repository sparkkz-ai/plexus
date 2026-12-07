# HTTP API, start-up handshake and `/health`

The server listens on `127.0.0.1` only, on `server.port` (default 7420). All routes below are relative to `http://127.0.0.1:<port>`. TLS is not used: the traffic never leaves the loopback interface.

## 1. Routes

| Method and path | Purpose | Credential | `X-Plexus-Client` required |
|---|---|---|---|
| `GET /api/q/<name>` | Run a `read` command; args in the query string | Any | Yes |
| `POST /api/q/<name>` | Run a `read` command; args as a JSON body | Any | Yes |
| `POST /api/cmd/<name>` | Run any command whose `transport` includes `http` | Per `callers` | Yes |
| `GET /api/events` | Server-Sent Events feed (section 4) | Any | No (EventSource cannot set headers) |
| `GET /health` | Liveness and status (section 7) | None for the short form | No |
| `GET /pair?code=<code>` | Exchange a pairing code for a browser cookie (section 5) | The code | No |
| `GET /` and `GET /assets/<file>` | The dashboard page and its static files | None (the page loads, then needs the cookie for `/api`) | No |
| `GET /ext/<package>/<file>` | A file under the enabled package's `ui/` folder: a `cardRenderer` module, listed in its install preview, as `text/javascript`, or `ui/tokens.css` as `text/css`. Any other path returns 404 | None | No |
| `GET /custom/ui/tokens.css` | The user layer's token sheet, `custom/ui/tokens.css` in the config folder, as `text/css`; 404 when absent | None | No |
| `GET /view?path=<path>` | One `.md` or `.txt` file of the data folder as a standalone page, for a new browser tab (section 1.3). `path` is relative to the data folder | The user's cookie or token | No |
| `POST /view/edit` | The page's Edit form: runs `file.open` for `path` (form field), then redirects back to the page | The user's cookie or token | No |

Both `/ext/` and `/custom/` responses carry `Cache-Control: no-cache`. The page links the core sheet first, then each package's `tokens.css` in layer order, then the user layer's.

`<name>` is the command name exactly, with its dot: `/api/cmd/job.move`. A `read` command may also be called with `POST /api/cmd/<name>`. A non-read command on `/api/q/` returns 404 `not_found`. Unknown paths return 404 with the error envelope for `/api/*` and a plain page otherwise.

### 1.1 Query-string args

Each top-level arg is one query parameter. Strings are sent as they are. Integers and booleans are their JSON text (`limit=20`, `archived=true`). Arrays and objects are JSON text, URL-encoded (`status=%5B%22active%22%5D`). The server parses a parameter as JSON when the arg's schema type is not `string`. A repeated parameter fails with `usage`.

### 1.2 Request body

`POST` bodies are `Content-Type: application/json`, UTF-8, at most 5 MB, holding the args object. An empty body means `{}`. A different content type returns 415 with code `usage`. A body over 5 MB returns 413 with code `usage`.

### 1.3 The `/view` page

`GET /view?path=<path>` shows a file the user can already open with `file.open`, in a browser tab, without an editor. Only the user credential is accepted: no or an unknown credential is 401 with a page that says to open Plexus from the tray or run `plexus open`; an agent or reviewer credential is 403. The path must name a regular file of the data folder, and after links are followed still inside it, not under `.plexus/`, `.git/` or a run's `attachments/` (the rule `file.open` and `job.addFile` share). Answers: 200 with the page; 400 no path; 404 no such file; 403 a file that may not be shown; 413 over 2 MiB ("Open it with Edit"); 415 an extension other than `.md` and `.txt`. A `.md` file is rendered as Markdown with raw HTML escaped; a `.txt` file is shown as text.

The response is external content and says so in its headers: `Content-Security-Policy` allows no script, image or frame and only this server as a form target, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`. The page has no script. Its Edit form posts to `/view/edit` (4 KB at most), which runs `file.open` as the signed-in user and answers `303` back to `/view?path=<path>`; a refusal shows its message as a page.

## 2. Request checks

The server applies these checks to every request, before `invoke` step 1, in this order. The first failure ends the request.

| # | Check | Failure |
|---|---|---|
| H1 | `Host` is exactly `127.0.0.1:<port>` or `localhost:<port>` | 403 `forbidden`, "bad Host" |
| H2 | If `Origin` is present, it is exactly `http://127.0.0.1:<port>` or `http://localhost:<port>` | 403 `forbidden`, "bad Origin" |
| H3 | `/api/q` and `/api/cmd` requests carry `X-Plexus-Client` with one of `dashboard`, `tray`, `cli`, `mcp`, `other` | 403 `forbidden`, "missing client header" |
| H4 | A request authenticated by cookie that is not `GET` carries an `Origin` header (H2 then applies) | 403 `forbidden` |
| H5 | Credential: `Authorization: Bearer <token>`, else the `plexus_session` cookie. If both are present, the bearer token is used. | 401 `forbidden` (step 2 of `invoke`) |

The server never sends CORS headers, so no other origin can read a response. H1 stops DNS rebinding. H3 and H4 stop cross-site form posts, which cannot set custom headers. The cookie is `SameSite=Strict`, so a cross-site request does not carry it.

## 3. Responses

### 3.1 Envelope and headers

Success:

```http
HTTP/1.1 200 OK
Content-Type: application/json; charset=utf-8
X-Plexus-Rev: 813
X-Plexus-Request-Id: 01JQ9D2B7C8E0F1G2H3J4K5M6N
Cache-Control: no-store

{"ok":true,"result":{…},"rev":813}
```

Failure: the status from the table in `README.md` 1.3, the same headers, and `{"ok":false,"error":{code, message, details?, command, request_id}}`.

Every response has `Cache-Control: no-store`. `rev` and `X-Plexus-Rev` are the global revision after the call (for reads, the revision the result reflects). `request_id` is a ULID the server makes per request and writes to its log.

### 3.2 Status codes

| Status | When |
|---|---|
| 200 | Success. Writes also return 200; there is no 201 or 204. |
| 400, 404, 409, 422, 501, 503, 500 | The error codes in `README.md` 1.3 |
| 401 | No credential, or a credential that matches nothing |
| 403 | A valid credential that may not call the command, or a failed H1–H4 check |
| 413, 415 | Body too large, wrong content type (code `usage`) |

A `503 unavailable` from a plugin timeout carries `Retry-After: 30`.

## 4. Server-Sent Events: `GET /api/events`

The feed tells clients that something changed. It does not carry entity contents. Clients refetch what they show.

Request: `Accept: text/event-stream`, a credential (cookie or bearer), optionally `Last-Event-ID: <global rev>`. H1, H2 and H5 apply; H3 does not.

Response: `200`, `Content-Type: text/event-stream`, `Cache-Control: no-store`. The stream:

```text
retry: 3000

id: 813
event: change
data: {"rev":813,"events":[{"type":"action.state","job":"node22","run":null,"session":null,"id":"01JQ9D0000000000000000000A"},{"type":"action.state","job":"node22","run":null,"session":null,"id":"01JQ9D0000000000000000000B"}]}

: ping

id: 814
event: change
data: {"rev":814,"events":[{"type":"job.log","job":"node22","run":null,"session":null,"id":"01JQ9D0000000000000000000C"}]}

```

| Rule | |
|---|---|
| S1 | One `change` frame per committed write transaction, in `rev` order, with every event of that transaction: `{type, job, run, session, id}` only. |
| S2 | The frame `id` is the global `rev`. |
| S3 | On connect without `Last-Event-ID`, the first frame is `event: hello` with `data: {"rev": <current>, "api": 1}`. |
| S4 | On connect with `Last-Event-ID: n`, the server sends every frame after `n` that it still holds, then live frames. If events after `n` have been removed by retention, it sends `event: reset` with `data: {"rev": <current>}` instead, and the client refetches everything. |
| S5 | A comment line `: ping` is sent every 20 seconds of quiet. |
| S6 | A credential that becomes invalid (rotation, sign-out) closes the stream. |
| S7 | Needs-you items are part of `board.show`. A client that shows them (the dashboard header, the tray) refetches `board.show` after each `change` frame, at most once per second. |

The server holds at most 1,000 live connections. The tray app and each dashboard tab use one each.

## 5. Pairing and the browser cookie

1. A user-credential client (the tray app, or `plexus open`) calls `auth.pairingLink`. The server makes a code of 32 random bytes (base64url), keeps it in memory with an expiry 60 seconds ahead, and returns `http://127.0.0.1:<port>/pair?code=<code>`.
2. The browser opens the link. The server checks H1, then the code.
3. Valid and unused: the server deletes the code, creates a `browser_sessions` row, and responds `200` with `Cache-Control: no-store` and `Set-Cookie: plexus_session=<id>; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`. The page navigates to `/` with `location.replace("/")`, and has a meta-refresh to `/` as a fallback. It is not a `303` redirect, because a browser drops the `SameSite=Strict` cookie on a redirect that follows a link opened from another site.
4. Unknown, used or expired: `403` with a page that says "This sign-in link has expired or was already used. Open a new one from the tray menu or with `plexus open`." No cookie is set.

Each successful `/api` request with the cookie moves its expiry to 30 days from then, and its response sends `Set-Cookie` again with a fresh `Max-Age=2592000`, so the browser's expiry follows the server's. A `plexus_session` cookie the server does not know counts as no credential (401), never as an error; cookies on `127.0.0.1` are shared across ports. `auth.signOut` deletes the calling browser session (or all with `all: true`) and responds with `Set-Cookie: plexus_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`. The clearing cookie needs `Path=/`, or the original cookie is not removed.

The pairing link carries a one-time code, not a credential, and it is never printed to a terminal. The dashboard links that the CLI prints for `user` commands (`cli.md` section 3) carry no code; they work only in a browser that is already signed in.

## 6. Start-up handshake

These rules fix the files and checks other processes rely on. The order of start-up steps and their recovery are in the behaviour specification.

### 6.1 `.plexus/server.lock`

```json
{"pid": 48211, "host": "dev-laptop", "started": "2027-03-03T08:59:58+00:00"}
```

| Rule | |
|---|---|
| L1 | The server creates the file with exclusive create (`wx`). It holds the file until it exits. |
| L2 | If the file exists, the server reads it. If `host` differs from this machine's host name, it refuses to start: "The data folder is locked by <host>. If no Plexus runs there, run plexus start --break-lock." |
| L3 | If `host` matches and `pid` is not a live process, the lock is stale. The server deletes it and retries L1 once. |
| L4 | If `pid` is live, the server calls `GET /health` on the port in `server.json`. If that answers within 2 seconds with the same `pid`, another server is running: start fails with "Plexus is already running at <url>" (and `plexus start` exits 0, see `cli.md`). Otherwise the pid was reused; the lock is stale (L3). |
| L5 | `plexus start --break-lock` (with or without `--foreground`) deletes the lock without L2–L4 checks. It is the only way past L2. |
| L6 | On clean shutdown the server deletes `server.json`, then the lock. |

### 6.2 `.plexus/server.json`

Written atomically (temporary file, fsync, rename) after the server is listening, and before the scheduler starts. It holds no secret.

```json
{"pid": 48211, "port": 7420, "version": "1.0.0", "api": 1, "format_version": 1,
 "started": "2027-03-03T08:59:58+00:00"}
```

### 6.3 How a client finds the server

1. Resolve the data folder (`cli.md` 2).
2. Read `.plexus/server.json`. Missing: the server is not running.
3. `GET http://127.0.0.1:<port>/health` with a 2-second timeout. No answer, or a `pid` different from `server.json`: the server is not running.
4. Compare `api` (`README.md` 5).

"Not running" is `unavailable` with the message "Plexus server is not running. Start it with: plexus start".

Once the server is found, a command request that fails is not "not running" unless the connection was refused. A client does not apply a short socket timeout to a command: `session.start` waits for the host and can take longer than a minute. The CLI gives up after 15 minutes, which is longer than `sessions.start_timeout`. A request that is reset, or that has no reply in that time, is `unavailable` with a message that says the connection was lost or timed out, that the command may have run, and that the caller should check its effect (for example `plexus session list`) before repeating it.

### 6.4 Port in use

If the port is taken, start-up fails at the listen step: "Port 7420 is in use by another program. Set another as server.port in config/local.yaml in the config folder, or stop that program." The server does not pick another port. (`config.set` cannot be used here, because it needs a running server.)

## 7. `GET /health`

Without a credential:

```json
{"ok": true, "status": "ok", "version": "1.0.0", "api": 1, "pid": 48211,
 "started": "2027-03-03T08:59:58+00:00", "rev": 813}
```

With any valid credential (bearer or cookie), the same fields plus:

```json
{"migrations": {"format_version": 1, "pending": []},
 "plugins": [{"id": "integration-github", "state": "ready", "crashes_10m": 0}],
 "schedules": [{"id": "poll:integration-github", "last_run": "2027-03-03T10:40:00+00:00", "last_exit": "ok", "last_duration_ms": 1840, "next_run": "2027-03-03T10:45:00+00:00"}],
 "deliveries": {"failed": 1, "unacked": 3, "overdue": 0},
 "backup": {"last": null, "warn": true},
 "storage": {"total": 442000000, "warn": false},
 "problems": ["No backup yet", "1 failed delivery"]}
```

| Rule | |
|---|---|
| HL1 | Status is 200 while the server is serving. |
| HL2 | `status` is `degraded` when `problems` is not empty: a plugin failed or disabled, a failed or overdue delivery, a backup warning, a storage warning, or a scheduler entry whose last exit was `failed` or `timeout`. Otherwise `ok`. |
| HL3 | H1 applies. `/health` needs no `X-Plexus-Client` and accepts no arguments. |
| HL4 | During shutdown, `/health` answers 503 `{"ok": false, "status": "stopping"}`. |

## 8. Worked example: a user approval from the tray

```http
GET /api/q/outbox.show?id=3W1Z6Y0D
Host: 127.0.0.1:7420
Authorization: Bearer pxu_…
X-Plexus-Client: tray

200 {"ok":true,"rev":812,"result":{"id":"01JQ9C4RXT2M8B5K7Q3W1Z6Y0D","state":"submitted","policy":"ask",
     "integration":"github","action":"comment","target":{"repo":"example-org/app","number":412},
     "content":"Rebased on main; CI is green.",
     "content_sha256":"295b0256cf4e6515a0cee27752aa63c1258610a0bae3250f3f972fcb3bae3944", …}}

POST /api/cmd/outbox.approve
Host: 127.0.0.1:7420
Authorization: Bearer pxu_…
X-Plexus-Client: tray
Content-Type: application/json

{"id":"3W1Z6Y0D","content_sha256":"295b0256cf4e6515a0cee27752aa63c1258610a0bae3250f3f972fcb3bae3944"}

200 {"ok":true,"rev":814,"result":{"id":"01JQ9C4RXT2M8B5K7Q3W1Z6Y0D","state":"sent",
     "approval":{"by":"user","reviewer":null,"via":"tray","at":"2027-03-03T10:45:12+00:00",
                 "content_sha256":"295b02…3944","session":null,"words":null,"note":null},
     "result":{"url":"https://github.com/example-org/app/pull/412#issuecomment-1"}, …}}
```

The same `POST` with an agent token returns `403` `forbidden`; with a stale hash it returns `409` `conflict` with `details.current`.

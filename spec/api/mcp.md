# MCP server

`plexus mcp` is a Model Context Protocol server on stdio, started by the agent harness. It is a thin client like the CLI: each tool call becomes one HTTP request to the Plexus server. It writes nothing and sends nothing outward itself.

## 1. Start and credential

| Rule | |
|---|---|
| M1 | Protocol: MCP over stdio, JSON-RPC 2.0, one message per line. Server info: `{"name": "plexus", "version": "<package version>"}`. Capabilities: `tools` with `listChanged: true`. |
| M2 | Credential, chosen at each tool call: `PLEXUS_TOKEN` from the environment, else a matching entry of the session token cache (`cli.md` section 2), else `.plexus/agent.token`. The session, if any, comes from the token (`README.md` section 2.2). Client header: `X-Plexus-Client: mcp`. There is no way to use the user credential through MCP. |
| M3 | The credential kind comes from the token prefix: `pxa_` agent, `pxr_` reviewer. A `pxu_` token is refused: the MCP server writes "the user credential must not be given to an MCP server" to stderr and exits 6. |
| M4 | The MCP server starts and answers `tools/list` even when the Plexus server is down. Tool calls then fail as in section 3. |

## 2. Tools

| Rule | |
|---|---|
| T1 | One tool per command whose `transport` includes `mcp` and whose `callers` include the credential kind. Agent: every `read` and `local` command, plus `outbox.approveFromChat`. Reviewer: every `read` command, plus `outbox.approve` and `outbox.reject`. |
| T2 | The list is built from the registry bundled with the MCP server (same package as the server), not fetched. |
| T3 | Tool name: `plexus_` + the command name with `.` replaced by `_`: `job.move` → `plexus_job_move`. All names are under 64 characters and match `^[a-zA-Z0-9_]+$`. |
| T4 | `description`: the command's `summary`, then one line `Effect: <effect>.`, then `notes` if any. |
| T5 | `inputSchema`: the command's `args` with every `$ref` resolved inline, so the schema is self-contained. |
| T6 | No `outputSchema`, and no `structuredContent` in results. Results are text (section 3), because some fields arrive wrapped as external content. |
| T7 | `annotations`: `readOnlyHint` true for `read` commands; `idempotentHint` true for `yes` and `keyed`; `destructiveHint` false; `openWorldHint` true only for `outbox.approve`, `outbox.approveFromChat` and `outbox.submit` (they may send). |
| T8 | `tools/list` is narrowed by the caller's session, found by `auth.whoami` with the credential chosen as in M2. With a session role, a tool is left out when the server refuses that role the command whatever the arguments (`behaviour/roles.md` "Server-side role rules": `ROLE_ONLY`, and the poll and reviewer command sets); per-call checks such as own run or lease holder still apply at call time. With no session (an unregistered agent credential) the list is the one of T1, because a session registered by the CLI sends no `notifications/tools/list_changed` and a short list would stay for the whole session. When the role cannot be found out (the Plexus server is down, M4, or the call fails) the list is the one of T1. `tools/call` accepts any tool of T1. |
| T9 | After a successful `plexus_session_register`, the MCP server sends the notification `notifications/tools/list_changed`, so the client lists again with the new session. |

Example tool, agent credential:

```json
{"name": "plexus_job_log",
 "description": "Append an entry to the job's Log. The server adds the time.\nEffect: local.\nThe entry is an event of type job.log; the Log section shows the last 10, and older ones move to history.md.",
 "inputSchema": {"type": "object", "additionalProperties": false, "required": ["id", "text"],
   "properties": {"id": {"type": "string", "pattern": "^[a-z0-9]+(-[a-z0-9]+)*$", "maxLength": 64, "description": "Job slug."},
                  "text": {"type": "string", "minLength": 1, "maxLength": 500}}},
 "annotations": {"readOnlyHint": false, "idempotentHint": false, "destructiveHint": false, "openWorldHint": false}}
```

## 3. Calls and results

A `tools/call` maps to `POST /api/cmd/<name>` (or `/api/q/<name>` for reads) with `arguments` as the body.

| Outcome | MCP result |
|---|---|
| Success | `{"content": [{"type": "text", "text": "<JSON of result>"}], "isError": false}` |
| Command error | `{"content": [{"type": "text", "text": "<JSON of the error object>"}], "isError": true}` |
| Server not running | `isError: true` with `{"code": "unavailable", "message": "Plexus server is not running. Start it with: plexus start"}` |
| Connection lost or timed out after the server was found | `isError: true` with code `unavailable` and a message saying the command may have run (`http.md` 6.3) |
| Arguments fail `inputSchema` | `isError: true` with code `usage`, checked by the MCP server before any request |

The result JSON is the server's `result` value exactly, with external fields already wrapped by the server. Protocol-level JSON-RPC errors are used only for unknown tool names (`-32602`) and malformed requests.

For `plexus_session_register`, the MCP server fills `env` and `pids` from its own process, as the CLI does, and writes the returned token to the session token cache (`cli.md` section 2). Because it reads the cache at each tool call, later MCP and CLI calls from that host session act as the session with no restart. The returned `environment` lines are an optional override.

Example:

```json
→ {"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"plexus_job_log","arguments":{"id":"node22","text":"Opened PR 413"}}}
← {"jsonrpc":"2.0","id":7,"result":{"isError":false,"content":[{"type":"text","text":"{\"id\":\"01JQ9E…\",\"rev\":815,\"type\":\"job.log\",…}"}]}}
```

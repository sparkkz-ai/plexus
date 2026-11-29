# Server start-up, shutdown and lock

The server runs as one process per data folder. It takes the lock first and releases it last. A crash leaves the lock behind; the next start detects that and recovers. The lock and `server.json` formats and the lock rules are the API specification's (`http.md` section 6).

## States

```
 stopped --start--> locking --ok--> migrating (migrations.md) --ok--> opening_store --> recovering
                      |                 | fail                                              |
                      | held            v                                                   v
                      v              (exit)                                         starting_plugins
                   (exit)                                                                   |
                                                                                            v
                                                     listening --port in use--> (exit)      |
                                                         ^----------------------------------+
                                                         |
                                                         v
                       running --SIGTERM | SIGINT | server.stop | server.restart--> stopping --> stopped
```

A failure in any start-up step must stop the process with a non-zero exit and one line on standard error naming the step and the doctor check: `start-up failed at <step>: <reason>. Run: plexus doctor --check <check-id>`. `plexus start` then exits 8 and prints that line (API `cli.md` section 6). A failure after the lock is taken must stop any started plugins and delete the lock before exit.

| Step | Doctor check |
|---|---|
| `locking` | `lock` |
| `migrating` | `format_version` |
| `opening_store` | `store` |
| `listening` | `port` |
| any other | `server` |

`starting_plugins` never fails the start. A plugin that fails stays `failed` or `disabled` (plugins.md) and the server continues.

## Lock

`.plexus/server.lock` holds `{pid, host, started}`. The rules L1–L6 are in API `http.md` section 6.1: exclusive create; another host refuses; a dead pid on this host is stale; a live pid is a running server only if `/health` answers with that pid; `plexus start --break-lock` is the only way past another host's lock. A start that replaced a stale lock sets `crashed = true` for recovery.

`plexus start --break-lock` is a client command the user runs. Runtime permission files deny it to agent sessions.

## Start-up steps

| Step | Action |
|---|---|
| `migrating` | migrations.md. |
| `opening_store` | Open both git repositories; open `state.db` in WAL mode. |
| `recovering` | Steps R1–R7, always, whether or not `crashed`. Each is idempotent. |
| `starting_plugins` | Start every enabled plugin (plugin `README.md` section 3). Write runtime permission files and install skills if they changed (migrations.md, "Upgrade"). |
| `listening` | Bind `127.0.0.1:<server.port>` (7420). Write `.plexus/server.json` `{pid, port, version, api, format_version, started}` atomically. |
| `running` | Start the scheduler. Run R8. |

### Recovery steps

| Step | Action |
|---|---|
| R1 | Delete temporary files (`.*.plexus-tmp-*`) older than one hour in both folders. |
| R2 | Commit outside writes in each repository (zones.md); after a crash, message `plexus: recover uncommitted changes`. |
| R3 | Create `.plexus/agent.token` if missing; restore missing `.gitignore` lines in both repositories, replacing a `.gitignore` that is a symbolic link (data `operations.md` section 2). |
| R4 | Each action in `sending` becomes `failed` with `error {code: "interrupted", reason: "server stopped during send; result unknown"}`, and the drafter box gets a `notice` (actions.md). It is never resent without the user's Retry. |
| R5 | Each scheduler entry with `running_since` set is cleared and recorded `failed` with reason `interrupted`. |
| R6 | Render every event with `rendered = 0`, in `seq` order; rewrite every action snapshot that differs from its rows. |
| R7 | Mark `abandoned` every `running` run whose worker session is ended or absent; free every lease held by an ended session. |
| R8 | After plugins are ready: reconcile sessions with each host's `list` (runs-sessions.md), and run due wakes (mailbox.md). |

Each recovery step that changes something is its own command with its own commit.

## Shutdown

Triggers: SIGTERM, SIGINT, `server.stop` (effect user; the reply is sent before shutdown starts), `server.restart` (effect user; stops, then starts a new server process with the same arguments).

| Order | Action | Limit |
|---|---|---|
| 1 | Close the HTTP listener; `/health` answers 503 `stopping` until then. New requests fail at connect; clients report that the server is not running. | — |
| 2 | Stop the scheduler from starting entries. | — |
| 3 | Wait for in-flight commands, including any send in progress. | 35 s |
| 4 | Wait for running scheduler entries; then record them `failed` with reason `interrupted` and kill any headless run they started. | 10 s |
| 5 | Render outstanding events; commit. | — |
| 6 | Shut plugins down (plugin `README.md` section 3.9). | 12 s |
| 7 | Checkpoint the WAL and close SQLite. | — |
| 8 | Delete `server.json`, then the lock. Exit 0. | — |

A second SIGTERM or SIGINT during shutdown skips to step 7. Agent sessions are not released on shutdown; they keep running in their hosts, see the server as down, and keep their tokens.

## Acceptance scenarios

SRV-01. Given no lock file, when the server starts, then it creates the lock, writes `server.json` with `pid, port, version, api, format_version, started`, and `/health` answers.
SRV-02. Given a lock whose pid is a running Plexus server, when a second server starts, then it fails with "already running" and the first server's files are unchanged.
SRV-03. Given a lock whose pid is not alive on this host, when the server starts, then it replaces the lock and runs recovery.
SRV-04. Given a crash after a document write and before its SQLite commit, when the server starts, then the document change is committed with message `plexus: recover uncommitted changes`.
SRV-05. Given an action in `sending` and a killed server, when it starts, then the action is `failed` with code `interrupted`, the drafter box has a `notice`, and `send` is not called.
SRV-06. Given events with `rendered = 0` left by a crash, when the server starts, then each is rendered once and a second start renders nothing.
SRV-07. Given a plugin whose `describe` fails, when the server starts, then it reaches `running` and the plugin is not `ready`.
SRV-08. Given port 7420 in use, when the server starts, then it fails at `listening` naming check `port`, and the lock is deleted.
SRV-09. Given a running server with a command in flight, when SIGTERM arrives, then new connections are refused, the command completes, plugins are stopped, `server.json` and the lock are deleted, and the exit code is 0.
SRV-10. Given a scheduler entry running for longer than 10 s at shutdown, then it is recorded `failed` with reason `interrupted` and its child process is killed.
SRV-11. Given a temporary file from a crash, when the server starts, then it is deleted and the target file keeps its last complete content.
SRV-12. Given a missing `.plexus/agent.token`, when the server starts, then a new owner-only token exists.
SRV-13. Given a running run whose worker session is ended, when the server starts, then the run is `abandoned`.

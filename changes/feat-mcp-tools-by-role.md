---
section: changed
---

MCP: `tools/list` shows a session only the commands its role may call (a worker sees 62 of 69 tools, about 57 KB instead of 63 KB). A credential with no session, or one whose role cannot be found out, still sees every tool for its kind, because a session registered by the CLI sends no list-changed notice. The server sends `notifications/tools/list_changed` after `session.register`.

---
section: changed
---

MCP: `tools/list` shows a session only the commands its role may call (a worker sees 61 of 69 tools, about 56 KB instead of 63 KB), and a credential with no session sees the read commands and `session.register`. The server sends `notifications/tools/list_changed` after `session.register`.

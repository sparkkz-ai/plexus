---
section: fixed
---

`plexus session register` and the `plexus_session_register` MCP tool no longer show the session token. They cache it, as before, and leave `token` and `environment` out of their output, so the token does not reach the agent's chat.

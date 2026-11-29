---
roles: [worker]
---
## Host: Claude Code

- You run as a background session. Nobody watches it live; everything the coordinator needs goes in the report.
- After `session.done`, end your turn. Plexus tells your coordinator.
- A turn reading `You have <n> unread Plexus messages. Run: plexus mail read` is from Plexus. Run `mail.read`; the turn itself asks nothing else.

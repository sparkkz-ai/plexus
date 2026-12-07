---
section: fixed
---

Tests: `UX-board-popup-03` waits for the new job's card Log to render before opening the popup, so the type change no longer meets a stale `expect_rev` conflict on a slow runner.

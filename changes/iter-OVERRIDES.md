---
section: changed
---

**Your own version of a built-in skill or role** is now a whole file: `custom/skills/<name>/SKILL.md` or `custom/roles/<role>.md`. Overlays, which patched single sections, are gone, for packages too; `plexus doctor` warns when `custom/overlays` still has files. When the built-in version changes after you wrote yours, the doctor and Settings > Config files say so, show the new built-in text, and let you keep yours. A version of the `send` skill must keep its Approval section unchanged, or the built-in one is used.

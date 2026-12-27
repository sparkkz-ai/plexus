---
section: added
---
- **Config changes:** agents edit a private copy of the config folder (`config.edit`) and propose the result, so they can change any setting in `plexus.yaml` and delete skills, fragments and other custom files. A file that changed since the copy is refused instead of overwritten. After an apply, Plexus says what still needs a restart.

---
section: changed
---

Packages install from a folder or a git address (`plexus package add https://git.example.com/me/pack.git#v1`), no longer by npm name. `requires:` in a package's manifest is no longer needed or checked, and the contract kit runs from a clone of the Plexus repository instead of from npm.

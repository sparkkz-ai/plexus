---
section: added
---

`plexus.yaml` key `send_policy.<outlet>.auto_when` (protected tier): rules that send a matching action as `auto` at submit, by `action`, target-field globs (`*`, `**`, `?`), `jobs` globs and an optional `until` instant. The approval records the rule as `approval.rule`; the dashboard shows "Sent without approval (auto: <rule>)". `policy.set` takes `auto_when` and `policy.show` lists the rules. Rules only loosen and are read at submit only. Without `auto_when`, nothing changes.

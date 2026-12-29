---
section: fixed
---

`plexus outbox draft` and `plexus outbox edit` send `--content` exactly as written for actions with text content. Text that looks like JSON, such as `412` or `{"a":1}`, was turned into a number or object and refused, and a quoted string lost its quotes.

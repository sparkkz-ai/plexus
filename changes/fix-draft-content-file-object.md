---
section: fixed
---

`plexus outbox draft` and `plexus outbox edit` accept `--content-file` with a JSON file for actions whose content is an object, such as GitHub's `issue.create`. Text content is still sent as written, also when it is valid JSON.

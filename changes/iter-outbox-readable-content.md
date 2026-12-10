---
section: fixed
---

Jira: a comment or description string that holds an ADF document (`{"type": "doc", ...}`) is sent as that document instead of as literal JSON text, and is checked as a document. The Jira preview gains `text`, the comment or description as it will read once sent, as Markdown, plus the current and target status of a transition and both issues of a link; the approval view shows the preview's title, the issue linked by its key and title, and renders `text` in place of the stored content (Exact still shows the stored content).

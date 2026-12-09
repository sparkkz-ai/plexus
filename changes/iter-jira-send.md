---
section: added
---

Jira: the outbox actions `comment.add`, `issue.transition`, `issue.edit` and `issue.create` now send, and `issue.link` links two issues. `issue.create` and `issue.edit` take a summary, description, labels, assignee and custom fields by id; comments and descriptions are Markdown or ADF, and Markdown is converted to ADF on Jira Cloud. `issue.edit` now takes the fields to set as its content instead of one `field` in the target.

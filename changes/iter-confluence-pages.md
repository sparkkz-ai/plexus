---
section: added
---

`integration-confluence`: the outbox actions `page.create` and `page.update` for Confluence Cloud. The page body is Markdown, converted to ADF (tables included) and written with the v2 API; labels are added after the page is written. The approval card shows the space, the parent page linked, the title (for an update the current title and version) and the page text as Markdown. It uses the `tracker_token` secret of `integration-jira` and is off until listed under `plugins:`.

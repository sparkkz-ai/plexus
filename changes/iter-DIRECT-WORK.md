---
section: changed
---

**Direct work.** Agents now push their own feature branches, open and update their own pull requests and rerun CI themselves with `git` and `gh`, without an approval. Merges, comments, reviews, Jira, Slack and Confluence still ask. Each action has a mode, `ask`, `auto`, `direct` or `deny`, set in Settings > Send policy for every project or for one. To keep approving pushes, set `push` to `ask`. Turn on branch protection for your default branches: Plexus cannot reliably stop a push to one, and `plexus doctor` warns where it is missing.

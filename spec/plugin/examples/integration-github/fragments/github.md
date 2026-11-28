## GitHub

- Name a pull request as `owner/repo#number`.
- To publish a branch, draft the action `github push` with `{repo, branch, worktree}`; validation adds `head`, the commit the approval covers. Commit first: later commits are not pushed under that approval. Do not run `git push`; the server pushes after approval.
- To open a pull request, draft `github pr.create` with `{repo, head, base}`. The first line of the content is `# <title>`.

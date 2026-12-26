---
job: node22
integration: github
action: pr.create
target: {repo: example-org/app, head: feature/node22, base: main}
summary: Open the PR for the Node 22 upgrade
state: sent
policy: ask
content_sha256: c0551228c2e5d9d29185dad57a89361b6578314760ee4064663710fad13468b3
drafted_by: session:01JQ8M2Z7VK3R9TX5B2N4H6CDE
created: 2027-03-03T10:38:02+00:00
submitted: 2027-03-03T10:39:40+00:00
sent: 2027-03-03T10:45:13+00:00
approval:
  by: user
  via: tray
  at: 2027-03-03T10:45:12+00:00
  content_sha256: c0551228c2e5d9d29185dad57a89361b6578314760ee4064663710fad13468b3
result: {url: https://github.com/example-org/app/pull/413}
error: null
attempts: 1
log:
  - {at: 2027-03-03T10:38:02+00:00, to: draft, actor: session:01JQ8M2Z7VK3R9TX5B2N4H6CDE}
  - at: 2027-03-03T10:39:40+00:00
    from: draft
    to: submitted
    actor: session:01JQ8M2Z7VK3R9TX5B2N4H6CDE
  - {at: 2027-03-03T10:45:12+00:00, from: submitted, to: sending, actor: user}
  - {at: 2027-03-03T10:45:13+00:00, from: sending, to: sent, actor: server}
---
```json
{
  "body": "Upgrades the build and CI images to Node 22.\n\nKeeps Node 20 in the CI matrix for one more release.\n",
  "draft": false,
  "title": "Upgrade the build to Node 22"
}
```

# Governance

Plexus is a single-maintainer project.

## Maintainers

| Name | GitHub | Role |
|---|---|---|
| Stuart Parkinson | [@sparkkz-makes](https://github.com/sparkkz-makes) | Maintainer and code owner |

The maintainer owns every path in the repository (see [`.github/CODEOWNERS`](.github/CODEOWNERS)), merges pull requests, publishes releases, and enforces the [Code of Conduct](CODE_OF_CONDUCT.md). Contact the maintainer through their GitHub profile.

## How decisions are made

- **The maintainer decides.** Anyone may propose a change in an issue or pull request; the maintainer accepts or declines it and says why.
- **Code changes** follow the item workflow in [CONTRIBUTING.md](CONTRIBUTING.md): one item, one pull request on `item/<id>-<slug>`, squash-merged when the required checks pass. The reviewer's verdict is recorded in the pull request body.
- **Specification changes.** The specification under [`spec/`](spec/README.md) is read-only to item work (plan decision PD1). A change to it goes only through a spec change request: a pull request on a `spec/SCR-<nnn>-<slug>` branch, reviewed and approved by a person, after which `npm run check:spec` must pass. The process is in [`spec/plan/execution.md`](spec/plan/execution.md) section 4.6.
- **Plan changes** go through a pull request on a `plan/<slug>` branch approved by a person.
- **Security reports** are handled privately as described in [SECURITY.md](SECURITY.md).

## Changes to this document

Changes to governance are made by pull request and decided by the maintainer.

# Releasing Plexus

For the owner. A release publishes three npm packages from one workflow, `.github/workflows/release.yml`, with npm trusted publishing (OIDC): no npm token is stored anywhere, and each package gets a provenance statement.

Packages, in publish order (the main package depends on the SDK, so the SDK goes first):

1. `plexus-plugin-sdk`
2. `plexus-plugin-testkit`
3. `@sparkkz-ai/plexus`

The tray (`@sparkkz-ai/plexus-tray`) is private and is not published to npm. Tray builds are attached to the Release later (item TR-4b). macOS notarisation and Windows signing are not part of this release.

## One-time setup

1. Own the `@sparkkz-ai` scope on npmjs.com and turn on 2FA for the account.
2. For each of the three packages, configure a trusted publisher on npmjs.com: repository `sparkkz-ai/plexus`, workflow filename `release.yml`. Check the npm docs for trusted publishing for the exact steps.

Uncertain, check before relying on it:

- Whether npm lets you configure a trusted publisher before a package has ever been published. If it does not, publish a placeholder version of that package once by hand first.
- npm docs say a new trusted publisher configuration must complete its first successful publish within 2 days. Configure it right before the first release.

## Cut a release

1. Pick the version, for example `0.1.1`. Set `version` to it in the `package.json` of all three packages, and set the SDK dependency in `packages/plexus/package.json` to the same version.
2. Move the Unreleased entries in `CHANGELOG.md` under a new `## [0.1.1]` heading.
3. Run `node scripts/check-release-version.mjs v0.1.1`. It must print nothing and exit 0.
4. Open a pull request, get CI green and merge it.
5. Dry run: in GitHub, Actions, Release, Run workflow on `main` with `dry_run` left on. All three `npm publish --dry-run` steps must pass. Nothing is published.
6. Tag the merge commit and push the tag: `git tag v0.1.1` then `git push origin v0.1.1`. A tag with a `-` in it, such as `v0.2.0-rc.1`, becomes a pre-release.
7. Watch the Release workflow. It checks the versions, publishes the three packages with `--access public --provenance`, then runs `gh release create --generate-notes`.
8. Check the three packages on npmjs.com show the provenance badge, and that the GitHub Release exists.

If the workflow fails after the SDK was published, fix the cause and bump to the next version; npm does not allow republishing a version.

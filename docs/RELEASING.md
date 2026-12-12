# Releasing

camis releases two things, each tagged on `master`:

| Product | Version rule | Tag | Changelog |
| --- | --- | --- | --- |
| camis (root and every `packages/*`, `apps/*`) | one shared version, major 0 | `vX.Y.Z` | [`CHANGELOG.md`](../CHANGELOG.md) |
| strapi-plugin-camis | major = Strapi's major (its `@strapi/strapi` peer) | `strapi-plugin-camis@X.Y.Z` | [`integrations/strapi-plugin-camis/CHANGELOG.md`](../integrations/strapi-plugin-camis/CHANGELOG.md) |

camis stays at major 0 until a 1.0 is decided: a minor may break things, a patch does not. The
plugin's minor and patch are its own; a Strapi 6 port is strapi-plugin-camis 6.0.0.
`pnpm release check` (run by CI) refuses anything else.

## Cutting a release

1. Move the `## [Unreleased]` notes under a new `## [X.Y.Z] - YYYY-MM-DD` heading.
2. Set the version:

   ```sh
   pnpm release version camis 0.2.0                  # every workspace manifest
   pnpm release version strapi-plugin-camis 5.1.0    # the plugin and its package-lock
   ```

3. Commit through a pull request and merge it.
4. Tag the merge commit and push the tag:

   ```sh
   git tag v0.2.0 && git push origin v0.2.0
   git tag strapi-plugin-camis@5.1.0 && git push origin strapi-plugin-camis@5.1.0
   ```

`.github/workflows/release.yml` then checks that the tag names the manifests' version, runs the
tests, and creates the GitHub release with the changelog section as its notes. A version with a
`-` (`0.2.0-beta.1`) is marked a pre-release. For the plugin it also attaches the `npm pack`
tarball and, when the repository has an `NPM_TOKEN` secret, publishes it to npm (`latest`, or
`next` for a pre-release). Without the secret nothing is published.

`pnpm release notes <tag>` prints the notes a tag will carry.

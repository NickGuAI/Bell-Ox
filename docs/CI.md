# Checks and releases

```text
Pull request / main push → install lockfile → lint → types → tests → build → install tarball
Pull request            → release dry run → tarball + SHA-256 checksums
Version tag / manual    → same preparation → GitHub release → npm (when token is set)
```

The current `bellox` package is a pre-release skeleton. It implements only
`--help` and `--version`; there are no application commands yet. The private root
package manages workspaces under `packages/*` and is never published.

## Local checks

Use a maintained Node.js release and its bundled npm. Development tooling needs
Node 20.19+, Node 22.13+, or Node 24+; the packaged CLI keeps its Node 20 runtime
floor. Start from a fresh clone:

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm run build
npm run pack:check
```

| Root command | What it proves |
| --- | --- |
| `npm run lint` | JavaScript and TypeScript follow the shared ESLint rules. |
| `npm run typecheck` | TypeScript checks each workspace without emitting files. |
| `npm test` | Offline tests check observable behavior using local fixtures and subprocesses. |
| `npm run build` | Every workspace builds its distributable files. |
| `npm run pack:check` | Each workspace checks its package. For `bellox`, npm packs a tarball, installs it into a clean temporary global prefix, and executes the installed `bellox --version`. |

Every workspace must define all five scripts. Root scripts use npm's workspace
runner and deliberately fail if a workspace omits a check. Add dependencies and
their lockfile entries when adding a workspace. npm runs workspaces in their
declared order; packages that depend on another workspace's build must arrange
that order explicitly. Tests must remain offline and must not need user accounts
or provider sessions.

## CI matrix

Each pull request and push to `main` runs the checks on `ubuntu-latest`,
`macos-latest`, and `windows-latest`, using the latest patch of each listed Node
major. The lockfile fixes package dependencies; action references use full commit
SHAs. CI has read-only repository permissions.

| Node | Reason |
| --- | --- |
| 20 | Existing runtime compatibility floor; tested for compatibility only. |
| 22 | Maintained LTS line above the floor. |
| 24 | Maintained LTS line and the release build environment. |
| 26 | Current LTS line and a required target installation environment. |

Node 20 is end-of-life. Use a maintained LTS line for development and deployment;
the Node 20 matrix entry does not imply upstream security support. See the
[Node.js release schedule](https://github.com/nodejs/Release#release-schedule).

## Maintainer setup

1. Require pull requests for `main` and require the CI checks listed below in a
   branch protection rule or ruleset. Keep the checks required as new workspaces
   arrive. Repository settings are configured separately from this change.
2. To enable npm publishing, add a repository Actions secret named `NPM_TOKEN`.
   Use a granular token with publish access to the unscoped `bellox` package and
   bypass 2FA enabled for noninteractive publishing. Confirm that the
   publishing account controls that package name. Keep the token current.
3. Leave `NPM_TOKEN` unset to produce GitHub release assets only. The workflow
   explicitly reports the skipped npm publication in its job summary.

| Required check | Covers |
| --- | --- |
| `CI required` | All 12 OS/Node combinations and the pinned actionlint workflow linter. The aggregate fails if any dependency fails or is skipped. |
| `Release preparation` | The release workflow's validation, checks, tarball, checksum verification and artifact upload, without publication. |

Select these names after their first completed run. CI does not use path filters,
so documentation-only pull requests also report the required checks.

Publishing uses a GitHub-hosted runner, a job-scoped OIDC permission, and
`npm publish --provenance --access public`. The package's repository metadata
must continue to match this public repository. See npm's
[provenance guide](https://docs.npmjs.com/generating-provenance-statements/) and
[public package publishing guide](https://docs.npmjs.com/creating-and-publishing-unscoped-public-packages/).

## Cut a release

Release only after the intended product behavior and installation have been
reviewed. A green skeleton build is not a completed product release.

1. Change `packages/bellox/package.json` to the intended version, update the
   lockfile, and merge the version change through a green, reviewed pull request.
2. Tag that reviewed commit with `v` followed by the exact package version, then
   push the tag. For example, package version `0.1.0-next.1` requires tag
   `v0.1.0-next.1`. Pushing the tag starts publication.
3. Alternatively, run the **Release** workflow manually. A dry run can use a
   branch or a matching version tag. To publish, select the existing matching
   version tag and disable `dry_run`. A branch cannot be published through manual
   dispatch. Manual dispatch becomes available after the workflow is on `main`.
4. Check the GitHub release assets and npm publication result. Install the exact
   released version in a clean environment before announcing it.

The pipeline checks the tag against the package version, runs the checks, builds
and packs `bellox`, and computes a SHA-256 checksum. It publishes the same tarball
to GitHub and npm. Pre-release versions use npm's `next` tag and GitHub's
pre-release flag; stable versions use `latest`.

On pull requests, the Release workflow exercises preparation and artifact creation
without creating a Git tag, GitHub release, or npm publication. Manual dry runs
also stop before those external effects. No npm secret is needed for these checks.

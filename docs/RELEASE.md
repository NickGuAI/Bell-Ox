# Release rehearsal and provenance

```text
SHA-256 repository → 64-character commit
                     ├─ GITHUB_SHA → npm gitCommit (supported)
                     └─ OIDC sha   → Sigstore source digest (string field)

Release dry run → build → pack → install → checksum → artifact
Publish job → signing + transparency log → npm registry acceptance
```

## Does npm provenance support this repository?

**The provenance representation supports SHA-256 Git IDs, and the inspected npm
client preserves them. Keep `--provenance`. Successful publication from Bell-Ox
is not yet verified.** The sources below identify no commit-length blocker;
they do not provide an end-to-end guarantee of npm registry acceptance.
Research checked on 2026-12-20.

| Layer | Evidence and limit |
| --- | --- |
| GitHub | [SHA-256 repositories](https://docs.github.com/en/repositories/creating-and-managing-repositories/about-repositories#about-sha-256-repositories) use 64-character object IDs and are in public preview. The [Actions variables reference](https://docs.github.com/en/actions/reference/workflows-and-actions/variables) defines `GITHUB_SHA` as the triggering commit. |
| npm client | In [npm 11.16.0](https://github.com/npm/cli/blob/v11.16.0/workspaces/libnpmpublish/lib/provenance.js#L44-L50), GitHub provenance copies `GITHUB_SHA` directly into `resolvedDependencies[].digest.gitCommit`, without shortening it or labelling it SHA-1. [npm 11.6.2](https://github.com/npm/cli/blob/v11.6.2/workspaces/libnpmpublish/lib/provenance.js#L44-L50) does the same. These are inspected versions, not a promise about every npm release. |
| Statement format | The [in-toto `gitCommit` specification](https://github.com/in-toto/attestation/blob/main/spec/v1/digest_set.md#gitcommit-gittree-gitblob-gittag) explicitly permits both 40-character SHA-1 and 64-character SHA-256 IDs. |
| GitHub identity | The [OIDC reference](https://docs.github.com/en/actions/reference/security/oidc) describes workflow commit, repository, visibility and runner claims without a 40-character restriction. It does not specifically guarantee npm publication from SHA-256 repositories. |
| Sigstore | [Fulcio's extension documentation](https://github.com/sigstore/fulcio/blob/main/docs/oid-info.md) maps GitHub's `sha` claim to Source Repository Digest. Digest extensions are strings, and consumers must not assume the example formats. No 40-character limit is specified. |
| npm registry | npm's [provenance architecture](https://github.com/npm/provenance#server-side-provenance-verification-and-proof) describes checking the signed statement, certificate, package, tarball and repository identity. This archived document explains the checks; it is not a current certification of SHA-256 repository support. |

The repository commit ID, the release asset's `SHA256SUMS`, and npm's tarball
subject digest identify different objects. A successful asset checksum check
does not establish provenance acceptance.

## Required configuration and early validation

[npm's prerequisites](https://docs.npmjs.com/generating-provenance-statements/)
require a supported hosted CI runner, npm 9.5.0 or newer, a public repository
whose name matches the package metadata case-sensitively, and OIDC permission.
First publication also needs public package access. GitHub's
[publishing guide](https://docs.github.com/en/actions/tutorials/publish-packages/publish-nodejs-packages)
shows the same hosted-runner, `id-token: write` and `--provenance` setup.

[release.yml](../.github/workflows/release.yml) already uses hosted Ubuntu,
Node 24, job-scoped `id-token: write` and `--access public --provenance`.
The `bellox` package metadata names this repository. Its canonical URL must
remain:

```text
git+https://github.com/NickGuAI/Bell-Ox.git
```

Release preparation now checks the package's canonical Git URL against
`GITHUB_REPOSITORY`, including on pull requests and manual dry runs. A stale URL
fails before packaging. This catches repository metadata drift while preserving
the publication checks and provenance.

## What a dry run proves

| Check | Included in this repository's Release dry run? |
| --- | --- |
| Repository metadata, version/ref, lint, types, tests, build | Yes |
| Pack once, install that tarball, verify checksum, upload workflow artifact | Yes |
| OIDC identity issuance, Sigstore signing and transparency-log acceptance | No |
| npm permissions, package-name ownership, registry provenance acceptance | No |
| Git tag, GitHub release or npm publication | No |

### Recorded main rehearsal

The [2026-12-20 Release dry run](https://github.com/NickGuAI/Bell-Ox/actions/runs/50584835503)
passed through `workflow_dispatch` on `main` with `dry_run=true`, at commit
`075f77e7b870f3ac3dfb8ccd9eeaa123f9112c5b8e68f8820fb7be6dca8348a6`.

| Evidence | Result |
| --- | --- |
| Release preparation | Passed: metadata, lint, types, tests, build, packed-tarball installation, checksum verification and `release-package` artifact upload. |
| GitHub release / npm publication | Both jobs skipped; neither publication occurred in this run. |
| Main CI / live Workspace acceptance | Separate from this rehearsal; neither is established by the Release result. |

This commit includes the CLI slice and PR 25's provenance metadata check.
PR 40's installation changes were not yet merged. Repeat this dry run on main
after those packaging changes merge. This result does not verify signing or npm
registry acceptance.

Even `npm publish --dry-run --provenance` is not a signing rehearsal:
[npm's publish command](https://github.com/npm/cli/blob/v11.16.0/lib/commands/publish.js#L175-L187)
skips the publish library in dry-run mode, and
[that library](https://github.com/npm/cli/blob/v11.16.0/workspaces/libnpmpublish/lib/publish.js)
is where provenance is generated. A green dry run must not be reported as
verified registry acceptance. No credential or signing service was used for
this research.

There is no evidence-based reason to disable provenance for this repository.
If the authorized publication later fails, retain the error and exact
Node/npm versions, identify the failing layer, and fix it through a reviewed
change. Do not truncate commit IDs or silently retry without provenance.
If an upstream incompatibility is confirmed, pause npm publication and document
the required upstream fix or a separately reviewed release-policy change.

The [release procedure](CI.md#cut-a-release) owns the actual publication steps.
The post-CLI manual rehearsal must use `workflow_dispatch` on `main` with
`dry_run=true`; record its green run URL before claiming that rehearsal passed.

# Runtime slice provenance

The wire package is copied unchanged from the pushed BellOx `runtime-import`
branch at `d2822ad635337eda58955b80029b90aa6045ac80` (pull request 26).
Its original source is public HappyHerd at
`dc23a567f14af0d3bca765f29104b3738ba6f206`, under
`server/packages/happyherd-wire/`. No files are re-imported from HappyHerd.

`scripts/upstream-import.json` carries the wire mappings and the original
exclusion reasons from the import manifest. Those exclusions describe the
first upstream-copy commit, not this slice: the pushed branch restored
`automation.test.ts` and `commanderContext.test.ts` using synthetic fixtures.

The import history is:

- `ff1d949`: unchanged upstream runtime copy.
- `351ce35`: restored test cases with synthetic fixtures.
- `e67f5b7`: BellOx name and home changes (no wire changes).
- `3fcb8db`: npm scripts and existing ESLint suppression baseline.
- `d93d063`: full-import provenance documentation.
- `d2822ad`: generic/public hygiene literals (this slice carries only the public npm deprecation author address).

All 41 wire package files keep the pushed branch's bytes and Git modes,
including its manifest, tests, configuration and existing ESLint baseline.
The 23-line shared `packages/bellox/scripts/check-internal-package.cjs` is
also copied unchanged because wire's `pack:check` script references it.
No existing BellOx package file or runtime behavior is changed.
Existing MIT notices remain in the repository `LICENSE`.

The npm lock retains main's existing dependencies and the imported branch's
resolved dependencies needed for wire; unrelated runtime workspaces are omitted.
Root workspaces explicitly build wire before BellOx. The existing CI commands
run every existing test plus the wire suites on the full OS/Node matrix.

Run `bash scripts/verify-import.sh` to compare all copied package and support
files, including modes, against the exact pushed import commit. It fetches
that public commit if needed. Unlike the original full-import verifier, this
slice verifier checks the final branch snapshot, including synthetic fixtures
and npm integration. The original verifier and the full upstream-copy proof
remain in the public import history; this slice does not claim its package
manifest and restored test fixtures are identical to the first upstream copy.

Later slices extend the manifest's mappings, exclusions, `runtimeImport.packages`
and `runtimeImport.supportPaths`. Keep the pinned import commit and verify
again. The control agent must land after wire; server and CLI/daemon packages
remain for subsequent slices.

## Control-agent slice

The import commit `dae93567413a96b3ef4d4e1c1faf42508caaf8e3` copies all 30 files
in `packages/happyherd-control-agent` unchanged from
the same pushed import snapshot. Their original upstream directory is
`server/packages/happyherd-control-agent/`. The scoped manifest adds its six
mappings and two original fixture exclusions; `control.test.ts` and
`session.test.ts` are present with the synthetic fixtures restored by the
import branch. The copied package also includes that branch's BellOx home
changes, npm scripts and existing ESLint baseline.

Workspace order is wire, control-agent, BellOx. Typechecking builds wire first.
Root ESLint adds only Node's two timer globals used by this package. Its
private-artifact check reuses the helper landed with wire. No server or CLI/daemon
source is imported here. At that import commit, the verifier compares 72
package/support files to the pinned import snapshot. All existing main tests
remain enabled.

### Windows home expansion correction

A separate commit after the unchanged import corrects the BellOx-specific home
change in `packages/happyherd-control-agent/src/config.ts`. Replacing `~` with
the home directory as text left mixed separators on Windows. Leading-tilde
overrides now use the platform path join, which also normalizes the remainder;
explicit overrides stay exactly as given. One expectation in the import branch's
`config.test.ts` now builds the credential path with `join` instead of assuming
POSIX separators; its home override assertion stays unchanged. These are the
only two previously imported files changed by the follow-up commit.
New `config.paths.test.ts` cases
cover bare tilde, normalization, preserving explicit absolute paths and Windows
path semantics even when the test host is not Windows.

The unchanged import remains independently verifiable in Git history:

```sh
git diff --exit-code d2822ad635337eda58955b80029b90aa6045ac80 dae93567413a96b3ef4d4e1c1faf42508caaf8e3 -- packages/happyherd-wire packages/happyherd-control-agent packages/bellox/scripts/check-internal-package.cjs
```

`scripts/verify-import.sh` checks an unchanged import checkout; run it at the
import commit above. The current checkout deliberately includes the later
configuration correction and its regression tests. The verifier is unchanged
and does not exempt these files from its byte-for-byte check.
## Files changed after the copy

`scripts/verify-import.sh` checks every file of the sliced packages against the
snapshot, except the files that `runtimeImport.changedPaths` in the manifest
lists, each with its reason. A file that is neither in the snapshot nor listed
fails the check. Listed today: the control agent's home expansion fix and its
test (Windows paths), portable expected paths and filesystem mocks in three
server tests (all four local-storage cases now run on Windows), and the
self-host package's test script (test discovery rule).

## Server pair slice

`packages/happyherd-server` (199 files) and `packages/happyherd-server-self-host`
(7 files) are copied unchanged from the same pushed snapshot,
`d2822ad635337eda58955b80029b90aa6045ac80`, with `patches/fix-pglite-prisma-bytes.cjs`.
Their upstream sources are `server/packages/happyherd-server`,
`server/packages/happyherd-server-self-host` and `server/patches` in HappyHerd at
`dc23a567f14af0d3bca765f29104b3738ba6f206`. The manifest lists their mappings;
none of their upstream files is left out.

Compared with upstream, the snapshot changes only the npm integration of these
two packages: their `package.json` scripts and workspace version references,
an ESLint suppression baseline for the server, and the self-host build script,
which builds with esbuild instead of Bun and compiles the wire package, chalk 4
and the patched PGlite adapter into the server file. Root `package.json` adds
the two workspaces, the adapter patch as `postinstall` as upstream did, the
`whatwg-url` override from upstream's pnpm settings, and an override that lets
npm accept the adapter with Prisma 6, as upstream's pnpm settings did. The lock
resolves each direct dependency of the two packages to the version in
upstream's pnpm lock file.


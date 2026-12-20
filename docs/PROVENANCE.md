# Runtime import provenance

```text
HappyHerd dc23a56 → manifest source/target mappings → wire + control agent + server + CLI
                 → unchanged blobs and modes      → verified directly
                 → BellOx adaptations/additions   → changedPaths with reasons
```

The durable source is public HappyHerd at
`dc23a567f14af0d3bca765f29104b3738ba6f206`, from
`https://github.com/NickGuAI/HappyHerd.git`. Verification does not require a
BellOx probe branch, snapshot commit, or pre-rewrite BellOx history.

| Source under HappyHerd | Destination | BellOx adaptations |
| --- | --- | --- |
| `server/packages/happyherd-wire/` | `packages/happyherd-wire/` | npm package scripts and versions, lint baseline, synthetic fixtures. |
| `server/packages/happyherd-control-agent/` | `packages/happyherd-control-agent/` | npm integration, BellOx home and platform path expansion, isolated test environment and synthetic fixtures. |
| `server/packages/happyherd-server/` | `packages/happyherd-server/` | npm integration and native-path tests for local file storage on every OS. |
| `server/packages/happyherd-server-self-host/` | `packages/happyherd-server-self-host/` | npm scripts and an esbuild-based Node server build instead of Bun. |
| `server/packages/happyherd-cli/` | `packages/bellox/` | BellOx name, executable, home, npm packaging, synthetic fixtures, and the platform test limits listed in CI.md. |
| `server/patches/fix-pglite-prisma-bytes.cjs` | `patches/fix-pglite-prisma-bytes.cjs` | Unchanged upstream adapter correction. |

Run `bash scripts/verify-import.sh`. It reads the source repository and commit
from `scripts/upstream-import.json`, fetching that HappyHerd commit only when
its object is absent. It expands every manifest mapping, compares Git blobs
and modes, and checks working bytes for every unchanged file. Missing or
unclassified tracked files fail verification. A listed changed file must exist
and have a reason. Omitted files must exist at the pin and remain absent locally.

`runtimeImport.changedPaths` records the earlier packages' BellOx adaptations
and their shared package-check helper. `cliImport.changedPaths` records CLI
adaptations, renamed/new files and the BellOx modules already on main.
`cliImport.omittedPaths` records the seven omitted or renamed CLI paths.
The older `excluded` list describes the initial copy, including private fixture
files subsequently restored with synthetic records; it does not waive the
final-tree verification. The isolated regression test in
`scripts/verify-import.test.mjs` runs with only a synthetic upstream commit and
checks rejection of changed working bytes, changed modes, unclassified files,
and missing declared additions.

The CLI slice has two commits. Commit 1 adds only 472 files whose Git blobs and
modes equal pinned HappyHerd through the mappings. Commit 2 holds every BellOx
adaptation, addition and integration change. The existing BellOx modules
(`src/artifacts`, `src/google`, `src/memory`, `src/resourceGuard`, `memory/`)
remain beside the imported runtime.

All 14 tool archives belong to commit 1: six ripgrep, six difftastic and two
HappyHerd macOS capability-helper archives. They come byte-for-byte from
`server/packages/happyherd-cli/tools/archives/` at the HappyHerd pin. The imported
`scripts/download-tools.sh` records the public BurntSushi/ripgrep and
Wilfred/difftastic release origins; `scripts/build-capability.sh` builds the
Darwin helper from the included native source. Archive bytes and original
builder metadata are retained; this import rebuilds no archive.

Licenses and notices remain: repository and package MIT licenses, ripgrep and
difftastic licenses, the Apache 2.0 copyright header in `src/utils/tmux.ts`, and
the server build's third-party notices. The Gemini sign-in client and tmux
utility remain byte-identical to pinned HappyHerd. The app, upstream native
installer, deployment/CI files and development environments are not imported.

Workspace order remains wire, control agent, server, self-host launcher, then
BellOx. npm applies the upstream PGlite adapter patch, and the local server
build compiles wire, chalk and the patched adapter into its Node artifact.
Known test limitations are in the single table in [CI.md](CI.md#known-gaps).

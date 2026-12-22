# Runtime import provenance

```text
HappyHerd dc23a56 → manifest source/target mappings → wire + control agent + server + CLI (imported)
                 → removedPaths                     → every upstream file below them: absent, kept out
                 → unchanged blobs and modes        → the few files left from the pin: verified directly
                 → OxBell adaptations/additions     → changedPaths with reasons
```

OxBell imported HappyHerd's runtime from public HappyHerd at
`dc23a567f14af0d3bca765f29104b3738ba6f206`, from
`https://github.com/NickGuAI/HappyHerd.git`, and has since removed it: the
native default path replaced it ([RUNTIME-REUSE.md](RUNTIME-REUSE.md)).
Verification does not require a OxBell probe branch, snapshot commit, or
pre-rewrite OxBell history.

| Source under HappyHerd | Destination | Now |
| --- | --- | --- |
| `server/packages/happyherd-wire/` | `packages/happyherd-wire/` | Removed. |
| `server/packages/happyherd-control-agent/` | `packages/happyherd-control-agent/` | Removed. |
| `server/packages/happyherd-server/` | `packages/happyherd-server/` | Removed. |
| `server/packages/happyherd-server-self-host/` | `packages/happyherd-server-self-host/` | Removed. |
| `server/packages/happyherd-cli/` | `packages/oxbell/` | Removed except `.gitattributes`, `.gitignore`, `.npmignore` and `tsconfig.json` (unchanged) and `package.json`, `vitest.config.ts`, `src/test-setup.ts` and `src/testing/unit.setup.ts` (adapted). OxBell's own code sits beside them. |
| `server/patches/fix-pglite-prisma-bytes.cjs` | `patches/fix-pglite-prisma-bytes.cjs` | Removed with the server's database adapter. |

The observer in `packages/oxbell/memory/` came from the same pin, with a
Claude Code harness added. Its `upstream-import.json` retains the observer's
source mappings. The former reflector launcher and its tests are removed;
reflection now uses OxBell adaptations of cleanup and distillation skills,
with Python checkers. Distillation lists repeated rules in OldBlue’s candidates file for the owner’s
Hub Global Rules decision; it never edits seat memory, shared files or pages. These are classified as adaptations, not unchanged
files from the pin. The [memory README](../packages/oxbell/memory/README.md)
lists what ships.

## Verify

Run `bash scripts/verify-import.sh`. It reads the source repository and commit
from `scripts/upstream-import.json`, fetching that HappyHerd commit only when
its object is absent, and expands every manifest mapping.

| Upstream file is… | The check requires |
| --- | --- |
| at or below a `removedPaths` entry | that it is absent; it fails when such a file comes back |
| listed in `cliImport.omittedPaths` | that it is absent |
| listed in a `changedPaths` list | that it exists; its reason says why it differs |
| anything else | the same Git blob and mode as at the pin, in the index and the working tree |

Every tracked file under the mapped targets must be an upstream file or listed
in `changedPaths` with a reason, so a OxBell file may live below a removed path
only when it is listed there. A `removedPaths` or `omittedPaths` entry that
matches no pinned file fails, and so does a missing reason. The isolated
regression test in `scripts/verify-import.test.mjs` runs with only a synthetic
upstream commit and checks rejection of changed working bytes, changed modes,
unclassified files, missing declared additions, and removed files that come
back.

`runtimeImport` and `cliImport` keep the import's own records: the packages and
support paths it brought, OxBell's changed and added files that still exist,
and the nine CLI paths omitted or renamed at import. The older `excluded` list
describes the initial copy and does not waive the final-tree verification.

## History

The CLI slice arrived in two commits: one held only the 472 files whose Git
blobs and modes equalled pinned HappyHerd, the other every OxBell adaptation,
addition and integration change. It brought 14 tool archives (ripgrep,
difftastic and the macOS capability helper) byte for byte. OxBell's own modules
(`src/artifacts`, `src/google`, `src/memory`, `src/resourceGuard`, `memory/`)
lived beside the import. The removal kept those modules and OxBell's native
code, and took out the imported runtime, the four runtime workspaces, the tool
archives and the PGlite adapter patch.

## Licenses

The repository's `LICENSE` and the package's `packages/oxbell/LICENSE` remain:
MIT, covering OxBell and the HappyHerd code it was built from, including the
memory jobs it still ships. The ripgrep and difftastic licenses, the Apache 2.0
header of the tmux utility and the server build's third-party notices left with
the files they covered; the package ships none of those files.

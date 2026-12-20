# BellOx

```text
bellox             → start a Claude session; bellox codex, agy, grok, dsh or acp for other agents
bellox session     → create, send to, inspect and resume sessions and side chats
bellox daemon      → background service that starts and tracks sessions
bellox server      → local sync server, API only, data in ~/.bellox/server-data
bellox doctor      → configuration, sign-in and process diagnostics
bellox --help      → every command
```

The BellOx command line tool is HappyHerd's runtime, imported unchanged from
one pinned commit and then given its own name, executable and home folder.
[docs/PROVENANCE.md](https://github.com/NickGuAI/Bell-Ox/blob/main/docs/PROVENANCE.md)
says what was imported and how to verify it.

- **Home folder.** `~/.bellox`, or the folder in `BELLOX_HOME_DIR`. BellOx never
  reads, adopts or migrates `~/.happyherd` or older homes.
- **Service defaults.** Sign-in and sync default to `http://127.0.0.1:3005`.
  `bellox server` runs the sync server on this machine. An explicitly selected
  server or web authentication URL takes precedence; see
  [endpoint settings](../../docs/DATA.md#endpoint-defaults).
- **Pre-release.** Only install a published package when a release in the
  [BellOx repository](https://github.com/NickGuAI/Bell-Ox) links to it.

It requires Node.js 20 or later.

Once a release in this repository links its npm package, install with:

```sh
npm install --global bellox --foreground-scripts
```

Use `--foreground-scripts` from the first install. It makes npm share install
scripts' output with your terminal, including engine-download errors and the
recovery command. Without it, Windows npm can show only a debug-log path when
installation fails. See [npm's foreground-scripts setting](https://docs.npmjs.com/cli/v11/using-npm/config/#foreground-scripts).

The local server needs a native Prisma engine. Preparation retries three times;
if the engine remains unavailable, installation fails. Restore network/proxy
access to `binaries.prisma.sh` or your configured `PRISMA_ENGINES_MIRROR`, then
repeat your original install command with `--foreground-scripts`, keeping the
same version or tarball and any `--prefix` option. Do not rely on running
`bellox` to diagnose a failed install: npm may have removed its command.

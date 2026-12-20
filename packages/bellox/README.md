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

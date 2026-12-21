import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NativeError } from './store.js';

/** Static, portable content only: uploads sync to the user's Claude account. */
export const COWORK_PLUGIN_FILES: Readonly<Record<string, string>> = {
  '.claude-plugin/plugin.json': JSON.stringify({
    name: 'bellox', version: '1.0.0',
    description: 'Talk to OldBlue and your existing BellOx project managers.',
  }, null, 2),
  '.mcp.json': JSON.stringify({ mcpServers: {
    bellox: { command: 'bellox', args: ['cowork', 'serve'] },
  } }, null, 2),
  'commands/oldblue.md': `---
description: Talk to the saved OldBlue coordinator
argument-hint: <message>
---
Use bellox_send_oldblue to send the user's message to the existing OldBlue.
Message: $ARGUMENTS
Only send when the user has explicitly requested this message. Set consent=true
only for that request. If the message is absent, ask for it. Keep the host's tool
approval enabled. Report the returned reply as OldBlue's reply; do not impersonate
OldBlue or initialize a replacement session. Do not automatically retry a failed,
cancelled or uncertain send. Never fall back to shell commands or Claude Code.
`,
  'commands/pms.md': `---
description: List your live BellOx project managers
---
Call bellox_list_pms. Show the returned project IDs and PM names. Follow nextAfter
with another list call when more are requested. Always read the live roster; do
not cache identities in this plugin or invent PMs. Do not start any sessions.
`,
  'commands/pm.md': `---
description: Talk to an existing project manager in its original session
argument-hint: <project-id> <message>
---
Request: $ARGUMENTS
Read bellox_list_pms to resolve the requested PM's exact projectId. If the project
or message is ambiguous, ask before sending. Use bellox_send_pm with that projectId
and the user's message. Set consent=true only when the user explicitly requested
that send. Keep host approval enabled. Report the returned PM reply without
impersonating the PM. Never create a replacement, execute a shell fallback, or
retry automatically after a failed, cancelled or uncertain send.
`,
  'README.md': `# BellOx for Cowork

Cowork → local BellOx MCP → saved OldBlue / project manager conversation

Upload this ZIP as a custom plugin in Claude Desktop Customize → Plugins.
Review and accept the local server permission in the host. Preparing this file
does not install or enable it. Organization policy can prohibit local servers.

The host must have bellox on its executable PATH and access to the same local
BellOx home and existing provider sign-in used by setup. This package does not
install a CLI or copy any sign-in. It uses the runtime BELLOX_HOME_DIR, otherwise
the normal BellOx home. On another machine, it uses that machine's saved sessions.

Commands: /bellox:oldblue, /bellox:pms, /bellox:pm. The roster is read live.
Sending resumes the original saved provider session; the reply is returned to
Cowork. Messages and replies enter your Cowork conversation and the saved
provider conversation. The local server runs with your user permissions. Only
approve messages and local execution you intend. Disabling the plugin stops
new calls; a provider turn already accepted can still finish. Do not retry an
uncertain send without checking the original session.

This is a supported local-plugin bridge, not automatic Cowork project creation.
No private Claude app files, UI automation, remote connector, or Claude Code
plugin installation is used. Native host activation must be verified separately.

https://support.claude.com/en/articles/13837440-use-plugins-in-claude
https://code.claude.com/docs/en/plugins-reference
`,
};

// ZIP's required CRC-32 is an integrity field, not a security primitive.
function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Small stored ZIP, no platform zip binary or new dependency. Entries are static. */
function pluginZip(): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [path, text] of Object.entries(COWORK_PLUGIN_FILES)) {
    const name = Buffer.from(path);
    const data = Buffer.from(text);
    const crc = crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6); // UTF-8, stored (no compression)
    header.writeUInt16LE(33, 12); // 1980-01-01; deterministic, no host timestamp
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    local.push(header, name, data);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(33, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    offset += header.length + name.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

async function refuseLink(path: string): Promise<void> {
  try {
    if ((await lstat(path)).isSymbolicLink()) throw new NativeError('unsafe-path', 'Cowork output must not be a symbolic link.');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

/** Preparation only. The caller must report import/consent as pending, never configured. */
export async function prepareCoworkPlugin(home: string): Promise<{ path: string } | undefined> {
  const directory = join(home, 'cowork');
  await refuseLink(directory);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await refuseLink(directory);
  await chmod(directory, 0o700);
  const path = join(directory, 'bellox.plugin.zip');
  await refuseLink(path);
  const temporary = join(directory, `bellox.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, pluginZip(), { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
  }
  return { path };
}

/** Called by the early, stdout-clean `bellox cowork serve` CLI branch. */
export async function serveCowork(): Promise<void> {
  const { runCoworkServer } = await import('./coworkPluginServer.js');
  await runCoworkServer();
}

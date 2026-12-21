import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COWORK_PLUGIN_FILES, prepareCoworkPlugin } from './coworkPlugin.js';
import { COWORK_TOOLS, createCoworkToolHandler, MAX_COWORK_PROMPT_BYTES, MAX_COWORK_REPLY_BYTES } from './coworkPluginServer.js';
import { CoworkFrameLimit, MAX_COWORK_FRAME_BYTES } from './coworkPluginTransport.js';
import { NativeError, writeSession } from './store.js';

// Integration supplies the new sendOldBlue export; these tests never run providers.
vi.mock('./sessions.js', () => ({ sendOldBlue: vi.fn(), sendIndependent: vi.fn() }));

let root: string;
let home: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'bellox-cowork-')); home = join(root, 'home'); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });
async function save(projectId?: string) {
  await writeSession(home, { schemaVersion: 1, role: projectId === undefined ? 'oldblue' : 'pm', projectId: projectId ?? null,
    path: root, threadId: projectId === undefined ? 'oldblue-original' : `original-${projectId}`,
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' });
}
function decode(response: Awaited<ReturnType<ReturnType<typeof createCoworkToolHandler>>>) {
  const content = response.content[0];
  if (content.type !== 'text') throw new Error('Expected text');
  return JSON.parse(content.text);
}

// Read the ZIP central directory independently of its writer; unzip/host import
// remains an acceptance check for when the owner re-enables execution.
function zipEntries(zip: Buffer): Record<string, string> {
  const end = zip.length - 22;
  expect(zip.readUInt32LE(end)).toBe(0x06054b50);
  let offset = zip.readUInt32LE(end + 16);
  const entries: Record<string, string> = {};
  for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
    expect(zip.readUInt32LE(offset)).toBe(0x02014b50);
    const size = zip.readUInt32LE(offset + 24);
    const nameLength = zip.readUInt16LE(offset + 28);
    const extraLength = zip.readUInt16LE(offset + 30);
    const commentLength = zip.readUInt16LE(offset + 32);
    const local = zip.readUInt32LE(offset + 42);
    expect(zip.readUInt32LE(local)).toBe(0x04034b50);
    expect(zip.readUInt16LE(local + 8)).toBe(0);
    const name = zip.subarray(offset + 46, offset + 46 + nameLength).toString();
    const data = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    entries[name] = zip.subarray(data, data + size).toString();
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

describe('Cowork plugin preparation', () => {
  it('creates a portable import artifact with stable commands and a local stdio server', async () => {
    await save('sample');
    const prepared = await prepareCoworkPlugin(home);
    expect(prepared).toEqual({ path: join(home, 'cowork', 'bellox.plugin.zip') });
    const archive = await readFile(prepared!.path);
    const files = zipEntries(archive);
    expect(files).toEqual(COWORK_PLUGIN_FILES);
    expect(JSON.parse(files['.claude-plugin/plugin.json']).name).toBe('bellox');
    expect(JSON.parse(files['.mcp.json'])).toEqual({ mcpServers: { bellox: { command: 'bellox', args: ['cowork', 'serve'] } } });
    expect(files['commands/oldblue.md']).toContain('consent=true');
    expect(files['commands/pm.md']).toContain('bellox_list_pms');
    for (const privateValue of [root, 'original-sample', 'oldblue-original']) expect(archive.includes(Buffer.from(privateValue))).toBe(false);
    expect(Object.keys(prepared!)).toEqual(['path']); // no installed/configured claim
    expect(files['README.md']).toContain('does not install or enable');
  });

  it('does not snapshot a roster and produces the same artifact in a different home', async () => {
    const first = await prepareCoworkPlugin(home);
    await save('later-project');
    const second = await prepareCoworkPlugin(join(root, 'second-home'));
    expect(await readFile(first!.path)).toEqual(await readFile(second!.path));
  });

  it('refuses symbolic-link output directories and leaves their target unchanged', async () => {
    await mkdir(home);
    const target = join(root, 'elsewhere');
    await mkdir(target);
    await writeFile(join(target, 'kept'), 'keep');
    await symlink(target, join(home, 'cowork'));
    await expect(prepareCoworkPlugin(home)).rejects.toMatchObject({ code: 'unsafe-path' });
    expect(await readFile(join(target, 'kept'), 'utf8')).toBe('keep');
  });
});

describe('Cowork original session routing', () => {
  function fixture() {
    const oldblue = vi.fn(async () => ({ text: 'OldBlue reply' }));
    const pm = vi.fn(async () => ({ text: 'PM reply' }));
    return { oldblue, pm, call: createCoworkToolHandler(home, { oldblue, pm }) };
  }
  it('reads PMs added after the bridge starts and omits paths and native IDs', async () => {
    const { call } = fixture();
    expect(decode(await call('bellox_list_pms', {}))).toEqual({ oldblue: { name: 'OldBlue', ready: false }, pms: [] });
    await save(); await save('a'); await save('b');
    const first = decode(await call('bellox_list_pms', { limit: 1 }));
    expect(first).toEqual({ oldblue: { name: 'OldBlue', ready: true }, pms: [{ projectId: 'a', name: 'PM: a' }], nextAfter: 'a' });
    expect(decode(await call('bellox_list_pms', { after: first.nextAfter })).pms).toEqual([{ projectId: 'b', name: 'PM: b' }]);
  });

  it('calls only the exact role API with consent and preserves original records', async () => {
    await save(); await save('sample');
    const before = await readFile(join(home, 'native', 'pm-sample.json'), 'utf8');
    const { call, oldblue, pm } = fixture();
    expect(decode(await call('bellox_send_oldblue', { prompt: 'Continue', consent: true })).name).toBe('OldBlue');
    expect(oldblue).toHaveBeenCalledWith({ home, prompt: 'Continue' });
    const reply = decode(await call('bellox_send_pm', { projectId: 'sample', prompt: 'Continue project', consent: true }));
    expect(pm).toHaveBeenCalledWith({ home, projectId: 'sample', prompt: 'Continue project' });
    expect(reply).toEqual({ name: 'PM: sample', projectId: 'sample', text: 'PM reply', truncated: false });
    expect(await readFile(join(home, 'native', 'pm-sample.json'), 'utf8')).toBe(before);
  });

  it('refuses missing sessions, absent consent, traversal, extra authority and oversized messages', async () => {
    const { call, oldblue, pm } = fixture();
    expect(decode(await call('bellox_send_oldblue', { prompt: 'Hello', consent: true })).code).toBe('setup-required');
    await save(); await save('sample');
    for (const args of [
      { prompt: 'Hello' }, { prompt: 'Hello', consent: false },
      { prompt: '', consent: true }, { prompt: '\0', consent: true },
      { prompt: 'é'.repeat(MAX_COWORK_PROMPT_BYTES), consent: true },
      { prompt: 'Hello', consent: true, threadId: 'replacement' },
      { prompt: 'Hello', consent: true, home: 'elsewhere' },
    ]) expect((await call('bellox_send_oldblue', args)).isError).toBe(true);
    expect((await call('bellox_send_pm', { projectId: '../escape', prompt: 'Hello', consent: true })).isError).toBe(true);
    expect((await call('shell', { command: 'anything' })).isError).toBe(true);
    expect(oldblue).not.toHaveBeenCalled(); expect(pm).not.toHaveBeenCalled();
  });

  it('keeps a live send busy after cancellation and never retries it', async () => {
    await save();
    let release!: (value: { text: string }) => void;
    let dispatched!: () => void;
    const started = new Promise<void>(resolve => { dispatched = resolve; });
    const oldblue = vi.fn(() => new Promise<{ text: string }>(resolve => { release = resolve; dispatched(); }));
    const call = createCoworkToolHandler(home, { oldblue, pm: vi.fn() });
    const controller = new AbortController();
    const pending = call('bellox_send_oldblue', { prompt: 'Continue', consent: true }, controller.signal);
    // Wait for dispatch via an explicit signal, not provider execution or timers.
    await started;
    controller.abort();
    expect(decode(await call('bellox_send_oldblue', { prompt: 'Again', consent: true })).code).toBe('busy');
    release({ text: 'Finished original turn' }); await pending;
    expect(oldblue).toHaveBeenCalledTimes(1);
    expect(decode(await call('bellox_send_oldblue', { prompt: 'Again', consent: true }, controller.signal)).code).toBe('cancelled');
  });

  it('bounds replies and hides raw errors without retrying', async () => {
    await save();
    const oldblue = vi.fn().mockResolvedValueOnce({ text: 'x'.repeat(MAX_COWORK_REPLY_BYTES + 20) })
      .mockRejectedValueOnce(new NativeError('busy', 'private diagnostic path'));
    const call = createCoworkToolHandler(home, { oldblue, pm: vi.fn() });
    const reply = decode(await call('bellox_send_oldblue', { prompt: 'Continue', consent: true }));
    expect(reply.truncated).toBe(true); expect(reply.text.length).toBe(MAX_COWORK_REPLY_BYTES);
    const failed = await call('bellox_send_oldblue', { prompt: 'Continue', consent: true });
    expect(decode(failed).code).toBe('busy'); expect(JSON.stringify(failed)).not.toContain('private diagnostic');
    expect(oldblue).toHaveBeenCalledTimes(2);
    expect(COWORK_TOOLS.filter(tool => tool.name.includes('send')).every(tool => !tool.annotations.idempotentHint && !tool.annotations.readOnlyHint)).toBe(true);
  });
});

describe('bounded MCP framing', () => {
  it('passes complete frames split across chunks', async () => {
    const input = new CoworkFrameLimit();
    const output: Buffer[] = [];
    input.on('data', chunk => output.push(chunk));
    const ended = new Promise<void>(resolve => input.once('end', resolve));
    input.write('{"jsonrpc":'); input.end('"2.0"}\n{}\n');
    await ended;
    expect(Buffer.concat(output).toString()).toBe('{"jsonrpc":"2.0"}\n{}\n');
  });
  it('rejects an oversized frame spread across chunks before the SDK buffers more', async () => {
    const input = new CoworkFrameLimit(); input.resume();
    const failed = new Promise<Error>(resolve => input.once('error', resolve));
    input.write(Buffer.alloc(MAX_COWORK_FRAME_BYTES, 120)); input.end('x\n');
    expect((await failed).message).toBe('MCP frame too large.');
  });
  it('rejects an unterminated frame at EOF', async () => {
    const input = new CoworkFrameLimit(); input.resume();
    const failed = new Promise<Error>(resolve => input.once('error', resolve));
    input.end('{}');
    expect((await failed).message).toBe('Incomplete MCP frame.');
  });
});

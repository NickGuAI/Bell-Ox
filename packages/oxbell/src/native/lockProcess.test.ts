import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withNativeLock } from './lock.js';

// Node subprocesses only. No Python, shell, provider or external service.
describe.skipIf(!['linux', 'darwin'].includes(process.platform))('lock process death and competing reapers', () => {
  let home: string, file: string;
  const children = new Set<ChildProcess>();
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'oxbell-lock-process-'));
    file = join(home, 'operation.lock');
  });
  afterEach(async () => {
    await Promise.all([...children].map(async child => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const closed = once(child, 'close');
      child.kill('SIGKILL');
      await closed;
    }));
    children.clear();
    await rm(home, { recursive: true, force: true });
  });

  function contender() {
    const program = `
      import { withNativeLock } from ${JSON.stringify(new URL('./lock.ts', import.meta.url).href)};
      try {
        await withNativeLock(${JSON.stringify(file)}, {}, async () => {
          process.stdout.write('entered\\n');
          await new Promise(resolve => { process.stdin.once('end', resolve); process.stdin.resume(); });
        });
      } catch (error) { process.stdout.write(error.code + '\\n'); }
    `;
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', program], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    children.add(child);
    const first = new Promise<string>((resolve, reject) => {
      let output = '', errors = '';
      const timeout = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`lock contender timed out: ${errors}`)); }, 15000);
      child.stderr!.on('data', chunk => { errors += chunk.toString(); });
      child.on('error', error => { clearTimeout(timeout); reject(error); });
      child.on('close', () => { clearTimeout(timeout); if (!output.includes('\n')) reject(new Error(`lock contender exited: ${errors}`)); });
      child.stdout!.on('data', chunk => {
        output += chunk.toString();
        if (output.includes('\n')) { clearTimeout(timeout); resolve(output.split('\n')[0]!); }
      });
    });
    return { child, first };
  }

  it.each(['SIGKILL', 'SIGTERM'] as const)('recovers after %s without treating the stale pathname as ownership', async signal => {
    const owner = contender();
    expect(await owner.first).toBe('entered');
    const record = JSON.parse(await readFile(file, 'utf8'));
    expect(record).toMatchObject(process.platform === 'linux'
      ? { version: 3, guard: 'abstract-unix-v1' }
      : { version: 2, guard: 'loopback-v1' });
    const closed = once(owner.child, 'close');
    owner.child.kill(signal);
    await closed;
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(record);
    await expect(withNativeLock(file, {}, async () => 'recovered')).resolves.toBe('recovered');
  }, 20000);

  it('admits exactly one concurrent reaper and leaves its new lock intact', async () => {
    const owner = contender();
    expect(await owner.first).toBe('entered');
    const closed = once(owner.child, 'close');
    owner.child.kill('SIGKILL');
    await closed;
    const candidates = Array.from({ length: 4 }, () => contender());
    const outcomes = await Promise.all(candidates.map(candidate => candidate.first));
    expect(outcomes.filter(outcome => outcome === 'entered')).toHaveLength(1);
    expect(outcomes.filter(outcome => outcome === 'busy')).toHaveLength(3);
    const winner = candidates[outcomes.indexOf('entered')]!;
    expect(JSON.parse(await readFile(file, 'utf8')).pid).toBe(winner.child.pid);
    const released = once(winner.child, 'close');
    winner.child.stdin!.end();
    await released;
    await expect(withNativeLock(file, {}, async () => 1)).resolves.toBe(1);
  }, 20000);
});

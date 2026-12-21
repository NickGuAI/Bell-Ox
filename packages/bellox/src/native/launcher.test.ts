import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

let root: string;
let launcher: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'bellox-launcher-test-'));
  launcher = join(root, 'bin', 'bellox.mjs');
  await mkdir(join(root, 'bin'));
  await mkdir(join(root, 'dist', 'native'), { recursive: true });
  await writeFile(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  await copyFile(new URL('../../bin/bellox.mjs', import.meta.url), launcher);
  await writeFile(join(root, 'dist', 'native', 'command.js'), `
    export async function handleNativeSetup(args) {
      console.log(JSON.stringify({ setup: true, args }));
      return 0;
    }
    export async function handleIndependentCommand(args) {
      console.log(JSON.stringify({ native: true, args }));
      return 0;
    }
  `);
  await writeFile(join(root, 'dist', 'native', 'watch.js'), `export async function handleNativeWatch(args) { console.log(JSON.stringify({ watch: true, args })); return 0; }`);
  await writeFile(join(root, 'dist', 'native', 'workerCommand.js'), `
    export async function handleWorkerCommand(args) {
      console.log(JSON.stringify({ worker: true, args }));
      return args.includes('invalid') ? 2 : 0;
    }
  `);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('native launcher isolation', () => {
  for (const flags of [[], ['--no-warnings', '--no-deprecation']]) {
    const mode = flags.length ? 'with existing Node flags' : 'without Node flags';
    it(`never loads legacy code for independent setup or pm ${mode}`, async () => {
      await writeFile(join(root, 'dist', 'index.mjs'), 'throw new Error("LEGACY ENTRY MUST NOT LOAD");');
      for (const args of [['setup', '--independent', '--help'], ['pm', 'send', '--independent', '--help']]) {
        const result = spawnSync(process.execPath, [...flags, launcher, ...args], { encoding: 'utf8', timeout: 5000 });
        expect(result.status, result.stderr).toBe(0);
        expect(result.stderr).toBe('');
        expect(JSON.parse(result.stdout)).toEqual({ native: true, args });
      }
    });

    it(`routes plain setup and hub watch without legacy imports ${mode}`, async () => {
      await writeFile(join(root, 'dist', 'index.mjs'), 'throw new Error("LEGACY ENTRY MUST NOT LOAD");');
      for (const args of [['setup'], ['setup', '--help'], ['setup', '--json'], ['setup', '--account', 'owner@example.com'], ['setup', '--', '--independent'], ['setup', '--account', 'google-workspace'], ['setup', '--', '--server'], ['hub', 'watch', '--json']]) {
        const result = spawnSync(process.execPath, [...flags, launcher, ...args], { encoding: 'utf8', timeout: 5000 });
        expect(result.status, result.stderr).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual({ [args[0] === 'hub' ? 'watch' : 'setup']: true, args });
      }
    });

    it(`preserves other commands and literal arguments ${mode}`, async () => {
      await writeFile(join(root, 'dist', 'index.mjs'), 'console.log(JSON.stringify({ legacy: true, args: process.argv.slice(2) }));');
      for (const args of [
        ['archive', '--independent'],
        ['codex', '--', '--independent'],
        ['pm', 'send', '--', '--independent'],
        ['setup', 'google-workspace'],
        ['setup', '--json', 'google-workspace'],
        ['setup', '--link-account'],
        ['setup', '--all'],
        ['setup', 'github'],
        ['setup', '--tracker', 'github'],
        ['setup', '--server', 'http://example.invalid'],
        ['setup', '--recovery-file', 'recovery.json'],
        ['pm', 'send', '--project', 'example'],
        ['codex', '--', 'worker', 'start'],
      ]) {
        const result = spawnSync(process.execPath, [...flags, launcher, ...args], { encoding: 'utf8', timeout: 5000 });
        expect(result.status, result.stderr).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual({ legacy: true, args });
      }
    });

    it(`routes all worker actions and errors without loading either legacy or independent commands ${mode}`, async () => {
      await writeFile(join(root, 'dist', 'index.mjs'), 'throw new Error("LEGACY ENTRY MUST NOT LOAD");');
      await writeFile(join(root, 'dist', 'native', 'command.js'), 'throw new Error("INDEPENDENT ENTRY MUST NOT LOAD");');
      for (const args of [
        ['worker', '--help'],
        ['worker', 'start', '--via', 'happyherd', '--project', 'example', '--task', 'task-001', '--provider', 'codex', '--json'],
        ['worker', 'result', '--via', 'happyherd', '--project', 'example', '--task', 'task-001', '--json'],
        ['worker', 'accept', '--via', 'happyherd', '--project', 'example', '--task', 'task-001', '--json'],
        ['worker', 'start', '--via', 'codex', '--project', 'example', '--task', 'task-002', '--json'],
        ['worker', 'result', '--via', 'codex', '--project', 'example', '--task', 'task-002', '--json'],
        ['worker', 'accept', '--via', 'codex', '--project', 'example', '--task', 'task-002', '--json'],
        ['worker', 'invalid', '--json'],
      ]) {
        const result = spawnSync(process.execPath, [...flags, launcher, ...args], { encoding: 'utf8', timeout: 5000 });
        expect(result.status, result.stderr).toBe(args.includes('invalid') ? 2 : 0);
        expect(result.stderr).toBe('');
        expect(JSON.parse(result.stdout)).toEqual({ worker: true, args });
      }
    });
  }
});

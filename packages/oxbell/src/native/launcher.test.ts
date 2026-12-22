import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import ts from 'typescript';

// The public launcher and the built router (dist/native/cli.js, from global
// setup) run against stub command modules, so each route is observed without
// running setup, a provider or Google. getSetupRoute is the production code.
let root: string;
let launcher: string;
let setupRouteCode: string;
beforeAll(async () => {
  // Function.toString() retains Vitest's rewritten import references, which
  // cannot resolve in the plain Node child and silently hit the native fallback.
  const source = ts.createSourceFile('command.ts', await readFile(new URL('./command.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
  const route = source.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === 'getSetupRoute');
  if (!route) throw new Error('Missing production getSetupRoute function');
  setupRouteCode = ts.transpileModule(route.getText(source), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
});
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'oxbell-launcher-test-'));
  launcher = join(root, 'bin', 'oxbell.mjs');
  for (const folder of ['bin', 'dist/native', 'dist/commands', 'dist/memory', 'dist/artifacts']) await mkdir(join(root, folder), { recursive: true });
  await writeFile(join(root, 'package.json'), JSON.stringify({ type: 'module', version: '9.9.9-test' }));
  await copyFile(new URL('../../bin/oxbell.mjs', import.meta.url), launcher);
  await copyFile(new URL('../../dist/native/cli.js', import.meta.url), join(root, 'dist', 'native', 'cli.js'));
  await writeFile(join(root, 'dist', 'native', 'command.js'), `
    import { parseArgs } from 'node:util';
    ${setupRouteCode}
    export async function handleNativeSetup(args) {
      if (getSetupRoute(args) === 'retired') { console.error('Service setup options have been retired.'); return 2; }
      console.log(JSON.stringify({ setup: true, args }));
      return 0;
    }
    export async function handleIndependentCommand(args) {
      console.log(JSON.stringify({ native: true, args }));
      return 0;
    }
  `);
  await writeFile(join(root, 'dist', 'native', 'roleCommandsRouter.js'), `
    const owned = ['oldblue', 'worker', 'cowork', 'artifact', 'credentials', 'archive', 'backup', 'memory'];
    export async function handleStandaloneCommand(args) {
      if (!owned.includes(args[0]) && !(args[0] === 'hub' && args[1] === 'watch') && !(args[0] === 'pm' && args[1] !== 'create')) return undefined;
      console.log(JSON.stringify({ standalone: true, args }));
      return args.includes('invalid') ? 2 : 0;
    }
  `);
  for (const [name, handler] of [['access', 'handleAccessCommand'], ['hub', 'handleHubCommand'], ['drive', 'handleDriveCommand']]) {
    await writeFile(join(root, 'dist', 'commands', `${name}.js`),
      `export async function ${handler}(args) { console.log(JSON.stringify({ ${name}: true, args })); return 0; }`);
  }
  await writeFile(join(root, 'dist', 'memory', 'roster.js'), 'export async function listRoster(home) { return { commanders: [], globalAgentsPath: null, home }; }');
  await writeFile(join(root, 'dist', 'artifacts', 'record.js'), 'export function oxbellHome() { return "/fixture/home"; }');
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('native launcher', () => {
  for (const flags of [[], ['--no-warnings', '--no-deprecation']]) {
    const mode = flags.length ? 'with existing Node flags' : 'without Node flags';
    const oxbell = (args: string[]) => spawnSync(process.execPath, [...flags, launcher, ...args], { encoding: 'utf8', timeout: 5000 });

    it(`routes bare invocation to native setup ${mode}`, () => {
      const result = oxbell([]);
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ setup: true, args: ['setup'] });
    });

    it(`routes independent setup and pm send to the independent command ${mode}`, () => {
      for (const args of [['setup', '--independent', '--help'], ['pm', 'send', '--independent', '--help'], ['pm', 'send', '--project', 'example'], ['pm', 'send', '--', '--independent']]) {
        const result = oxbell(args);
        expect(result.status, result.stderr).toBe(0);
        expect(result.stderr).toBe('');
        expect(JSON.parse(result.stdout)).toEqual({ native: true, args });
      }
    });

    it(`routes plain setup with option values and literal arguments to native setup ${mode}`, () => {
      for (const args of [['setup'], ['setup', '--help'], ['setup', '--json'], ['setup', '--provider', 'claude'], ['setup', '--credentials', 'client.json'], ['setup', '--account', 'owner@example.com'], ['setup', '--', '--independent'], ['setup', '--account', 'google-workspace'], ['setup', '--account', '--legacy'], ['setup', '--account', '--independent'], ['setup', '--', '--server'], ['setup', '--', 'github']]) {
        const result = oxbell(args);
        expect(result.status, result.stderr).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual({ setup: true, args });
      }
    });

    it(`refuses the removed integration setups before any setup code runs ${mode}`, () => {
      for (const args of [['setup', 'google-workspace'], ['setup', '--json', 'google-workspace'], ['setup', '--all'], ['setup', 'github'], ['setup', 'ticktick'], ['setup', '--tracker', 'github'], ['setup', '--project', 'p', '--place', 'x']]) {
        const result = oxbell(args);
        expect(result.status, result.stderr).toBe(2);
        const message = args.includes('--json') ? JSON.parse(result.stdout).error : result.stderr;
        expect(message).toContain('were removed with the HappyHerd runtime');
        expect(message).toContain('Run oxbell setup');
        expect(result.stdout.includes('"setup":true')).toBe(false);
      }
    });

    it(`rejects retired setup and startup forms ${mode}`, () => {
      for (const args of [['setup', '--legacy'], ['setup', '--legacy', '--independent'], ['setup', '--server', 'http://example.invalid'], ['setup', '--link-account'], ['setup', '--recovery-file=recovery.json'], ['server'], ['--legacy'], ['--server=http://example.invalid']]) {
        const result = oxbell(args);
        expect(result.status, result.stderr).toBe(2);
        expect(result.stderr).toContain('retired');
        expect(result.stdout).toBe('');
      }
    });

    it(`routes saved roles, workers, the Hub check, Cowork and the data commands ${mode}`, () => {
      for (const args of [['oldblue', 'status'], ['pm', 'list', '--json'], ['worker', 'start', '--via', 'codex', '--project', 'example', '--task', 't1'], ['hub', 'watch', '--once'], ['cowork', 'serve'], ['artifact', 'list'], ['credentials', 'list'], ['archive', 'search', 'x'], ['backup', 'status'], ['memory', 'list']]) {
        const result = oxbell(args);
        expect(result.status, result.stderr).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual({ standalone: true, args });
      }
      expect(oxbell(['worker', 'invalid']).status).toBe(2);
      for (const args of [['drive', 'show'], ['hub', 'show', '--json'], ['access', 'sync']]) {
        const result = oxbell(args);
        expect(result.status, result.stderr).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual({ [args[0]]: true, args: args.slice(1) });
      }
    });

    it(`answers removed runtime commands with the unknown-command line ${mode}`, () => {
      for (const args of [['codex', '--', 'worker', 'start'], ['daemon', 'start'], ['session', 'list'], ['auth', 'login'], ['pm', 'create'], ['integration', 'list'], ['commander', 'guide']]) {
        const result = oxbell(args);
        expect(result.status, result.stderr).toBe(2);
        expect(result.stderr.trim()).toBe('Unknown command. Run oxbell --help for supported commands.');
        expect(result.stdout).toBe('');
      }
    });

    it(`prints the version and the hidden roster without loading other commands ${mode}`, () => {
      const version = oxbell(['--version']);
      expect(version.status, version.stderr).toBe(0);
      expect(version.stdout.trim()).toBe('oxbell version: 9.9.9-test');
      const roster = oxbell(['commander', 'list', '--json']);
      expect(roster.status, roster.stderr).toBe(0);
      expect(JSON.parse(roster.stdout)).toEqual({ commanders: [], globalAgentsPath: null, home: '/fixture/home' });
    });
  }
});

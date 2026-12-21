import { readFile, writeFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { rolePaths } from '../memory/roles.js';
import { PROJECT_MANAGER_INSTRUCTIONS } from '../agentContext/projectManager';
import { readProjectManager, readProjectManagers } from './records.js';
import type { ProjectManagerCommandIO } from './command';
import { cleanupFixtures, fixture, projectId, tabId } from './testing';

const route = vi.hoisted(() => ({
  io: undefined as ProjectManagerCommandIO | undefined,
  complete: undefined as ((code: number) => void) | undefined,
  fail: undefined as ((error: unknown) => void) | undefined,
  calls: [] as string[][],
  providerLaunch: vi.fn(),
}));

vi.mock('node:crypto', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:crypto')>(),
  randomUUID: () => ['00000000', '0000', '4000', '8000', '000000000000'].join('-'),
}));

// Keep the real handler, records, session lifecycle and Google command adapter.
// Only the account/daemon and gwscli boundaries come from the shared fixture.
vi.mock('./command', async (importOriginal) => {
  const original = await importOriginal<typeof import('./command')>();
  return { ...original, handleProjectManagerCommand: async (args: string[], io?: ProjectManagerCommandIO) => {
    route.calls.push(args);
    try {
      const code = await original.handleProjectManagerCommand(args, { ...io, ...route.io });
      route.complete?.(code);
      return code;
    } catch (error) {
      route.fail?.(error);
      throw error;
    }
  } };
});

// Observe completion while keeping the real reader of the newly seeded role.
vi.mock('../commands/commander', async (importOriginal) => {
  const original = await importOriginal<typeof import('../commands/commander')>();
  return { ...original, handleCommanderCommand: async (args: string[]) => {
    try {
      await original.handleCommanderCommand(args);
      route.complete?.(0);
    } catch (error) {
      route.fail?.(error);
      throw error;
    }
  } };
});

vi.mock('../claude/runClaude', () => ({ runClaude: (...args: unknown[]) => {
  route.providerLaunch(...args);
  route.fail?.(new Error('pm fell through to the default provider route'));
} }));
vi.mock('../commands/codexCommand', () => ({ handleCodexCommand: (...args: unknown[]) => {
  route.providerLaunch(...args);
  route.fail?.(new Error('pm fell through to the Codex provider route'));
} }));
vi.mock('../ui/auth', async (importOriginal) => ({
  ...await importOriginal<typeof import('../ui/auth')>(),
  authAndSetupMachineIfNeeded: async () => {
    const error = new Error('pm fell through to interactive account setup');
    route.providerLaunch('interactive-auth');
    route.fail?.(error);
    throw error;
  },
}));

const originalArgv = process.argv;
const originalExitCode = process.exitCode;

afterEach(async () => {
  process.argv = originalArgv;
  process.exitCode = originalExitCode;
  route.io = undefined;
  route.complete = undefined;
  route.fail = undefined;
  route.calls.length = 0;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  await cleanupFixtures();
});

describe('PM commands through the public CLI router', () => {
  it('registers the four implemented commands once in the command map', async () => {
    const registry = await readFile(new URL('../../../../docs/COMMANDS.md', import.meta.url), 'utf8');
    for (const action of ['list', 'create', 'show', 'remove']) {
      const rows = registry.split('\n').filter(line => line.startsWith(`| \`bellox pm ${action}\` |`));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toContain('registered');
    }
  });

  it('creates, lists, shows and removes a PM with the same record that Hub watch reads', async () => {
    const f = await fixture();
    vi.stubEnv('BELLOX_HOME_DIR', f.home);
    const run = async (args: string[], command = 'pm') => {
      const output: string[] = [];
      route.io = f.io;
      vi.spyOn(console, 'log').mockImplementation(text => output.push(String(text)));
      vi.spyOn(console, 'error').mockImplementation(text => output.push(String(text)));
      const finished = new Promise<number>((resolve, reject) => { route.complete = resolve; route.fail = reject; });
      process.argv = [process.execPath, 'fixture-bellox', command, ...args, '--json'];
      process.exitCode = undefined;
      vi.resetModules();
      await import('../index');
      const code = await finished;
      // Let the router assign the handler's returned exit code before restoring argv.
      await Promise.resolve();
      expect(process.exitCode ?? 0).toBe(code);
      expect(output).toHaveLength(1);
      return { code, receipt: JSON.parse(output[0]) as Record<string, unknown> };
    };

    expect(await run(['create', '--project', projectId, '--path', f.workspace]))
      .toMatchObject({ code: 0, receipt: { type: 'pm-created', created: true,
        projectManager: { id: projectId, sessionId: 'fixture-session', hubTabId: tabId, status: 'active' } } });
    expect(f.createLocalSession).toHaveBeenCalledExactlyOnceWith({
      directory: f.workspace, agent: 'codex', approvedNewDirectoryCreation: false,
      commanderId: projectId, isSuperSession: true,
    });
    expect(await run(['list'], 'commander')).toMatchObject({ code: 0, receipt: {
      commanders: [{ id: projectId, name: 'Fixture Project PM', workspace: f.workspace }],
    } });
    const roster = await readProjectManagers(f.home);
    expect(roster).toHaveLength(1);
    expect(await run(['list', '--legacy'])).toEqual({ code: 0, receipt: {
      schemaVersion: 1, type: 'pm-list', projectManagers: roster,
    } });

    const memory = rolePaths(f.home, projectId);
    const role = await readFile(memory.roleFile, 'utf8');
    expect(role).toContain(PROJECT_MANAGER_INSTRUCTIONS);
    expect(role).toContain('Your exact reply label is "Fixture-Project-PM-agent:".');
    await writeFile(memory.working, 'Retain the current Project decisions.\n');
    await writeFile(memory.longTerm, 'Retain the durable Project history.\n');
    expect(await run(['show', projectId, '--legacy'])).toMatchObject({ code: 0, receipt: {
      type: 'pm-show', projectManager: roster[0],
      session: { id: 'fixture-session', providerRunning: true },
      memory: { working: { text: 'Retain the current Project decisions.\n' },
        longTerm: { text: 'Retain the durable Project history.\n' } },
      lastTask: { seq: 7, text: 'Review this Project.' },
    } });

    expect(await run(['remove', projectId])).toMatchObject({ code: 0, receipt: {
      type: 'pm-removed', memoryKept: true, projectManager: { status: 'removed' },
    } });
    expect(f.lifecycle).toEqual(['close-workers', 'stop-provider']);
    expect(f.session()).toMatchObject({ active: false, metadata: { lifecycleState: 'archived' } });
    expect(await readProjectManagers(f.home)).toEqual([]);
    expect(await readProjectManager(f.home, projectId)).toMatchObject({ status: 'removed' });
    expect(await readFile(memory.working, 'utf8')).toBe('Retain the current Project decisions.\n');
    expect(await readFile(memory.longTerm, 'utf8')).toBe('Retain the durable Project history.\n');
    const google = await f.googleCalls();
    expect(google.filter(args => args[0] === 'docs' && args[1] === 'update_doc')).toHaveLength(2);
    expect(google.some(args => args.some(arg => arg.includes('Archived ')))).toBe(true);
    expect(route.calls.map(args => args[0])).toEqual(['create', 'list', 'show', 'remove']);
    expect(route.providerLaunch).not.toHaveBeenCalled();
  }, 30_000);
});

/**
 * BellOx (task point h): a schedule belongs to a role, OldBlue or a Project's
 * manager. `--role` names it; `--commander` stays as a hidden alias.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  daemonAutomationAction: vi.fn(),
  ensureDaemonRunning: vi.fn(),
}));

vi.mock('@/daemon/controlClient', () => ({
  daemonAutomationAction: mocks.daemonAutomationAction,
}));

vi.mock('@/daemon/ensureDaemonRunning', () => ({
  ensureDaemonRunning: mocks.ensureDaemonRunning,
}));

import { handleAutomationCommand } from './automation';

describe('bellox automation and roles', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.ensureDaemonRunning.mockResolvedValue(undefined);
    mocks.daemonAutomationAction.mockResolvedValue({ ok: true });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => vi.restoreAllMocks());

  it('gives a run to a role with --role and keeps --commander as a hidden alias', async () => {
    const create = [
      'create', '--name', 'Comments', '--kind', 'scheduled', '--instruction', 'Answer new comments.',
      '--schedule', '*/10 * * * *', '--timezone', 'UTC', '--workspace', '/srv/project-a', '--rail', 'codex',
    ];
    await handleAutomationCommand([...create, '--role', 'project-a']);
    await handleAutomationCommand(['update', 'automation-1', '--role', 'none']);
    await handleAutomationCommand([...create, '--commander', 'oldblue']);
    await handleAutomationCommand([...create]);

    expect(mocks.daemonAutomationAction.mock.calls.map(([, request]) => request.input.commanderId))
      .toEqual(['project-a', null, 'oldblue', null]);
  });

  it('names --role in its help and no Commander', async () => {
    await handleAutomationCommand(['--help']);

    const help = vi.mocked(console.log).mock.calls.flat().join('\n');
    expect(help).toContain('[--role oldblue|PROJECT_ID|none]');
    expect(help).not.toMatch(/commander/i);
  });
});

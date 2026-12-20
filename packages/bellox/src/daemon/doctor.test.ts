import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ processes: vi.fn() }));
vi.mock('ps-list', () => ({ default: mocks.processes }));
vi.mock('@/projectPath', () => ({ projectPath: () => '/runtime/bellox' }));

import { findRunawayHappyHerdProcesses, isDistributionProcess } from './doctor';

beforeEach(() => mocks.processes.mockReset());

describe('BellOx process identity', () => {
  it('recognizes its installed and source entrypoints, including quoted paths', () => {
    expect(isDistributionProcess('node', 'node /runtime/bellox/dist/index.mjs daemon start-sync')).toBe(true);
    expect(isDistributionProcess('node', 'node /runtime/bellox/bin/bellox.mjs doctor')).toBe(true);
    expect(isDistributionProcess('node', 'tsx /runtime/bellox/src/index.ts daemon start')).toBe(true);
    expect(isDistributionProcess('node', 'node "/runtime/bellox space/dist/index.mjs" daemon start', '/runtime/bellox space')).toBe(true);
    expect(isDistributionProcess('node.exe', 'node.exe "C:\\runtime\\bellox\\dist\\index.mjs" daemon start', 'C:\\runtime\\bellox')).toBe(true);
  });

  it('does not identify HappyHerd or unrelated Node entrypoints as BellOx', () => {
    expect(isDistributionProcess('happyherd', 'happyherd daemon start')).toBe(false);
    expect(isDistributionProcess('node', 'node /runtime/happyherd-cli/dist/index.mjs daemon start')).toBe(false);
    expect(isDistributionProcess('node', 'node /runtime/other/dist/index.mjs daemon start')).toBe(false);
    expect(isDistributionProcess('node', 'node /runtime/bellox/dist/index.mjs-other daemon start')).toBe(false);
  });

  it('offers only BellOx processes to the destructive cleanup path', async () => {
    mocks.processes.mockResolvedValue([
      { pid: 700001, name: 'node', cmd: 'node /runtime/happyherd-cli/dist/index.mjs daemon start-sync' },
      { pid: 700002, name: 'node', cmd: 'node /runtime/bellox/dist/index.mjs daemon start-sync' },
      { pid: 700003, name: 'node', cmd: 'node /runtime/other/dist/index.mjs daemon start-sync' },
    ]);
    expect(await findRunawayHappyHerdProcesses()).toEqual([
      { pid: 700002, command: 'node /runtime/bellox/dist/index.mjs daemon start-sync' },
    ]);
  });
});

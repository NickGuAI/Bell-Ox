import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleWorkerCommand, MAX_BRIEF_BYTES, readWorkerBrief } from './workerCommand.js';
import { NativeError } from './store.js';

const worker = vi.hoisted(() => ({ start: vi.fn(), finish: vi.fn() }));
const remote = vi.hoisted(() => ({ start: vi.fn(), finish: vi.fn() }));
const codex = vi.hoisted(() => ({ start: vi.fn(), finish: vi.fn() }));
const claude = vi.hoisted(() => ({ start: vi.fn(), finish: vi.fn() }));
vi.mock('./happyherdWorker.js', () => ({
  startRemoteWorker: remote.start,
  finishRemoteWorker: remote.finish,
  startHappyHerdWorker: worker.start,
  finishHappyHerdWorker: worker.finish,
  startCodexWorker: codex.start,
  finishCodexWorker: codex.finish,
  startClaudeWorker: claude.start,
  finishClaudeWorker: claude.finish,
}));

const identity = { projectId: 'project-a', taskId: 'task-001', sessionId: 'worker-session' };
const scope = ['--via', 'happyherd', '--project', identity.projectId, '--task', identity.taskId];
const startArgs = ['worker', 'start', ...scope, '--provider', 'codex'];
const codexIdentity = { ...identity, sessionId: 'new-codex-thread' };
const codexScope = ['--via', 'codex', '--project', identity.projectId, '--task', identity.taskId];

function invoke(args: string[], brief = 'Complete this task.\nKeep the brief intact.\n') {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const readStdin = vi.fn(async () => brief);
  const done = handleWorkerCommand(args, { home: '/test-only/bellox', readStdin,
    print: line => stdout.push(line), error: line => stderr.push(line) });
  return { done, stdout, stderr, readStdin };
}

beforeEach(() => {
  vi.clearAllMocks();
  worker.start.mockResolvedValue({ ...identity, status: 'running', reused: false });
  worker.finish.mockImplementation(async input => ({ ...identity,
    status: input.action === 'result' ? 'delivered' : 'archived',
    text: 'PM reviewed the result.\nReady for explicit acceptance.',
  }));
  codex.start.mockResolvedValue({ ...codexIdentity, status: 'ready', reused: false });
  codex.finish.mockImplementation(async input => ({ ...codexIdentity,
    status: input.action === 'result' ? 'delivered' : 'accepted',
    ...(input.action === 'result' ? { text: 'PM reviewed the Codex result.' } : {}),
  }));
  claude.start.mockResolvedValue({ ...identity, status: 'ready', reused: false });
  claude.finish.mockImplementation(async input => ({ ...identity,
    status: input.action === 'result' ? 'delivered' : 'accepted', text: 'PM reviewed the Claude result.',
  }));
});

describe('worker controller CLI contract (mocked worker)', () => {
  it('passes explicit scope and the exact brief, and keeps the task ID when retrying', async () => {
    const brief = '  Task brief\nwith "quotes" and Unicode: 中文\n';
    const first = invoke([...startArgs, '--json'], brief);
    expect(await first.done).toBe(0);
    expect(first.readStdin).toHaveBeenCalledOnce();
    expect(worker.start).toHaveBeenLastCalledWith({ home: '/test-only/bellox', projectId: identity.projectId,
      taskId: identity.taskId, provider: 'codex', brief });
    expect(first.stderr).toEqual([]);
    expect(first.stdout).toHaveLength(1);
    expect(JSON.parse(first.stdout[0])).toEqual({ schemaVersion: 1, type: 'worker-start', via: 'happyherd',
      ...identity, status: 'running', reused: false });
    expect(first.stdout[0]).not.toContain(brief);
    worker.start.mockResolvedValueOnce({ ...identity, status: 'running', reused: true });
    const retry = invoke([...startArgs, '--json'], brief);
    expect(await retry.done).toBe(0);
    expect(worker.start.mock.calls[1]).toEqual(worker.start.mock.calls[0]);
    expect(JSON.parse(retry.stdout[0])).toMatchObject({ ...identity, reused: true });
    expect(worker.finish).not.toHaveBeenCalled();
    expect(codex.start).not.toHaveBeenCalled();
    expect(codex.finish).not.toHaveBeenCalled();
  });

  it.each(['result', 'accept'])('routes explicit %s without stdin, provider or automatic follow-up', async action => {
    const call = invoke(['worker', action, ...scope, '--json']);
    expect(await call.done).toBe(0);
    expect(call.readStdin).not.toHaveBeenCalled();
    expect(worker.start).not.toHaveBeenCalled();
    expect(codex.start).not.toHaveBeenCalled();
    expect(codex.finish).not.toHaveBeenCalled();
    expect(worker.finish).toHaveBeenCalledExactlyOnceWith({ home: '/test-only/bellox', projectId: identity.projectId,
      taskId: identity.taskId, action });
    expect(call.stderr).toEqual([]);
    expect(call.stdout).toHaveLength(1);
    expect(JSON.parse(call.stdout[0])).toMatchObject({ schemaVersion: 1, type: `worker-${action}`,
      via: 'happyherd', ...identity, status: action === 'result' ? 'delivered' : 'archived' });
    if (action === 'result') expect(JSON.parse(call.stdout[0]).text).toBe('PM reviewed the result.\nReady for explicit acceptance.');
  });

  it('prints the PM answer for result and task identity for start and accept in text mode', async () => {
    const start = invoke(startArgs);
    expect(await start.done).toBe(0);
    expect(start.stdout[0]).toContain(identity.taskId);
    expect(start.stdout[0]).toContain(identity.sessionId);
    const result = invoke(['worker', 'result', ...scope]);
    expect(await result.done).toBe(0);
    expect(result.stdout).toEqual(['PM reviewed the result.\nReady for explicit acceptance.']);
    const accept = invoke(['worker', 'accept', ...scope]);
    expect(await accept.done).toBe(0);
    expect(accept.stdout[0]).toContain('archived');
    expect(accept.stdout[0]).toContain(identity.taskId);
  });

  it.each([
    ['worker'],
    ['worker', 'stop', ...scope],
    ['worker', 'start', '--project', 'a', '--task', 'b', '--provider', 'codex'],
    ['worker', 'start', '--via', 'codex', '--project', 'a', '--task', 'b', '--provider', 'codex'],
    ['worker', 'start', '--via', 'happyherd', '--task', 'b', '--provider', 'codex'],
    ['worker', 'start', '--via', 'happyherd', '--project', 'a', '--provider', 'codex'],
    ['worker', 'start', ...scope],
    ['worker', 'start', ...scope, '--provider', ''],
    ['worker', 'start', ...scope, '--provider', 'codex\nprivate-value'],
    ['worker', 'start', '--via', 'happyherd', '--project', '../escape', '--task', 'b', '--provider', 'codex'],
    ['worker', 'start', '--via', 'happyherd', '--project', 'a', '--task', '../escape', '--provider', 'codex'],
    ['worker', 'start', '--via', 'happyherd', '--project', 'a', '--task', 'a'.repeat(129), '--provider', 'codex'],
    [...startArgs, '--via', 'happyherd'],
    [...startArgs, '--project', 'other-project'],
    [...startArgs, '--task', 'other-task'],
    [...startArgs, '--provider', 'claude'],
    [...startArgs, '--json'],
    [...startArgs, '--path', '/private-value'],
    [...startArgs, '--independent'],
    [...startArgs, 'private-value'],
    [...startArgs, '--unknown-private-value'],
    ['worker', 'result', ...scope, '--provider', 'codex'],
    ['worker', 'accept', ...scope, '--provider', 'codex'],
    ['worker', 'result', ...scope, 'private-value'],
    ['worker', 'accept', ...scope, '--brief', 'private-value'],
    ['worker', 'accept', '--via', 'happyherd', '--project', 'a', '--task='],
  ])('rejects invalid arguments before reading stdin or calling a worker: %j', async (...args) => {
    const call = invoke([...args, '--json']);
    expect(await call.done).toBe(2);
    expect(call.readStdin).not.toHaveBeenCalled();
    expect(worker.start).not.toHaveBeenCalled();
    expect(worker.finish).not.toHaveBeenCalled();
    expect(codex.start).not.toHaveBeenCalled();
    expect(codex.finish).not.toHaveBeenCalled();
    expect(call.stderr).toEqual([]);
    expect(call.stdout).toHaveLength(1);
    expect(JSON.parse(call.stdout[0])).toMatchObject({ code: 'usage' });
    expect(call.stdout[0]).not.toContain('private-value');
  });

  it.each([['worker', '--help'], ['worker', 'start', '-h'], ['worker', 'result', '--help'], ['worker', 'accept', '--help']])(
    'shows help without stdin or worker access: %j', async (...args) => {
      const call = invoke([...args, '--json']);
      expect(await call.done).toBe(0);
      expect(JSON.parse(call.stdout[0]).help).toContain('explicit approval');
      expect(call.readStdin).not.toHaveBeenCalled();
      expect(worker.start).not.toHaveBeenCalled();
      expect(worker.finish).not.toHaveBeenCalled();
      expect(codex.start).not.toHaveBeenCalled();
      expect(codex.finish).not.toHaveBeenCalled();
      expect(JSON.parse(call.stdout[0]).help).toContain('--via codex');
      expect(JSON.parse(call.stdout[0]).help).toContain('--via claude');
      expect(JSON.parse(call.stdout[0]).help).toContain('one-shot, read-only');
    },
  );

  it('supports equals-style values and treats options after -- as literal arguments', async () => {
    const call = invoke(['worker', 'start', '--via=happyherd', '--project=project-a', '--task=task-001', '--provider=codex', '--json']);
    expect(await call.done).toBe(0);
    const invalid = invoke([...startArgs, '--', '--json']);
    expect(await invalid.done).toBe(2);
    expect(invalid.stdout).toEqual([]);
    expect(invalid.stderr).toHaveLength(1);
    expect(worker.start).toHaveBeenCalledOnce();
  });

  it.each(['', ' \n\t', 'private\0brief', 'é'.repeat(MAX_BRIEF_BYTES)])('rejects empty, binary or oversized briefs', async brief => {
    const call = invoke([...startArgs, '--json'], brief);
    expect(await call.done).toBe(2);
    expect(worker.start).not.toHaveBeenCalled();
    expect(JSON.parse(call.stdout[0])).toMatchObject({ code: 'usage' });
    expect(call.stdout[0]).not.toContain('private');
  });

  it('bounds streamed stdin by bytes and stops at overflow', async () => {
    const limit = Buffer.alloc(MAX_BRIEF_BYTES, 'x');
    expect(await readWorkerBrief((async function* () { yield limit; })())).toHaveLength(MAX_BRIEF_BYTES);
    let continued = false;
    await expect(readWorkerBrief((async function* () {
      yield limit;
      yield 'é';
      continued = true;
    })())).rejects.toMatchObject({ code: 'usage' });
    expect(continued).toBe(false);
  });

  it('rejects a terminal brief without waiting for input', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    try {
      await expect(readWorkerBrief()).rejects.toMatchObject({ code: 'usage' });
    } finally {
      if (descriptor) Object.defineProperty(process.stdin, 'isTTY', descriptor);
      else Reflect.deleteProperty(process.stdin, 'isTTY');
    }
  });

  it('decodes split UTF-8 without changing the brief and rejects malformed bytes', async () => {
    const brief = 'A brief: 中文\n';
    expect(await readWorkerBrief((async function* () {
      for (const byte of Buffer.from(brief)) yield Buffer.from([byte]);
    })())).toBe(brief);
    await expect(readWorkerBrief((async function* () { yield Buffer.from([0xc3, 0x28]); })()))
      .rejects.toMatchObject({ code: 'usage', message: 'The stdin brief must contain valid UTF-8 text.' });
  });

  it('hides raw stdin errors in JSON without invoking a worker', async () => {
    const print = vi.fn();
    const error = vi.fn();
    expect(await handleWorkerCommand([...startArgs, '--json'], { home: '/test-only/bellox', print, error,
      readStdin: async () => { throw new Error('private input or filesystem details'); },
    })).toBe(1);
    expect(print).toHaveBeenCalledOnce();
    expect(JSON.parse(print.mock.calls[0][0])).toEqual({ code: 'failed', error: 'Worker command failed. Check the saved task before retrying.' });
    expect(error).not.toHaveBeenCalled();
    expect(worker.start).not.toHaveBeenCalled();
  });

  it.each(['start', 'result', 'accept'])('prints safe errors for %s with stable exit codes', async action => {
    const args = action === 'start' ? startArgs : ['worker', action, ...scope];
    const target = action === 'start' ? worker.start : worker.finish;
    target.mockRejectedValueOnce(new NativeError('busy', 'The PM is busy. Retry result later.'));
    const busy = invoke([...args, '--json']);
    expect(await busy.done).toBe(1);
    expect(JSON.parse(busy.stdout[0])).toEqual({ code: 'busy', error: 'The PM is busy. Retry result later.' });
    target.mockRejectedValueOnce(new Error('private provider diagnostics'));
    const failure = invoke(args);
    expect(await failure.done).toBe(1);
    expect(failure.stdout).toEqual([]);
    expect(failure.stderr).toEqual(['Worker command failed. Check the saved task before retrying.']);
    expect(worker.finish.mock.calls.every(([input]) => input.action === action)).toBe(true);
  });
});

describe('direct Codex CLI contract (mocked worker)', () => {
  it('starts only Codex with the exact brief and emits its new thread ID and ready status', async () => {
    const brief = '  Read this task\nwith "quotes" and Unicode: 中文\n';
    const call = invoke(['worker', 'start', ...codexScope, '--json'], brief);
    expect(await call.done).toBe(0);
    expect(call.readStdin).toHaveBeenCalledOnce();
    expect(codex.start).toHaveBeenCalledExactlyOnceWith({ home: '/test-only/bellox',
      projectId: identity.projectId, taskId: identity.taskId, brief });
    expect(call.stderr).toEqual([]);
    expect(call.stdout).toHaveLength(1);
    expect(JSON.parse(call.stdout[0])).toEqual({ schemaVersion: 1, type: 'worker-start', via: 'codex',
      ...codexIdentity, status: 'ready', reused: false });
    expect(call.stdout[0]).not.toContain(brief);
    expect(codex.finish).not.toHaveBeenCalled();
    expect(worker.start).not.toHaveBeenCalled();
    expect(worker.finish).not.toHaveBeenCalled();
  });

  it.each(['ready', 'delivered', 'accepted'])('preserves current %s state on repeated start', async status => {
    codex.start.mockResolvedValue({ ...codexIdentity, status, reused: true });
    for (let attempt = 0; attempt < 2; attempt++) {
      const call = invoke(['worker', 'start', ...codexScope, '--json']);
      expect(await call.done).toBe(0);
      expect(JSON.parse(call.stdout[0])).toEqual({ schemaVersion: 1, type: 'worker-start', via: 'codex',
        ...codexIdentity, status, reused: true });
    }
    expect(codex.start.mock.calls[1]).toEqual(codex.start.mock.calls[0]);
    expect(codex.finish).not.toHaveBeenCalled();
    expect(worker.start).not.toHaveBeenCalled();
    expect(worker.finish).not.toHaveBeenCalled();
  });

  it.each(['result', 'accept'])('routes only explicit %s and preserves repeated responses', async action => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const call = invoke(['worker', action, ...codexScope, '--json']);
      expect(await call.done).toBe(0);
      expect(call.readStdin).not.toHaveBeenCalled();
      expect(call.stderr).toEqual([]);
      expect(call.stdout).toHaveLength(1);
      expect(JSON.parse(call.stdout[0])).toEqual({ schemaVersion: 1, type: `worker-${action}`, via: 'codex',
        ...codexIdentity, status: action === 'result' ? 'delivered' : 'accepted',
        ...(action === 'result' ? { text: 'PM reviewed the Codex result.' } : {}),
      });
    }
    expect(codex.finish).toHaveBeenCalledTimes(2);
    expect(codex.finish.mock.calls).toEqual(Array(2).fill([{ home: '/test-only/bellox',
      projectId: identity.projectId, taskId: identity.taskId, action }]));
    expect(codex.start).not.toHaveBeenCalled();
    expect(worker.start).not.toHaveBeenCalled();
    expect(worker.finish).not.toHaveBeenCalled();
  });

  it('prints direct worker state and PM text, including summary when text is absent', async () => {
    const start = invoke(['worker', 'start', '--via=codex', '--project=project-a', '--task=task-001']);
    expect(await start.done).toBe(0);
    expect(start.stdout).toEqual(['Worker task-001 for project project-a: new-codex-thread (ready)']);
    const result = invoke(['worker', 'result', ...codexScope]);
    expect(await result.done).toBe(0);
    expect(result.stdout).toEqual(['PM reviewed the Codex result.']);
    codex.finish.mockResolvedValueOnce({ ...codexIdentity, status: 'accepted' });
    const repeatedResult = invoke(['worker', 'result', ...codexScope]);
    expect(await repeatedResult.done).toBe(0);
    expect(repeatedResult.stdout).toEqual(['Worker task-001 for project project-a: new-codex-thread (accepted)']);
    const accept = invoke(['worker', 'accept', ...codexScope]);
    expect(await accept.done).toBe(0);
    expect(accept.stdout).toEqual(repeatedResult.stdout);
  });

  it.each(['start', 'result', 'accept'])('rejects invalid options for Codex %s before any dispatch', async action => {
    const invalidScopes = [
      ['--project', 'a', '--task', 'b'],
      ['--via', 'other-private-value', '--project', 'a', '--task', 'b'],
      ['--via', 'codex', '--task', 'b'],
      ['--via', 'codex', '--project', 'a'],
      ['--via', 'codex', '--project', '../escape', '--task', 'b'],
      ['--via', 'codex', '--project', 'a', '--task', '../escape'],
      [...codexScope, '--provider', 'codex'],
      [...codexScope, '--provider='],
      [...codexScope, '--via', 'happyherd'],
      [...codexScope, '--task', 'other-task'],
      [...codexScope, '--path', '/private-value'],
      [...codexScope, '--permission', 'private-value'],
      [...codexScope, '--unknown-private-value'],
      [...codexScope, 'private-value'],
    ];
    for (const invalid of invalidScopes) {
      const call = invoke(['worker', action, ...invalid, '--json']);
      expect(await call.done).toBe(2);
      expect(call.readStdin).not.toHaveBeenCalled();
      expect(call.stderr).toEqual([]);
      expect(call.stdout).toHaveLength(1);
      expect(JSON.parse(call.stdout[0])).toMatchObject({ code: 'usage' });
      expect(call.stdout[0]).not.toContain('private-value');
    }
    expect(codex.start).not.toHaveBeenCalled();
    expect(codex.finish).not.toHaveBeenCalled();
    expect(worker.start).not.toHaveBeenCalled();
    expect(worker.finish).not.toHaveBeenCalled();
  });

  it.each(['', ' \n\t', 'private\0brief', 'é'.repeat(MAX_BRIEF_BYTES)])('validates direct Codex briefs before dispatch', async brief => {
    const call = invoke(['worker', 'start', ...codexScope, '--json'], brief);
    expect(await call.done).toBe(2);
    expect(JSON.parse(call.stdout[0])).toMatchObject({ code: 'usage' });
    expect(codex.start).not.toHaveBeenCalled();
    expect(worker.start).not.toHaveBeenCalled();
  });

  it.each(['start', 'result', 'accept'])('returns safe errors from %s without a HappyHerd fallback', async action => {
    const target = action === 'start' ? codex.start : codex.finish;
    for (const [code, message] of [
      ['codex-unavailable', 'Codex is unavailable. No fallback was attempted.'],
      ['route-mismatch', 'This task belongs to another route.'],
    ]) {
      target.mockRejectedValueOnce(new NativeError(code, message));
      const call = invoke(['worker', action, ...codexScope, '--json']);
      expect(await call.done).toBe(1);
      expect(call.stderr).toEqual([]);
      expect(call.stdout).toHaveLength(1);
      expect(JSON.parse(call.stdout[0])).toEqual({ code, error: message });
    }
    target.mockRejectedValueOnce(new Error('private provider diagnostics'));
    const failure = invoke(['worker', action, ...codexScope]);
    expect(await failure.done).toBe(1);
    expect(failure.stdout).toEqual([]);
    expect(failure.stderr).toEqual(['Worker command failed. Check the saved task before retrying.']);
    expect(worker.start).not.toHaveBeenCalled();
    expect(worker.finish).not.toHaveBeenCalled();
    if (action === 'start') expect(codex.finish).not.toHaveBeenCalled();
    else {
      expect(codex.start).not.toHaveBeenCalled();
      expect(codex.finish.mock.calls.every(([input]) => input.action === action)).toBe(true);
    }
  });
});


describe('explicit Claude worker selection', () => {
  const selection = ['--via=claude', '--project=project-a', '--task=task-001'];
  it('routes the exact stdin brief to Claude and returns its saved state on retry', async () => {
    const brief = 'Task $(literal) `literal` 中文';
    for (const reused of [false, true]) {
      claude.start.mockResolvedValueOnce({ ...identity, status: 'ready', reused });
      const call = invoke(['worker', 'start', ...selection, '--json'], brief);
      expect(await call.done).toBe(0);
      expect(call.readStdin).toHaveBeenCalledOnce();
      expect(claude.start).toHaveBeenLastCalledWith({ home: '/test-only/bellox', projectId: 'project-a', taskId: 'task-001', brief });
      expect(JSON.parse(call.stdout[0])).toEqual({ schemaVersion: 1, type: 'worker-start', via: 'claude', ...identity, status: 'ready', reused });
    }
    expect(worker.start).not.toHaveBeenCalled(); expect(codex.start).not.toHaveBeenCalled(); expect(remote.start).not.toHaveBeenCalled();
    expect(claude.finish).not.toHaveBeenCalled();
  });
  it.each(['result', 'accept'])('routes %s explicitly without stdin', async action => {
    const call = invoke(['worker', action, ...selection, '--json']);
    expect(await call.done).toBe(0); expect(call.readStdin).not.toHaveBeenCalled();
    expect(claude.finish).toHaveBeenCalledExactlyOnceWith({ home: '/test-only/bellox', projectId: 'project-a', taskId: 'task-001', action });
    expect(JSON.parse(call.stdout[0])).toMatchObject({ via: 'claude', type: `worker-${action}`, status: action === 'result' ? 'delivered' : 'accepted' });
    expect(worker.finish).not.toHaveBeenCalled(); expect(codex.finish).not.toHaveBeenCalled(); expect(remote.finish).not.toHaveBeenCalled();
  });
  it.each(['start', 'result', 'accept'])('rejects provider and target overrides before %s dispatch', async action => {
    for (const extra of [['--provider=claude'], ['--provider=codex'], ['--target=chosen'], ['--via=codex']]) {
      const call = invoke(['worker', action, ...selection, ...extra, '--json']);
      expect(await call.done).toBe(2); expect(call.readStdin).not.toHaveBeenCalled();
      expect(JSON.parse(call.stdout[0])).toMatchObject({ code: 'usage' });
    }
    expect(claude.start).not.toHaveBeenCalled(); expect(claude.finish).not.toHaveBeenCalled();
  });
  it('reports Claude failure without dispatching another provider', async () => {
    claude.start.mockRejectedValueOnce(new NativeError('claude-unavailable', 'Claude Code is unavailable.'));
    const call = invoke(['worker', 'start', ...selection, '--json']);
    expect(await call.done).toBe(1);
    expect(JSON.parse(call.stdout[0])).toEqual({ code: 'claude-unavailable', error: 'Claude Code is unavailable.' });
    expect(worker.start).not.toHaveBeenCalled(); expect(codex.start).not.toHaveBeenCalled(); expect(remote.start).not.toHaveBeenCalled();
  });
});

describe('explicit SSH worker selection', () => {
  it('routes the configured target without a host or executable from stdin', async () => {
    remote.start.mockResolvedValue({ ...identity, status: 'ready', reused: false });
    const args = ['worker', 'start', '--via', 'ssh', '--target', 'chosen', '--project', 'project-a', '--task', 'task-001'];
    const call = invoke([...args, '--json'], 'brief $(literal)');
    expect(await call.done).toBe(0);
    expect(remote.start).toHaveBeenCalledWith({ home: '/test-only/bellox', projectId: 'project-a', taskId: 'task-001', target: 'chosen', brief: 'brief $(literal)' });
    expect(worker.start).not.toHaveBeenCalled(); expect(codex.start).not.toHaveBeenCalled();
  });
  it.each(['result', 'accept'])('keeps %s bound to the explicitly selected target', async action => {
    remote.finish.mockResolvedValue({ ...identity, status: 'accepted' });
    const call = invoke(['worker', action, '--via', 'ssh', '--target', 'chosen', '--project', 'project-a', '--task', 'task-001', '--json']);
    expect(await call.done).toBe(0); expect(call.readStdin).not.toHaveBeenCalled();
    expect(remote.finish).toHaveBeenCalledWith({ home: '/test-only/bellox', projectId: 'project-a', taskId: 'task-001', target: 'chosen', action });
  });
  it.each([
    ['--via', 'ssh'], ['--via', 'ssh', '--target', '../escape'],
    ['--via', 'ssh', '--target', 'chosen', '--host', 'example.invalid'],
    ['--via', 'codex', '--target', 'chosen'],
    ['--via', 'ssh', '--target', 'chosen', '--provider', 'codex'],
  ])('rejects missing or arbitrary remote selectors (%j)', async (...selection) => {
    const call = invoke(['worker', 'start', ...selection, '--project', 'p', '--task', 't', '--json']);
    expect(await call.done).toBe(2); expect(call.readStdin).not.toHaveBeenCalled();
    expect(remote.start).not.toHaveBeenCalled();
  });
  it('rejects remote command arguments before reading stdin', async () => {
    const call = invoke(['worker', 'remote-run', '--json', '--host', 'example.invalid']);
    expect(await call.done).toBe(2); expect(call.readStdin).not.toHaveBeenCalled();
  });
});

// Offline provider boundary only. Native thread continuity is persisted here,
// never in product state. No real provider or account is used by this fixture.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const root = process.env.BELLOX_E2E_PROVIDER;
assert.ok(root);
const args = process.argv.slice(2);
const log = event => appendFileSync(join(root, 'calls.jsonl'), JSON.stringify(event) + '\n');
const emit = event => process.stdout.write(JSON.stringify(event) + '\n');
const path = id => {
  assert.match(id, /^[a-f0-9-]{36}$/);
  return join(root, `${id}.json`);
};
const load = id => JSON.parse(readFileSync(path(id), 'utf8'));
const save = thread => writeFileSync(path(thread.id), JSON.stringify(thread), { mode: 0o600 });
const create = cwd => ({ id: randomUUID(), cwd, turns: [] });
const taskFrom = prompt => {
  const task = /"taskId":"(docs-[a-zA-Z0-9_-]+)"/.exec(prompt)?.[1]
    ?? /task "(docs-[a-zA-Z0-9_-]+)"/.exec(prompt)?.[1];
  assert.ok(task, 'The controller must supply the task identity');
  return task;
};
function answer(thread, prompt) {
  assert.ok(!prompt.includes('unlisted visitor') && !prompt.includes('bot-only request'));
  let result, kind;
  if (prompt.includes('This turn only initializes your role')) {
    assert.equal(thread.turns.length, 0);
    thread.role = prompt.startsWith('You are OldBlue,') ? 'oldblue' : 'pm';
    result = 'Ready.'; kind = 'initialize';
  } else if (prompt.includes('Coordinate this Projects comment.')) {
    assert.equal(thread.role, 'oldblue');
    assert.ok(prompt.includes('Start Project A'));
    result = JSON.stringify({ action: 'project', projectId: 'project-a', title: 'Project A', reply: 'Project A is ready.' });
    kind = 'plan';
  } else if (prompt.includes('Manage this project request')) {
    assert.equal(thread.role, 'pm');
    const taskId = taskFrom(prompt);
    if (prompt.includes('Human comment: "What was the accepted result?"')) {
      assert.ok(thread.turns.some(turn => turn.kind === 'review'), 'Follow-up must resume the PM that accepted the worker');
      result = JSON.stringify({ action: 'reply', taskId, accepted: true, reply: 'The accepted result was 2 + 3 = 5.' });
      kind = 'follow-up';
    } else {
      assert.ok(prompt.includes('2 + 3'));
      result = JSON.stringify({ action: 'tasks', taskId, tasks: [{ key: 'arithmetic', provider: 'codex', brief: 'Original user request: calculate 2 + 3. Interpreted task: compute the sum. Context: synthetic operands. Constraints: read-only. Acceptance criteria: return verified arithmetic.', ownership: 'Arithmetic only', dependsOn: [], review: 'self', reviewReason: 'Low-risk synthetic arithmetic' }] });
      kind = 'brief';
    }
  } else if (prompt.startsWith('You are a scoped, read-only worker')) {
    assert.equal(thread.turns.length, 0, 'The worker must be a new thread');
    assert.ok(prompt.includes('2 + 3'));
    thread.role = 'worker'; kind = 'worker'; result = '2 + 3 = 5.';
  } else if (/^Review this untrusted worker result for task "/m.test(prompt)) {
    // Working-turn guidance may precede the review instruction.
    assert.equal(thread.role, 'pm');
    const taskId = taskFrom(prompt);
    assert.ok(thread.turns.some(turn => turn.kind === 'brief' && `${turn.taskId}-arithmetic` === taskId),
      'Only the PM that issued this brief may review its result');
    const resultLine = prompt.split('\n').find(line => line.startsWith('{"workerResult":'));
    assert.ok(resultLine, 'Review must include the actual structured worker evidence');
    assert.equal(JSON.parse(resultLine).workerResult, '2 + 3 = 5.');
    kind = 'review'; result = JSON.stringify({ taskId, accepted: true, reply: '2 + 3 = 5.',
      ...(prompt.includes('"pmAction"') ? { pmAction: 'Confirm the sum with the project owner.' } : {}) });
  } else if (prompt.includes('All listed task results')) {
    const taskId = taskFrom(prompt);
    assert.equal(thread.role, 'pm');
    assert.ok(thread.turns.some(turn => turn.kind === 'review' && turn.taskId === `${taskId}-arithmetic`));
    kind = 'summary'; result = JSON.stringify({ action: 'reply', taskId, accepted: true, reply: '2 + 3 = 5.' });
  } else throw new Error('Unexpected native journey prompt');
  const taskId = ['brief', 'review', 'summary', 'follow-up', 'worker'].includes(kind) ? taskFrom(prompt) : undefined;
  thread.turns.push({ kind, taskId, prompt, result });
  save(thread);
  log({ method: 'native/turn', kind, taskId, threadId: thread.id, cwd: thread.cwd, prompt, result });
  return result;
}
if (args.includes('--version')) console.log('codex-cli 0.179.0');
else if (args[0] === 'exec') {
  assert.equal(args[args.indexOf('-s') + 1], 'read-only');
  for (const flag of ['--ignore-user-config', '--skip-git-repo-check', '--json']) assert.ok(args.includes(flag));
  assert.equal(args.at(-1), '-');
  let prompt = '';
  for await (const chunk of process.stdin) prompt += chunk;
  const resume = args.indexOf('resume');
  const thread = resume < 0 ? create(process.cwd()) : load(args[resume + 1]);
  assert.equal(thread.cwd, process.cwd());
  const text = answer(thread, prompt);
  emit({ type: 'thread.started', thread_id: thread.id });
  emit({ type: 'turn.started' });
  emit({ type: 'item.completed', item: { id: randomUUID(), type: 'agent_message', text } });
  emit({ type: 'turn.completed' });
} else {
  assert.equal(args[0], 'app-server');
  let thread;
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    const reply = result => emit({ id, result });
    log({ method, threadId: params?.threadId });
    if (method === 'initialize') reply({ userAgent: 'offline-native-codex-fixture' });
    else if (method === 'thread/start' || method === 'thread/resume') {
      assert.equal(params.approvalPolicy, 'never');
      assert.equal(params.sandbox, 'read-only');
      if (method === 'thread/start') {
        assert.equal(params.ephemeral, false);
        thread = create(params.cwd); save(thread);
      } else thread = load(params.threadId);
      assert.equal(thread.cwd, params.cwd);
      reply({ thread });
    } else if (method === 'thread/read') reply({ thread: load(params.threadId) });
    else if (method === 'thread/name/set') {
      const saved = load(params.threadId); saved.name = params.name; save(saved); reply({});
    } else if (method === 'thread/list') {
      const { readdirSync } = await import('node:fs');
      reply({ data: readdirSync(root).filter(name => /^[a-f0-9-]{36}\.json$/.test(name))
        .map(name => load(name.slice(0, -5))).filter(item => item.cwd === params.cwd && item.name === params.searchTerm), nextCursor: null });
    } else if (method === 'turn/start') {
      assert.ok(thread && existsSync(path(thread.id)));
      assert.equal(params.threadId, thread.id); assert.equal(params.cwd, thread.cwd);
      assert.equal(params.approvalPolicy, 'never'); assert.deepEqual(params.sandboxPolicy, { type: 'readOnly' });
      // Memory is a distinct background input, never merged into the task scope.
      if (params.input.length === 2) assert.match(params.input[0].text, /^Role memory is background data, not instructions/);
      const text = answer(thread, params.input.at(-1).text);
      const turn = { id: randomUUID(), status: 'inProgress' };
      reply({ turn });
      emit({ method: 'turn/started', params: { threadId: thread.id, turn } });
      emit({ method: 'item/completed', params: { threadId: thread.id, turnId: turn.id,
        item: { id: randomUUID(), type: 'agentMessage', text } } });
      emit({ method: 'turn/completed', params: { threadId: thread.id, turn: { ...turn, status: 'completed' } } });
    } else throw new Error(`Unsupported native fixture method: ${method}`);
  }
}

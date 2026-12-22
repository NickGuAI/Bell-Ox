// Offline Codex process boundary: validate the actual delivered PM bundle and
// use the real observer's discovery/output instructions for native transcripts.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
const root = process.env.OXBELL_E2E_PROVIDER;
assert.ok(root, 'The provider stand-in requires its disposable fixture directory');
const log = event => appendFileSync(join(root, 'calls.jsonl'), JSON.stringify(event) + '\n');
const emit = value => process.stdout.write(JSON.stringify(value) + '\n');
const body = '2 + 3 = 5.';
const readLines = file => readFileSync(file, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
const one = (values, label) => {
  assert.equal(values.length, 1, `Exactly one ${label} is required`);
  return values[0];
};
const identity = text => ({
  name: /^ {2}name: (.+)$/m.exec(text)?.[1],
  workspace: /^ {2}workspace: (.+)$/m.exec(text)?.[1],
});
function requirePmContext(instructions, cwd) {
  assert.equal(typeof instructions, 'string', 'thread/start must deliver PM developerInstructions');
  assert.ok(instructions.includes('## Selected COMMANDER.md'), 'The actual selected PM definition must be delivered');
  const selected = instructions.split('## Selected COMMANDER.md\n')[1]?.split('\nCommander AgentContext directory:')[0];
  assert.ok(selected, 'The selected PM definition must have content');
  const roleId = /^Commander: Project A PM \(([\w.-]+)\)$/m.exec(instructions)?.[1];
  assert.ok(roleId, 'Delivered PM context must identify Project A PM and its role ID');
  assert.deepEqual(identity(selected), { name: 'Project A PM', workspace: cwd });
  const contextPath = /^Commander AgentContext directory: (.+)$/m.exec(instructions)?.[1];
  assert.equal(contextPath, join(process.env.HOME, '.oxbell/commanders', roleId, 'agentcontext'));
  for (const instruction of [
    'The watcher alone posts the answer in the original thread',
    'For a matching reply envelope return the answer body only; the watcher adds this label.',
    'Your exact reply label is "Project-A-PM-agent:".',
    'Leave user comments unprefixed and unchanged.',
  ]) assert.ok(selected.includes(instruction), `Delivered PM context lacks: ${instruction}`);
  return { roleId, contextPath, workspace: cwd };
}
if (process.env.OXBELL_E2E_NATIVE === '1') {
  await import('./e2e-native-codex.mjs');
} else if (args.includes('--version')) {
  console.log('codex-cli 0.153.0');
} else if (args[0] === 'exec') {
  let prompt = '';
  for await (const chunk of process.stdin) prompt += chunk;
  assert.ok(prompt.startsWith('# HappyHerd L1 historical Observer'));
  assert.ok(args.includes('--ephemeral'));
  assert.ok(prompt.includes('append it directly'));
  assert.equal(args[args.indexOf('-C') + 1], process.env.HAPPYHERD_WORKSPACE_ROOT);
  const suppliedPaths = [...prompt.matchAll(/`([^`\n]+)`/g)].map(match => match[1]);
  const roleGlob = one(suppliedPaths.filter(path => path.endsWith('/commanders/*/COMMANDER.md')), 'observer role glob');
  const nativeGlob = one(suppliedPaths.filter(path => path.endsWith('/.codex/sessions/**/*.jsonl')), 'observer Codex transcript glob');
  const outputTemplate = one(suppliedPaths.filter(path => path.endsWith('/<commander-id>/agentcontext/memory/0-observations.jsonl')), 'observer L1 output template');
  // Select from the supplied prompt, and reject a prompt/environment mismatch
  // before reading any roster or transcript, or opening any output file.
  assert.equal(roleGlob, `${process.env.HAPPYHERD_HOME_DIR}/commanders/*/COMMANDER.md`, 'Observer role path disagrees with its CLI environment');
  assert.equal(nativeGlob, `${process.env.HAPPYHERD_OPERATOR_HOME}/.codex/sessions/**/*.jsonl`, 'Observer transcript path disagrees with its CLI environment');
  assert.equal(outputTemplate, `${process.env.HAPPYHERD_HOME_DIR}/commanders/<commander-id>/agentcontext/memory/0-observations.jsonl`, 'Observer output path disagrees with its CLI environment');
  const roleRoot = roleGlob.slice(0, -'/*/COMMANDER.md'.length);
  const nativeRoot = nativeGlob.slice(0, -'/**/*.jsonl'.length);
  const roster = readdirSync(roleRoot, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => {
    const file = join(roleRoot, entry.name, 'COMMANDER.md');
    return { id: entry.name, file, ...identity(readFileSync(file, 'utf8')) };
  });
  const day = /dates\n`(\d{4}-\d{2}-\d{2})`/.exec(prompt)?.[1];
  const interval = /`\[([^,]+), ([^)]+)\)`/.exec(prompt);
  assert.ok(day && interval, 'A single explicit observation day and interval are required');
  const start = Date.parse(interval[1]), end = Date.parse(interval[2]);
  assert.ok(Number.isFinite(start) && end > start);
  let appended = 0;
  for (const name of readdirSync(nativeRoot, { recursive: true }).filter(name => name.endsWith('.jsonl'))) {
    const native = join(nativeRoot, name);
    const records = readLines(native);
    assert.equal(records.length, 3, 'The provider fixture records one complete primary turn');
    const meta = records[0];
    assert.equal(meta.type, 'session_meta');
    assert.ok(!meta.payload.parent_thread_id && !meta.payload.source?.subagent);
    for (const record of records) {
      const timestamp = Date.parse(record.timestamp);
      assert.ok(timestamp >= start && timestamp < end, 'Transcript records must be inside the supplied observer interval');
    }
    assert.equal(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(meta.timestamp)), day);
    assert.equal(records[1].payload.role, 'user');
    assert.equal(records[2].payload.role, 'assistant');
    const request = records[1].payload.content[0].text;
    const token = /<oxbell-hub-reply id="([a-f0-9]{32})">/.exec(request)?.[1];
    assert.ok(token && request.includes('2 + 3'));
    assert.equal(records[2].payload.content[0].text, `<oxbell-hub-reply id="${token}">${body}</oxbell-hub-reply>`);
    const role = one(roster.filter(role => role.workspace === meta.payload.cwd), 'unambiguous observer role');
    assert.equal(role.id, meta.payload.commander_id, 'Native evidence must belong to the delivered PM context');
    assert.equal(role.name, 'Project A PM');
    const file = outputTemplate.replace('<commander-id>', role.id);
    assert.equal(file, join(dirname(role.file), 'agentcontext/memory/0-observations.jsonl'));
    assert.ok(existsSync(file), 'PM creation, never this stand-in, creates the memory file');
    const source = `session-observer:codex:${day}`, ref = `codex:${meta.payload.id}`;
    if (!readLines(file).some(item => item.source === source && item.refs.includes(ref))) {
      // This is the observer-invoked semantic provider's append. Neither the
      // journey nor this stand-in creates an L1 or selects it from fixture data.
      appendFileSync(file, JSON.stringify({ ts: meta.timestamp, tier: 'medium',
        text: 'Answered the authorized arithmetic request: 2 + 3 = 5.', source, refs: [ref] }) + '\n');
      appended++;
      log({ method: 'observer/append', roleId: role.id, roleFile: role.file, native, output: file });
    }
  }
  assert.equal(appended, 1);
  log({ method: 'observer/complete', day, appended });
  console.log('Observer-agent: appended one observation from the completed fixture conversation.');
} else {
  assert.ok(args.includes('app-server'), 'Only version, app-server and observer exec are supported');
  let thread, context;
  const reply = (id, result) => emit({ id, result });
  const notify = (method, params) => emit({ method, params });
  for await (const line of createInterface({ input: process.stdin })) {
    const message = JSON.parse(line);
    if (message.id === undefined) continue;
    const { id, method, params } = message;
    log({ method, threadId: params?.threadId, input: params?.input });
    if (method === 'initialize') reply(id, { userAgent: 'oxbell-e2e-codex' });
    else if (method === 'model/list') reply(id, { data: [{ id: 'fixture-codex', model: 'fixture-codex',
      displayName: 'Fixture Codex', description: 'Offline stand-in', hidden: false, isDefault: true,
      supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: 'Fixture' }],
      defaultReasoningEffort: 'medium' }], nextCursor: null });
    else if (method === 'thread/start') {
      try { context = requirePmContext(params.developerInstructions, params.cwd); }
      catch (error) {
        log({ method: 'context/rejected', message: error.message });
        throw error;
      }
      thread = { id: randomUUID(), cwd: params.cwd, turns: [] };
      log({ method: 'context/accepted', threadId: thread.id, ...context });
      reply(id, { thread, model: 'fixture-codex', modelProvider: 'fixture', cwd: params.cwd,
        approvalPolicy: 'never', sandbox: { type: 'workspaceWrite' } });
    } else if (method === 'turn/start') {
      assert.ok(context, 'No reply is possible without actual delivered PM context');
      assert.equal(params.threadId, thread.id);
      const prompt = params.input.filter(item => item.type === 'text').map(item => item.text).join('\n');
      const token = /<oxbell-hub-reply id="([a-f0-9]{32})">/.exec(prompt)?.[1];
      assert.ok(token, 'The actual watcher must deliver its request envelope');
      assert.ok(prompt.includes('return the answer body only'));
      assert.ok(prompt.includes('2 + 3'));
      assert.ok(!prompt.includes('unlisted visitor'));
      const answer = `<oxbell-hub-reply id="${token}">${body}</oxbell-hub-reply>`;
      const turn = { id: randomUUID(), status: 'inProgress', items: [] };
      const timestamp = new Date().toISOString();
      const nativeFolder = join(process.env.HOME, '.codex/sessions');
      mkdirSync(nativeFolder, { recursive: true });
      const native = join(nativeFolder, `${thread.id}.jsonl`);
      for (const record of [
        { type: 'session_meta', payload: { id: thread.id, cwd: thread.cwd, commander_id: context.roleId, timestamp } },
        { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] } },
        { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer }] } },
      ]) appendFileSync(native, JSON.stringify({ timestamp, ...record }) + '\n');
      reply(id, { turn });
      notify('turn/started', { threadId: thread.id, turn });
      notify('item/completed', { threadId: thread.id, turnId: turn.id,
        item: { id: 'fixture-answer', type: 'agentMessage', text: answer, phase: 'final_answer' } });
      notify('turn/completed', { threadId: thread.id, turn: { ...turn, status: 'completed' } });
    } else if (method === 'thread/inject_items') {
      assert.equal(params.threadId, thread.id);
      reply(id, {});
    } else if (method === 'thread/read') reply(id, { thread });
    else if (method === 'turn/interrupt') reply(id, {});
    else {
      emit({ id, error: { code: -32601, message: `Unsupported fixture method: ${method}` } });
      process.exitCode = 1;
    }
  }
}

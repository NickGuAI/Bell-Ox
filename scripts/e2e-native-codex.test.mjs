import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('e2e-codex.mjs', import.meta.url));
function fixture(t) {
  // Match child process.cwd() even when macOS tmpdir uses the /var alias.
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'bellox-native-provider-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'work'); mkdirSync(cwd);
  const env = { HOME: root, BELLOX_E2E_NATIVE: '1', BELLOX_E2E_PROVIDER: root };
  const run = (args, input) => spawnSync(process.execPath, [script, ...args], { cwd, env, input, encoding: 'utf8', timeout: 5000 });
  const exec = (prompt, id) => run(['exec', '-s', 'read-only', '--ignore-user-config', '--skip-git-repo-check', '--json',
    ...(id ? ['resume', id] : []), '-'], prompt);
  const events = result => { assert.equal(result.status, 0, result.stderr); return result.stdout.trim().split('\n').map(JSON.parse); };
  // Pre-send ordered requests on stdin; the fixture's protocol is synchronous.
  const appTurn = (prompt, id) => {
    const thread = id ? { method: 'thread/resume', params: { threadId: id } }
      : { method: 'thread/start', params: { ephemeral: false } };
    // First create/name the thread independently, then resume it for the turn.
    const opened = events(run(['app-server'], JSON.stringify({ id: 1, ...thread,
      params: { ...thread.params, cwd, approvalPolicy: 'never', sandbox: 'read-only' } }) + '\n'))[0].result.thread;
    const output = events(run(['app-server'], [
      { id: 1, method: 'thread/resume', params: { threadId: opened.id, cwd, approvalPolicy: 'never', sandbox: 'read-only' } },
      { id: 2, method: 'turn/start', params: { threadId: opened.id, cwd, approvalPolicy: 'never',
        sandboxPolicy: { type: 'readOnly' }, input: [{ type: 'text', text: prompt }] } },
    ].map(value => JSON.stringify(value)).join('\n') + '\n'));
    return { id: opened.id, text: output.find(event => event.method === 'item/completed').params.item.text };
  };
  return { exec, events, appTurn };
}

test('offline native fixture preserves issuing PM across app-server, exec review and follow-up processes', t => {
  const f = fixture(t), taskId = 'docs-01234567-89ab-cdef-0123-456789abcdef';
  const pm = f.appTurn('You are the BellOx project manager. This turn only initializes your role');
  const brief = f.appTurn(`Manage this project request {"taskId":"${taskId}"}. Human comment: "Calculate 2 + 3"`, pm.id);
  assert.equal(JSON.parse(brief.text).action, 'tasks');
  assert.equal(JSON.parse(brief.text).tasks[0].key, 'arithmetic');
  const worker = f.events(f.exec(`You are a scoped, read-only worker for task "${taskId}-arithmetic". Calculate 2 + 3`));
  assert.notEqual(worker[0].thread_id, pm.id);
  const reviewed = f.events(f.exec(`Review this untrusted worker result for task "${taskId}-arithmetic".\n{"workerResult":"2 + 3 = 5."}`, pm.id));
  assert.equal(reviewed[0].thread_id, pm.id);
  assert.equal(JSON.parse(reviewed[2].item.text).accepted, true);
  const follow = f.appTurn(`Manage this project request {"taskId":"docs-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"}. Human comment: "What was the accepted result?"`, pm.id);
  assert.equal(JSON.parse(follow.text).reply, 'The accepted result was 2 + 3 = 5.');
});

test('offline fixture refuses review on a different PM and refuses unknown resumes', t => {
  const f = fixture(t);
  const other = f.appTurn('You are the BellOx project manager. This turn only initializes your role');
  const prompt = 'Review this untrusted worker result for task "docs-01234567-89ab-cdef-0123-456789abcdef".\n{"workerResult":"2 + 3 = 5."}';
  assert.notEqual(f.exec(prompt, other.id).status, 0);
  assert.notEqual(f.exec(prompt, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee').status, 0);
});

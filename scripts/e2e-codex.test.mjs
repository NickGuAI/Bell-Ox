import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('e2e-codex.mjs', import.meta.url));
const bodyOnly = 'For a matching reply envelope return the answer body only; the watcher adds this label.';
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'bellox-codex-contract-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home'), provider = join(root, 'provider'), workspace = join(root, 'workspace');
  for (const folder of [home, provider, workspace]) mkdirSync(folder);
  const belloxHome = join(home, '.bellox');
  const context = `# HappyHerd session context
Commander: Project A PM (fixture-project)
## Selected COMMANDER.md
---
identity_and_scope:
  name: Project A PM
  workspace: ${workspace}
  role: Project manager
---
The watcher alone posts the answer in the original thread.
${bodyOnly}
Your exact reply label is "Project-A-PM-agent:".
Leave user comments unprefixed and unchanged.
Commander AgentContext directory: ${join(belloxHome, 'commanders/fixture-project/agentcontext')}
`;
  const env = { HOME: home, BELLOX_E2E_PROVIDER: provider,
    HAPPYHERD_HOME_DIR: belloxHome, HAPPYHERD_OPERATOR_HOME: home, HAPPYHERD_WORKSPACE_ROOT: home };
  const run = (args, input) => spawnSync(process.execPath, [script, ...args], { env, input, encoding: 'utf8', timeout: 5000 });
  const start = developerInstructions => run(['app-server'], JSON.stringify({ id: 1, method: 'thread/start',
    params: { cwd: workspace, developerInstructions } }) + '\n');
  return { home, belloxHome, workspace, context, run, start };
}

test('Codex fixture accepts delivered PM context without any role file on disk', t => {
  const f = fixture(t);
  const result = f.start(f.context);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).result.thread.cwd, f.workspace);
  assert.equal(existsSync(f.belloxHome), false);
});

for (const [label, change, error] of [
  ['omitted context', () => null, 'thread/start must deliver PM developerInstructions'],
  ['missing body-only directions', text => text.replace(bodyOnly, ''), 'Delivered PM context lacks: For a matching reply envelope'],
  ['wrong PM', text => text.replaceAll('Project A PM', 'Wrong Project PM'), 'Delivered PM context must identify Project A PM'],
]) test(`Codex fixture rejects ${label} before creating a thread or answer`, t => {
  const f = fixture(t);
  const result = f.start(change(f.context));
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes(error), result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(existsSync(f.belloxHome), false);
});

for (const [field, error] of [['role', 'Observer role path'], ['native', 'Observer transcript path'], ['output', 'Observer output path']]) {
  test(`Observer fixture rejects a supplied ${field} path mismatch before any append`, t => {
    const f = fixture(t);
    const supplied = {
      role: `${f.belloxHome}/commanders/*/COMMANDER.md`,
      native: `${f.home}/.codex/sessions/**/*.jsonl`,
      output: `${f.belloxHome}/commanders/<commander-id>/agentcontext/memory/0-observations.jsonl`,
    };
    supplied[field] = '/wrong' + supplied[field];
    const prompt = '# HappyHerd L1 historical Observer\nappend it directly\n'
      + Object.values(supplied).map(path => '`' + path + '`').join('\n');
    const result = f.run(['exec', '--ephemeral', '-C', f.home, '-'], prompt);
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(error), result.stderr);
    assert.equal(existsSync(f.belloxHome), false);
  });
}

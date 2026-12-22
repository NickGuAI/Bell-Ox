import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const packageDir = fileURLToPath(new URL('..', import.meta.url));
const npmCli = process.env.npm_execpath;

const memoryJobs = [
  'memory/memory-observer.py',
  'memory/commander-memory-cleanup/SKILL.md',
  'memory/commander-memory-cleanup/scripts/check_memory.py',
  'memory/commander-memory-distill/SKILL.md',
  'memory/commander-memory-distill/scripts/check_distill.py',
  'memory/systemops-preserve-ai-state/scripts/secret_patterns.py',
];
// npm always packs README files.
const shipped = [...memoryJobs, 'memory/README.md'];

test('the package ships the memory jobs and leaves their tests out', { skip: npmCli ? false : 'needs npm test' }, () => {
  const result = spawnSync(process.execPath, [npmCli, 'pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: packageDir,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  const [pack] = JSON.parse(result.stdout);
  const files = pack.files.map((file) => file.path);
  for (const file of memoryJobs) assert.ok(files.includes(file), `${file} is not in the package`);
  assert.deepEqual(files.filter((file) => file.startsWith('memory/') && !shipped.includes(file)), []);
});

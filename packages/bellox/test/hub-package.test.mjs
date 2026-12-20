import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const packageDir = fileURLToPath(new URL('..', import.meta.url));
const npmCli = process.env.npm_execpath;

test('the package ships the Hub watcher without tests or Python caches', { skip: npmCli ? false : 'needs npm test' }, () => {
  const result = spawnSync(process.execPath, [npmCli, 'pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: packageDir,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  const [pack] = JSON.parse(result.stdout);
  assert.deepEqual(pack.files.map((file) => file.path).filter((file) => file.startsWith('hub/')), [
    'hub/scripts/watch_comments.py',
    'hub/scripts/watch_runtime.py',
  ]);
});

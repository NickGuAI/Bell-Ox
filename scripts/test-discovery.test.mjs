import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const manifest = (path) => JSON.parse(readFileSync(new URL(path, root), 'utf8'));
const workspaces = readdirSync(new URL('packages/', root), { withFileTypes: true })
  .filter((entry) => entry.isDirectory()).map((entry) => `packages/${entry.name}/package.json`);
const NAMED_TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?\b|test_[\w-]*\.py\b/;

test('no test script lists test files, so a new test file needs no script edit', () => {
  for (const path of ['package.json', ...workspaces]) {
    for (const [name, command] of Object.entries(manifest(path).scripts ?? {})) {
      if (name === 'test' || name.startsWith('test:')) assert.doesNotMatch(command, NAMED_TEST_FILE, `${path}: ${name}`);
    }
  }
});

test('a workspace that tests with node --test passes it no file or folder', () => {
  for (const path of workspaces) {
    const command = manifest(path).scripts?.test ?? '';
    for (const [run] of command.matchAll(/node --test[^&|;]*/g)) {
      assert.match(run.trim(), /^node --test(?: --[\w-]+(?:=\S+)?)*$/, `${path}: ${run}`);
    }
  }
});

// The test scripts run node --test from a folder and let Node find the files.
// NODE_TEST_CONTEXT would make the inner run report to this runner instead.
const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;
const discover = (directory) => spawnSync(process.execPath, ['--test', '--test-concurrency=1', '--test-reporter=tap'], {
  cwd: directory, encoding: 'utf8', env,
});

test('a planted test file in scripts/ or anywhere in a package runs, and a planted failure fails', () => {
  const directory = mkdtempSync(join(tmpdir(), 'bellox-discovery-'));
  const write = (path, text) => {
    mkdirSync(join(directory, dirname(path)), { recursive: true });
    writeFileSync(join(directory, path), text);
  };
  const planted = (name, body = '') => `import test from 'node:test';\ntest('${name}', () => {${body}});\n`;
  try {
    write('scripts/new-check.test.mjs', planted('planted in scripts'));
    write('packages/demo/src/feature/new.test.mjs', planted('planted beside the code'));
    write('packages/demo/test/feature.test.mjs', planted('planted under test'));
    write('packages/demo/src/feature/helper.mjs', 'export const helper = 1;\n');
    const scripts = discover(join(directory, 'scripts'));
    assert.equal(scripts.status, 0, scripts.stdout);
    assert.match(scripts.stdout, /^\s*ok \d+ - planted in scripts$/m);
    const passing = discover(join(directory, 'packages', 'demo'));
    assert.equal(passing.status, 0, passing.stdout);
    assert.match(passing.stdout, /^\s*ok \d+ - planted beside the code$/m);
    assert.match(passing.stdout, /^\s*ok \d+ - planted under test$/m);

    write('packages/demo/src/other/fails.test.mjs', planted('planted failure', " throw new Error('planted'); "));
    const failing = discover(join(directory, 'packages', 'demo'));
    assert.equal(failing.status, 1, failing.stdout);
    assert.match(failing.stdout, /^\s*not ok \d+ - planted failure$/m);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

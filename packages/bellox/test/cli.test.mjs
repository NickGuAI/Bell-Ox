import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

function run(...args) {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  assert.ifError(result.error);
  return result;
}

test('--version matches the package version', () => {
  const result = run('--version');
  assert.equal(result.status, 0);
  assert.equal(result.stdout, `${version}\n`);
  assert.equal(result.stderr, '');
});

test('--help explains the pre-release state and the two options', () => {
  const result = run('--help');
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Pre-release: no commands are available yet\./);
  assert.match(result.stdout, /--help/);
  assert.match(result.stdout, /--version/);
  assert.equal(result.stderr, '');
});

test('no arguments show help', () => {
  const result = run();
  assert.equal(result.status, 0);
  assert.equal(result.stdout, run('--help').stdout);
});

test('unavailable commands, unknown flags and extra arguments fail', () => {
  for (const args of [['setup'], ['--unknown'], ['--version', 'extra'], ['--help', '--version']]) {
    const result = run(...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /No commands are available yet/);
  }
});

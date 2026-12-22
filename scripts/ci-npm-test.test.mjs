import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hostedMac, onlyPortBusy } from './ci-macos-retry.mjs';

const message = (port) => `This operation is busy. Local lock guard 127.0.0.1:${port} is already in use. Do not change the guard port.`;
const tap = (n, error) => `# Subtest: t${n}\nnot ok ${n} - t${n}\n  ---\n  failureType: 'testCodeFailure'\n  error: '${error}'\n  code: 'busy'\n  ...\n`;
const ok = (n) => `# Subtest: t${n}\nok ${n} - t${n}\n  ---\n  ...\n`;
const spec = (errors) => `✔ passes (1ms)\nℹ tests 9\nℹ pass ${9 - errors.length}\nℹ fail ${errors.length}\nℹ cancelled 0\n\n✖ failing tests:\n\n${errors.map((error, i) => `test at src/a.test.mjs:${i + 1}:1\n✖ t${i} (8ms)\n  Error: ${error}\n      at busy (file:///lock.js:9:37) {\n    code: 'busy'\n  }\n`).join('')}npm error Lifecycle script \`test\` failed with error:\n`;
const vitest = (errors) => `⎯⎯⎯⎯ Failed Tests ${errors.length} ⎯⎯⎯⎯\n\n${errors.map((error, i) => ` FAIL   unit  src/native/t${i}.test.ts > t${i}\nError: ${error}\n ❯ busy src/native/lock.ts:9:37\n\n⎯⎯⎯[${i + 1}/${errors.length}]⎯\n\n`).join('')} Test Files  ${errors.length} failed | 49 passed (50)\n      Tests  ${errors.length} failed | 1354 passed (1360)\n`;

test('retries when every failure in TAP, spec or Vitest output is a lock guard port in use', () => {
  assert.equal(onlyPortBusy(`${ok(1)}${tap(2, message(55555))}${tap(3, message(50020))}# pass 1\n# fail 2\n`), true);
  assert.equal(onlyPortBusy(`2026-12-22T18:33:12.4744000Z ${tap(2, message(55555)).replace(/\n(?=.)/g, '\n2026-12-22T18:33:12.4744000Z ')}# fail 1\n`), true);
  assert.equal(onlyPortBusy(`\uFEFF${spec([message(55555)])}`), true);
  assert.equal(onlyPortBusy(vitest([message(55555), message(50020)])), true);
  assert.equal(onlyPortBusy(`${vitest([message(55555)])}${spec([message(50020)])}`), true);
});

test('fails at once when any genuine failure is mixed in, in any reporter', () => {
  assert.equal(onlyPortBusy(`${tap(2, message(55555))}${tap(3, 'expected 1 to equal 2')}# fail 2\n`), false);
  assert.equal(onlyPortBusy(spec([message(55555), 'expected 1 to equal 2'])), false);
  assert.equal(onlyPortBusy(vitest([message(55555), 'expected 1 to equal 2'])), false);
  assert.equal(onlyPortBusy(`${tap(2, message(55555))}# fail 1\n${vitest(['expected 1 to equal 2'])}`), false);
  assert.equal(onlyPortBusy(`${spec([message(55555)])}${vitest(['expected 1 to equal 2'])}`), false);
});

test('fails at once on uncounted failures, suite errors, crashes, cancellation or no failure', () => {
  assert.equal(onlyPortBusy(`${tap(2, message(55555))}# fail 2\n`), false);
  assert.equal(onlyPortBusy(spec([message(55555)]).replace('ℹ fail 1', 'ℹ fail 2')), false);
  assert.equal(onlyPortBusy(`${spec([message(55555)])}      Tests  1 failed | 9 passed (10)\n`), false);
  assert.equal(onlyPortBusy(`${vitest([message(55555)])}⎯⎯ Failed Suites 1 ⎯⎯\n`), false);
  assert.equal(onlyPortBusy(`${vitest([message(55555)])}⎯⎯ Unhandled Errors ⎯⎯\n`), false);
  assert.equal(onlyPortBusy(`${tap(2, message(55555))}# fail 1\n# cancelled 1\n`), false);
  assert.equal(onlyPortBusy('npm ERR! code ELIFECYCLE\n'), false);
  assert.equal(onlyPortBusy(`${ok(1)}# fail 0\n`), false);
});

test('retry is limited to GitHub-hosted macOS runners', () => {
  const env = { GITHUB_ACTIONS: 'true', RUNNER_OS: 'macOS', RUNNER_ENVIRONMENT: 'github-hosted' };
  assert.equal(hostedMac(env), true);
  assert.equal(hostedMac({ ...env, RUNNER_OS: 'Linux' }), false);
  assert.equal(hostedMac({ ...env, RUNNER_ENVIRONMENT: 'self-hosted' }), false);
  assert.equal(hostedMac({}), false);
});

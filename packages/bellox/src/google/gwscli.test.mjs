import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { classify, createGwscli, findGwscli, toArgs } from '../../dist/google/gwscli.js';
import { FAKE_GWSCLI, OWNER, PROFILE, cleanup, failure, fakeGwscli, temporaryDirectory } from './testing/fake.mjs';

after(cleanup);
const NO_FILES = { stdout: { files: [] } };

describe('account', () => {
  for (const account of [undefined, '', '   ']) {
    it(`runs nothing when no account is selected (${JSON.stringify(account)})`, async () => {
      const { gwscli, calls } = fakeGwscli({ 'drive search_files': NO_FILES }, { account });
      assert.equal(failure(await gwscli.call('drive', 'search_files', { query: 'x' })).kind, 'no-account');
      assert.deepEqual(calls(), []);
    });
  }

  it('refuses every call when gwscli is signed in as another account', async () => {
    const { gwscli, calls } = fakeGwscli({
      'people get_user_profile': { stdout: { emailAddress: 'someone@example.com' } },
      'drive search_files': NO_FILES,
    });
    const error = failure(await gwscli.call('drive', 'search_files', { query: 'x' }));
    assert.equal(error.kind, 'wrong-account');
    assert.match(error.message, /someone@example\.com/);
    assert.deepEqual(calls(), [PROFILE]);
  });

  it('checks the account once, ignoring letter case, then runs each call', async () => {
    const { gwscli, calls } = fakeGwscli({ 'drive search_files': NO_FILES }, { account: 'Owner@Example.com' });
    assert.deepEqual(await gwscli.call('drive', 'search_files', { query: 'a' }), { ok: true, value: { files: [] } });
    assert.deepEqual(await gwscli.call('drive', 'search_files', { query: 'b' }), { ok: true, value: { files: [] } });
    assert.deepEqual(calls(), [PROFILE, ['drive', 'search_files', '--query=a'], ['drive', 'search_files', '--query=b']]);
  });

  it('checks again after a failed check', async () => {
    const { gwscli, calls } = fakeGwscli({
      'people get_user_profile': [{ stderr: 'Error: failed to obtain token source: no valid cached token found.', code: 1 }, { stdout: { emailAddress: OWNER } }],
      'drive search_files': NO_FILES,
    });
    assert.equal(failure(await gwscli.call('drive', 'search_files', { query: 'a' })).kind, 'not-signed-in');
    assert.equal((await gwscli.call('drive', 'search_files', { query: 'a' })).ok, true);
    assert.deepEqual(calls(), [PROFILE, PROFILE, ['drive', 'search_files', '--query=a']]);
  });
});

describe('finding gwscli', () => {
  it('reports not-installed without running anything when gwscli is missing', async () => {
    const empty = temporaryDirectory();
    assert.equal(findGwscli({ PATH: empty }), undefined);
    assert.equal(findGwscli({ Path: empty }), undefined);
    const { gwscli, calls } = fakeGwscli({}, { executable: undefined, env: { PATH: empty } });
    assert.equal(failure(await gwscli.call('drive', 'search_files')).kind, 'not-installed');
    const missing = createGwscli({ account: OWNER, executable: join(empty, 'gwscli') });
    assert.equal(failure(await missing.call('drive', 'search_files')).kind, 'not-installed');
    assert.deepEqual(calls(), []);
  });

  it('finds gwscli on PATH as npm installs it on this platform', async () => {
    const bin = temporaryDirectory();
    if (process.platform === 'win32') {
      // npm's shim cannot run without a shell; BellOx runs the launcher behind it with Node.
      writeFileSync(join(bin, 'gwscli.cmd'), '@exit /b 1\r\n');
      const launcher = join(bin, 'node_modules', '@googleworkspace', 'gwscli', 'bin');
      mkdirSync(launcher, { recursive: true });
      writeFileSync(join(launcher, 'gwscli.js'), `import(${JSON.stringify(pathToFileURL(FAKE_GWSCLI).href)});\n`);
    } else {
      writeFileSync(join(bin, 'gwscli'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_GWSCLI}" "$@"\n`);
      chmodSync(join(bin, 'gwscli'), 0o755);
    }
    const { calls, env } = fakeGwscli({ 'drive search_files': NO_FILES });
    const withoutPath = Object.fromEntries(Object.entries(env).filter(([name]) => name.toUpperCase() !== 'PATH'));
    const found = createGwscli({ account: OWNER, env: { ...withoutPath, PATH: bin } });
    assert.deepEqual(await found.call('drive', 'search_files', { query: 'x' }), { ok: true, value: { files: [] } });
    assert.deepEqual(calls(), [PROFILE, ['drive', 'search_files', '--query=x']]);
  });
});

describe('errors', () => {
  // The first and last messages are gwscli's own, as printed by 1.0.24; the
  // others wrap Google API errors the way gwscli wraps a failed tool call.
  const cases = [
    ['not-signed-in', 'Error: failed to obtain token source: no valid cached token found. Run `gwscli auth login drive search_files` before rerunning this command'],
    ['no-access', 'Error: failed calling tool "search_files" on server "drive": PERMISSION_DENIED: The caller does not have permission'],
    ['rate-limited', 'Error: failed calling tool "search_files" on server "drive": 403 rateLimitExceeded: Rate Limit Exceeded'],
    ['rate-limited', 'Error: failed calling tool "search_files" on server "drive": RESOURCE_EXHAUSTED (429)'],
    ['not-found', 'Error: failed calling tool "search_files" on server "drive": NOT_FOUND: File not found: abc.'],
    ['failed', 'Error: unknown flag: --bogus'],
  ];
  for (const [kind, stderr] of cases) {
    it(`maps ${stderr.slice(7, 60)}… to ${kind}`, async () => {
      const { gwscli } = fakeGwscli({ 'drive search_files': { stderr, code: 1 } });
      const error = failure(await gwscli.call('drive', 'search_files', { query: 'x' }));
      assert.equal(error.kind, kind);
      assert.equal(error.message, stderr.replace(/^Error: /, ''));
      assert.ok(error.hint);
      assert.equal(classify(stderr), kind);
    });
  }

  it('answers no confirmation prompt: stdin is closed, so gwscli fails at once', async () => {
    const { gwscli } = fakeGwscli({ 'drive copy_file': { confirm: true, stdout: { id: 'x' } } });
    assert.equal(failure(await gwscli.call('drive', 'copy_file', { fileId: 'F' })).kind, 'needs-approval');
  });

  it('fails on output that is not JSON', async () => {
    const { gwscli } = fakeGwscli({ 'drive search_files': { stdout: '# Markdown, not JSON' } });
    assert.equal(failure(await gwscli.call('drive', 'search_files')).kind, 'failed');
  });

  it('stops a call that runs past its time limit', async () => {
    const { gwscli } = fakeGwscli({ 'drive search_files': { hang: true } });
    const error = failure(await gwscli.call('drive', 'search_files', {}, 1_500));
    assert.deepEqual([error.kind, error.message], ['failed', 'gwscli drive search_files did not finish in time.']);
  });
});

describe('arguments', () => {
  it('passes each flag as --name=value, repeats lists and leaves out unset flags', () => {
    assert.deepEqual(
      toArgs('sheets', 'update_values', { range: 'A1', values: ['[1]', '[2]'], on: true, off: false, none: undefined, size: 5, text: '-x' }),
      ['sheets', 'update_values', '--range=A1', '--values=[1]', '--values=[2]', '--on', '--size=5', '--text=-x'],
    );
  });
});

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

// The wrapper's fixture-relative imports are the same layout as the journey.
test('native Google fixture permits distinct follow-ups but refuses a duplicate request marker', t => {
  const root = mkdtempSync(join(tmpdir(), 'bellox-google-replies-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'google/testing'), { recursive: true });
  copyFileSync(new URL('e2e-google.mjs', import.meta.url), join(root, 'e2e-google.mjs'));
  copyFileSync(new URL('../packages/bellox/src/google/testing/fake-gwscli.mjs', import.meta.url), join(root, 'google/testing/fake-gwscli.mjs'));
  const file = join(root, 'document.json');
  writeFileSync(file, JSON.stringify({ documentId: 'fixture-hub', comments: [{ commentId: 'original', replies: [] }] }));
  const send = marker => spawnSync(process.execPath, [join(root, 'e2e-google.mjs'), 'drive', 'add_comment_reply',
    '--fileId=fixture-hub', '--commentId=original', `--replyContent=PM-agent: answer\n\n[bellox-native:${marker}]`],
  { env: { FAKE_GWSCLI_DIR: root, BELLOX_E2E_NATIVE: '1' }, encoding: 'utf8', timeout: 5000 });
  assert.equal(send('01234567-89ab-cdef-0123-456789abcdef').status, 0);
  assert.equal(send('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee').status, 0);
  assert.notEqual(send('01234567-89ab-cdef-0123-456789abcdef').status, 0);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).comments[0].replies.length, 2);
});

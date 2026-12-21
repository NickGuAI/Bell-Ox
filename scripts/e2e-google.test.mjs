import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { OWNER_AUTHOR } from '../packages/bellox/src/google/testing/ownerIdentity.mjs';

test('setup Google fixture accepts email-only inserts, rejects names, and returns resolved names on reads', t => {
  const root = mkdtempSync(join(tmpdir(), 'bellox-google-people-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'google/testing'), { recursive: true });
  copyFileSync(new URL('e2e-google.mjs', import.meta.url), join(root, 'e2e-google.mjs'));
  copyFileSync(new URL('../packages/bellox/src/google/testing/fake-gwscli.mjs', import.meta.url), join(root, 'google/testing/fake-gwscli.mjs'));
  copyFileSync(new URL('../packages/bellox/src/google/testing/ownerIdentity.mjs', import.meta.url), join(root, 'google/testing/ownerIdentity.mjs'));
  const person = { personProperties: { email: 'owner@example.com', name: 'Owner' } };
  const document = { documentId: 'fixture-hub', tabs: [{ tabProperties: { tabId: 't.0', title: 'README' },
    documentTab: { body: { content: [{ paragraph: { elements: [{ person }] } }] } } }] };
  writeFileSync(join(root, 'scenario.json'), JSON.stringify({
    'docs update_doc': { stdout: { replies: [{}] } },
    'docs read_doc': { stdout: { content: document } },
  }));
  const call = (tool, ...flags) => spawnSync(process.execPath, [join(root, 'e2e-google.mjs'), 'docs', tool,
    '--documentId=fixture-hub', ...flags], { env: { FAKE_GWSCLI_DIR: root, BELLOX_E2E_NATIVE: '1' }, encoding: 'utf8', timeout: 5000 });
  const insert = personProperties => `--requests=${JSON.stringify({ insertPerson: { personProperties, location: { index: 1, tabId: 't.0' } } })}`;
  const emailOnly = call('update_doc', insert({ email: person.personProperties.email }));
  assert.equal(emailOnly.status, 0, emailOnly.stderr);
  for (const name of ['Owner', '']) {
    const rejected = call('update_doc', insert({ email: person.personProperties.email, name }));
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /Invalid requests\[0\]\.insertPerson: Insert person requests should not specify a name\./);
  }
  const read = call('read_doc');
  assert.equal(read.status, 0, read.stderr);
  assert.deepEqual(JSON.parse(read.stdout).content, document);
});

// The wrapper's fixture-relative imports are the same layout as the journey.
test('native Google fixture permits distinct follow-ups but refuses a duplicate request marker', t => {
  const root = mkdtempSync(join(tmpdir(), 'bellox-google-replies-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'google/testing'), { recursive: true });
  copyFileSync(new URL('e2e-google.mjs', import.meta.url), join(root, 'e2e-google.mjs'));
  copyFileSync(new URL('../packages/bellox/src/google/testing/fake-gwscli.mjs', import.meta.url), join(root, 'google/testing/fake-gwscli.mjs'));
  copyFileSync(new URL('../packages/bellox/src/google/testing/ownerIdentity.mjs', import.meta.url), join(root, 'google/testing/ownerIdentity.mjs'));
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

test('native Google fixture returns and stores the real insertComment receipt under a revision guard', t => {
  const root = mkdtempSync(join(tmpdir(), 'bellox-google-owner-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'google/testing'), { recursive: true });
  copyFileSync(new URL('e2e-google.mjs', import.meta.url), join(root, 'e2e-google.mjs'));
  for (const name of ['fake-gwscli.mjs', 'ownerIdentity.mjs']) {
    copyFileSync(new URL(`../packages/bellox/src/google/testing/${name}`, import.meta.url), join(root, 'google/testing', name));
  }
  const file = join(root, 'document.json');
  writeFileSync(file, JSON.stringify({ documentId: 'fixture-hub', revisionId: '2', tabs: [{
    tabProperties: { tabId: 't.0', title: 'README' }, documentTab: { body: { content: [{
      startIndex: 1, endIndex: 8, paragraph: { elements: [{ startIndex: 1, endIndex: 8, textRun: { content: 'README\n' } }] },
    }] } },
  }] }));
  const request = { insertComment: { content: 'BellOx-agent: Your Hub is connected.', range: { tabId: 't.0', startIndex: 1, endIndex: 2 } } };
  const write = revision => spawnSync(process.execPath, [join(root, 'e2e-google.mjs'), 'docs', 'update_doc',
    '--documentId=fixture-hub', `--writeControl=${JSON.stringify({ requiredRevisionId: revision })}`, `--requests=${JSON.stringify(request)}`],
  { env: { FAKE_GWSCLI_DIR: root, BELLOX_E2E_NATIVE: '1' }, encoding: 'utf8', timeout: 5000 });
  const result = write('2');
  assert.equal(result.status, 0, result.stderr);
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.replies.length, 1);
  assert.deepEqual(receipt.replies[0].errors, []);
  assert.deepEqual(receipt.replies[0].warnings, []);
  const thread = receipt.replies[0].api_replies[0].insertComment.commentThread;
  assert.deepEqual(thread.headPost.author, OWNER_AUTHOR);
  assert.equal(thread.headPost.content, request.insertComment.content);
  assert.equal(thread.status, 'OPEN');
  assert.deepEqual(receipt.writeControl, { requiredRevisionId: '3' });
  const stored = readFileSync(file, 'utf8');
  assert.deepEqual(JSON.parse(stored).comments, [{ ...thread, replies: [] }]);
  assert.ok(JSON.parse(stored).tabs[0].documentTab.commentAnchors[thread.anchorId]);
  assert.notEqual(write('2').status, 0, 'A stale revision must fail');
  assert.equal(readFileSync(file, 'utf8'), stored);
});

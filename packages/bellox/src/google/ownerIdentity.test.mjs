import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { bindOwnerIdentity, readOwnerIdentity } from '../../dist/google/ownerIdentity.js';
import { hubStore } from '../../dist/google/hub.js';
import { readAllowedAuthors } from '../../dist/google/access.js';
import { OWNER, cleanup, fakeGwscli, temporaryDirectory } from './testing/fake.mjs';
import { OWNER_AUTHOR, OWNER_USER, ownerCommentReceipt } from './testing/ownerIdentity.mjs';

after(cleanup);
const HUB = { account: OWNER, id: 'HUB1', filled: true };
const identityPath = home => join(home, 'google', 'owner-identity.json');
const saved = home => JSON.parse(readFileSync(identityPath(home), 'utf8'));
const requests = calls => calls.filter(([service, tool]) => service === 'docs' && tool === 'update_doc');
const paragraph = (text, extra = {}) => ({ paragraph: {
  elements: [{ startIndex: 1, textRun: { content: text } }], ...extra,
} });
const document = (listed = true) => ({ documentId: HUB.id, revisionId: 'fixture-revision-1', tabs: [{
  tabProperties: { tabId: 't.readme', title: 'README' },
  documentTab: { body: { content: [
    paragraph('Who may trigger agents\n', { paragraphStyle: { namedStyleType: 'HEADING_2' } }),
    ...(listed ? [paragraph('Owner\n', { bullet: { listId: 'fixture-list' } })] : []),
    paragraph('Tabs\n', { paragraphStyle: { namedStyleType: 'HEADING_2' } }),
  ] } },
}] });
const scenario = (extra = {}) => ({
  'docs read_doc': { stdout: { content: document() } },
  'docs update_doc': { insertComment: true },
  ...extra,
});
async function homeWithHub(hub = HUB) {
  const home = temporaryDirectory();
  if (hub) await hubStore(home).write(hub);
  return home;
}
const rejectsCode = (operation, code) => assert.rejects(operation, error => error.code === code);

describe('owner identity from the direct Docs comment write', () => {
  it('binds the real nested receipt, keeps it private, and reuses it without another write', async () => {
    const home = await homeWithHub();
    const fake = fakeGwscli(scenario());
    assert.equal(await readOwnerIdentity(home, HUB), undefined);
    assert.deepEqual(await bindOwnerIdentity(home, fake.gwscli), { bound: true, reused: false });
    assert.deepEqual(saved(home), { version: 1, account: OWNER, hubId: HUB.id, status: 'bound',
      user: OWNER_USER, commentId: 'fixture-owner-binding', postId: 'fixture-owner-post' });
    assert.equal(statSync(identityPath(home)).mode & 0o777, 0o600);
    assert.deepEqual(await readOwnerIdentity(home, HUB), { account: OWNER, user: OWNER_USER });
    const [write] = requests(fake.calls());
    assert.ok(write.includes('--writeControl={"requiredRevisionId":"fixture-revision-1"}'));
    const request = JSON.parse(write.find(arg => arg.startsWith('--requests=')).slice(11));
    assert.match(request.insertComment.content, /^BellOx-agent: /);
    assert.deepEqual(request.insertComment.range, { tabId: 't.readme', startIndex: 1, endIndex: 2 });
    assert.deepEqual(await bindOwnerIdentity(home, fake.gwscli), { bound: true, reused: true });
    assert.equal(requests(fake.calls()).length, 1);
  });

  it('binds a valid comment and exact owner user without an optional post ID, then reuses without writing', async () => {
    const home = await homeWithHub();
    const receipt = ownerCommentReceipt('BellOx-agent: setup');
    delete receipt.replies[0].api_replies[0].insertComment.commentThread.headPost.postId;
    const first = fakeGwscli(scenario({ 'docs update_doc': { stdout: receipt } }));
    assert.deepEqual(await bindOwnerIdentity(home, first.gwscli), { bound: true, reused: false });
    assert.deepEqual(saved(home), { version: 1, account: OWNER, hubId: HUB.id, status: 'bound',
      user: OWNER_USER, commentId: 'fixture-owner-binding' });
    assert.deepEqual(await readOwnerIdentity(home, HUB), { account: OWNER, user: OWNER_USER });
    assert.equal(requests(first.calls()).length, 1);
    const retry = fakeGwscli(scenario());
    assert.deepEqual(await bindOwnerIdentity(home, retry.gwscli), { bound: true, reused: true });
    assert.equal(requests(retry.calls()).length, 0);
  });

  it('saves intent before the write and never replays a lost receipt or trusts a later comment read', async () => {
    const home = await homeWithHub();
    const fake = fakeGwscli(scenario());
    const google = { account: OWNER, async call(service, tool, ...args) {
      if (service === 'docs' && tool === 'update_doc') {
        assert.deepEqual(saved(home), { version: 1, account: OWNER, hubId: HUB.id, status: 'pending' });
        return { ok: false, error: { kind: 'failed', message: 'Response lost', hint: '' } };
      }
      return fake.gwscli.call(service, tool, ...args);
    } };
    await rejectsCode(bindOwnerIdentity(home, google), 'owner-identity-uncertain');
    const bytes = readFileSync(identityPath(home), 'utf8');
    const doc = document();
    doc.comments = [ownerCommentReceipt('BellOx-agent: copied text').replies[0].api_replies[0].insertComment.commentThread];
    const retry = fakeGwscli(scenario({ 'docs read_doc': { stdout: { content: doc } } }));
    await rejectsCode(bindOwnerIdentity(home, retry.gwscli), 'owner-identity-uncertain');
    await rejectsCode(readOwnerIdentity(home, HUB), 'owner-identity-uncertain');
    assert.deepEqual(retry.calls(), []);
    assert.equal(readFileSync(identityPath(home), 'utf8'), bytes);
  });

  const invalidReceipts = {
    'missing direct receipt': () => ({}),
    'a read response with an apparently matching comment': receipt => ({ content: { comments: [receipt.replies[0].api_replies[0].insertComment.commentThread] } }),
    'an API error alongside a receipt': receipt => { receipt.replies[0].errors.push('write failed'); return receipt; },
    'multiple API receipts': receipt => { receipt.replies[0].api_replies.push(receipt.replies[0].api_replies[0]); return receipt; },
    'only a matching display name': receipt => { receipt.replies[0].api_replies[0].insertComment.commentThread.headPost.author = { displayName: 'Owner' }; return receipt; },
    'a different identity namespace': receipt => { receipt.replies[0].api_replies[0].insertComment.commentThread.headPost.author.user = OWNER_USER.replace('users/', 'people/'); return receipt; },
    'a contradictory account': receipt => { receipt.replies[0].api_replies[0].insertComment.commentThread.headPost.author.emailAddress = 'other@example.com'; return receipt; },
    'an explicitly different writer': receipt => { receipt.replies[0].api_replies[0].insertComment.commentThread.headPost.author.me = false; return receipt; },
    'an anonymous writer': receipt => { receipt.replies[0].api_replies[0].insertComment.commentThread.headPost.author.anonymous = true; return receipt; },
  };
  for (const [name, mutate] of Object.entries(invalidReceipts)) {
    it(`leaves pending proof for ${name}`, async () => {
      const home = await homeWithHub();
      const fake = fakeGwscli(scenario({ 'docs update_doc': { stdout: mutate(ownerCommentReceipt('BellOx-agent: setup')) } }));
      await rejectsCode(bindOwnerIdentity(home, fake.gwscli), 'owner-identity-uncertain');
      assert.equal(saved(home).status, 'pending');
      await rejectsCode(bindOwnerIdentity(home, fake.gwscli), 'owner-identity-uncertain');
      assert.equal(requests(fake.calls()).length, 1);
    });
  }

  it('requires a completed Hub; README edits cannot remove the authenticated owner, including when reusing proof', async () => {
    for (const hub of [null, { ...HUB, filled: false }]) {
      const home = await homeWithHub(hub), fake = fakeGwscli(scenario());
      await rejectsCode(bindOwnerIdentity(home, fake.gwscli), 'setup-required');
      assert.deepEqual(fake.calls(), []);
    }
    const home = await homeWithHub();
    assert.equal(existsSync(identityPath(home)), false);
    const removed = fakeGwscli(scenario({ 'docs read_doc': { stdout: { content: document(false) } } }));
    assert.deepEqual(await bindOwnerIdentity(home, removed.gwscli), { bound: true, reused: false });
    const bytes = readFileSync(identityPath(home), 'utf8');
    assert.deepEqual(await bindOwnerIdentity(home, removed.gwscli), { bound: true, reused: true });
    assert.equal(requests(removed.calls()).length, 1);
    assert.equal(readFileSync(identityPath(home), 'utf8'), bytes);
  });

  it('completes after a post-write README edit: README content cannot revoke the owner', async () => {
    const home = await homeWithHub();
    const fake = fakeGwscli(scenario({ 'docs read_doc': [
      { stdout: { content: document() } }, { stdout: { content: document(false) } },
    ] }));
    assert.deepEqual(await bindOwnerIdentity(home, fake.gwscli), { bound: true, reused: false });
    assert.equal(saved(home).status, 'bound');
    assert.equal(requests(fake.calls()).length, 1);
  });

  it('rejects a changed signed-in account before reuse', async () => {
    const home = await homeWithHub();
    await bindOwnerIdentity(home, fakeGwscli(scenario()).gwscli);
    const fake = fakeGwscli(scenario({ 'people get_user_profile': { stdout: { emailAddress: 'other@example.com', name: 'Owner' } } }));
    await rejectsCode(bindOwnerIdentity(home, fake.gwscli), 'owner-mismatch');
    assert.equal(requests(fake.calls()).length, 0);
  });

  it('exposes only saved proof to access reads; README edits cannot remove the owner', async () => {
    const home = await homeWithHub();
    const fake = fakeGwscli(scenario());
    const before = await readAllowedAuthors(home, fake.gwscli);
    assert.equal(before.ok, true);
    assert.equal(before.value.ownerIdentity, undefined);
    assert.equal(requests(fake.calls()).length, 0);
    await bindOwnerIdentity(home, fake.gwscli);
    const bound = await readAllowedAuthors(home, fake.gwscli);
    assert.deepEqual(bound.value.ownerIdentity, { account: OWNER, user: OWNER_USER });
    assert.deepEqual(bound.value.authors, ['Owner']);
    assert.equal(bound.value.owner, 'Owner');
    const removed = fakeGwscli(scenario({ 'docs read_doc': { stdout: { content: document(false) } } }));
    assert.deepEqual((await readAllowedAuthors(home, removed.gwscli)).value.authors, ['Owner']);
    assert.equal(requests(removed.calls()).length, 0);
    const wrong = fakeGwscli(scenario({ 'people get_user_profile': { stdout: { emailAddress: 'other@example.com', name: 'Owner' } } }));
    assert.equal((await readAllowedAuthors(home, wrong.gwscli)).error.kind, 'wrong-account');
  });

  it('keeps damaged and mismatched proof unchanged and calls no Google API', async () => {
    const bound = { version: 1, account: OWNER, hubId: HUB.id, status: 'bound',
      user: OWNER_AUTHOR.user, commentId: 'comment', postId: 'post' };
    for (const [bytes, code] of [
      ['{', 'owner-identity-invalid'],
      [JSON.stringify({ ...bound, hubId: 'OTHER_HUB' }), 'owner-identity-mismatch'],
      [JSON.stringify({ ...bound, account: 'other@example.com' }), 'owner-identity-mismatch'],
    ]) {
      const home = await homeWithHub();
      writeFileSync(identityPath(home), bytes, { mode: 0o600 });
      const fake = fakeGwscli(scenario());
      await rejectsCode(bindOwnerIdentity(home, fake.gwscli), code);
      await rejectsCode(readOwnerIdentity(home, HUB), code);
      assert.equal(readFileSync(identityPath(home), 'utf8'), bytes);
      assert.deepEqual(fake.calls(), []);
    }
  });
});

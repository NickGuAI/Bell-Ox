// Retain the shared gwscli call logger and the stateful PM Docs fixture.
// This wrapper adds only replies and an explicit upload outage.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.env.FAKE_GWSCLI_DIR;
const [service, tool, ...flags] = process.argv.slice(2);
const command = `${service} ${tool}`;
const file = join(root, 'document.json');
const value = key => flags.find(flag => flag.startsWith(`--${key}=`))?.slice(key.length + 3);
if (!existsSync(file)) {
  await import('./google/testing/fake-gwscli.mjs');
} else if (service === 'docs') {
  await import('./pm/testing/gwscli.mjs');
} else {
  let reply;
  if (command === 'people get_user_profile') reply = { stdout: { emailAddress: 'owner@example.com', name: 'Owner' } };
  else if (command === 'drive add_comment_reply') {
    const document = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(value('fileId'), document.documentId);
    const thread = document.comments.find(thread => thread.commentId === value('commentId'));
    assert.ok(thread);
    assert.equal(thread.replies.length, 0, 'The product must not post twice');
    const post = { postId: 'fixture-posted-answer', content: value('replyContent'),
      author: { displayName: 'Owner', me: true }, createTime: new Date().toISOString() };
    thread.replies.push(post);
    writeFileSync(file, JSON.stringify(document));
    reply = { stdout: post };
  } else if (service === 'drive' && existsSync(join(root, 'upload-outage'))) {
    reply = { code: 1, stderr: 'Error: UNAVAILABLE: deliberate fixture upload outage' };
  } else if (command === 'drive get_file_metadata') {
    // A repeated bellox setup checks the saved BellOx folder and Hub by ID.
    const id = value('fileId');
    const document = JSON.parse(readFileSync(file, 'utf8'));
    const files = {
      'fixture-folder': { title: 'BellOx', mimeType: 'application/vnd.google-apps.folder', parentId: 'root', owner: 'owner@example.com' },
      [document.documentId]: { title: 'BellOx Hub', mimeType: 'application/vnd.google-apps.document', parentId: 'fixture-folder' },
    };
    reply = files[id] ? { stdout: { id, ...files[id], trashed: false } } : { code: 1, stderr: `Error: NOT_FOUND: File not found: ${id}.` };
  } else throw new Error(`Unexpected journey Google command ${command}`);
  writeFileSync(join(root, 'scenario.json'), JSON.stringify({ [command]: reply }));
  await import('./google/testing/fake-gwscli.mjs');
}

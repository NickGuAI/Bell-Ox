// Retain the shared gwscli call logger and the stateful PM Docs fixture.
// Native mode extends Docs mutations; the shared logger and legacy fixture stay in use.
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
} else if (service === 'docs' && process.env.BELLOX_E2E_NATIVE !== '1') {
  await import('./pm/testing/gwscli.mjs');
} else {
  let reply;
  if (command === 'people get_user_profile') reply = { stdout: { emailAddress: 'owner@example.com', name: 'Owner' } };
  else if (command === 'docs read_doc') {
    const document = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(value('documentId'), document.documentId);
    reply = { stdout: { content: document } };
  } else if (command === 'docs update_doc') {
    const document = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(value('documentId'), document.documentId);
    if (value('writeControl')) assert.equal(JSON.parse(value('writeControl')).requiredRevisionId, document.revisionId);
    const replies = [];
    for (const flag of flags.filter(flag => flag.startsWith('--requests='))) {
      const request = JSON.parse(flag.slice('--requests='.length));
      if (request.addDocumentTab) {
        const properties = request.addDocumentTab.tabProperties;
        assert.equal(properties.tabId, undefined, 'Google assigns the tab ID');
        const tabId = `t.fixture-${document.tabs.length}`;
        document.tabs.push({ tabProperties: { ...properties, tabId }, documentTab: { body: { content: [
          { paragraph: { elements: [{ textRun: { content: '' } }] } },
        ] } } });
        replies.push({ addDocumentTab: { tabProperties: { ...properties, tabId } } });
      } else if (request.insertText) {
        const { location, text } = request.insertText;
        assert.equal(location.index, 1);
        const tab = document.tabs.find(tab => tab.tabProperties.tabId === location.tabId);
        assert.ok(tab);
        const previous = tab.documentTab.body.content.flatMap(block => block.paragraph?.elements ?? [])
          .map(element => element.textRun?.content ?? '').join('');
        const lines = (text + previous).split('\n');
        tab.documentTab.body.content = lines.map((line, index) => ({ paragraph: { elements: [
          { textRun: { content: line + (index < lines.length - 1 ? '\n' : '') } },
        ] } }));
      } else if (request.updateParagraphStyle) {
        const { range, paragraphStyle, fields } = request.updateParagraphStyle;
        assert.equal(fields, 'namedStyleType');
        assert.match(paragraphStyle.namedStyleType, /^HEADING_[34]$/);
        assert.ok(document.tabs.some(tab => tab.tabProperties.tabId === range.tabId));
        assert.ok(range.startIndex >= 1 && range.endIndex > range.startIndex);
      } else throw new Error(`Unsupported native Docs mutation: ${Object.keys(request).join(',')}`);
    }
    document.revisionId = String(Number(document.revisionId) + 1);
    writeFileSync(file, JSON.stringify(document));
    reply = { stdout: { documentId: document.documentId, replies } };
  } else if (command === 'drive get_file_metadata' && process.env.BELLOX_E2E_NATIVE === '1') {
    const id = value('fileId');
    assert.ok(['fixture-folder', 'fixture-hub'].includes(id));
    reply = { stdout: { id, title: id === 'fixture-folder' ? 'BellOx' : 'BellOx Hub',
      mimeType: `application/vnd.google-apps.${id === 'fixture-folder' ? 'folder' : 'document'}`,
      parentId: id === 'fixture-folder' ? 'root' : 'fixture-folder', owner: 'owner@example.com', trashed: false } };
  } else if (command === 'drive add_comment_reply') {
    const document = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(value('fileId'), document.documentId);
    const thread = document.comments.find(thread => thread.commentId === value('commentId'));
    assert.ok(thread);
    if (process.env.BELLOX_E2E_NATIVE === '1') {
      const marker = /\[bellox-native:[a-f0-9-]+\]$/.exec(value('replyContent'))?.[0];
      assert.ok(marker, 'Every reply needs its native request marker');
      assert.ok(!document.comments.some(item => item.replies.some(post => post.content?.includes(marker))),
        'The product must not post the same request twice, even in another thread');
    } else assert.equal(thread.replies.length, 0, 'The product must not post twice');
    const post = { postId: process.env.BELLOX_E2E_NATIVE === '1' ? `fixture-posted-${thread.replies.length}` : 'fixture-posted-answer', content: value('replyContent'),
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

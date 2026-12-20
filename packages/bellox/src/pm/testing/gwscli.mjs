// Dynamic Docs state for the PM CLI fixture; output and call recording stay with
// the Google adapter's shared stand-in. This process never contacts Google.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.env.FAKE_GWSCLI_DIR;
const [service, tool, ...flags] = process.argv.slice(2);
const file = join(dir, 'document.json');
const document = JSON.parse(readFileSync(file, 'utf8'));
const value = (name) => flags.find(flag => flag.startsWith(`--${name}=`))?.slice(name.length + 3);
const command = `${service} ${tool}`;
let reply;
if (command === 'people get_user_profile') {
  reply = { stdout: { emailAddress: 'owner@example.com', name: 'Fixture owner' } };
} else if (service === 'docs' && existsSync(join(dir, 'denied'))) {
  reply = { stderr: 'Error: PERMISSION_DENIED: fixture Hub access refused', code: 1 };
} else if (command === 'docs read_doc') {
  assert.equal(value('documentId'), 'fixture-hub');
  reply = { stdout: { content: document } };
} else if (command === 'drive add_comment_reply' && existsSync(join(dir, 'replies-enabled'))) {
  assert.equal(value('fileId'), 'fixture-hub');
  const thread = document.comments.find(item => item.commentId === value('commentId'));
  assert.ok(thread);
  assert.equal(thread.replies?.length ?? 0, 0, 'fixture refuses a duplicate Google reply');
  const content = value('replyContent');
  assert.ok(content);
  const post = { postId: 'fixture-agent-reply', content, authorName: 'Fixture owner',
    author: { displayName: 'Fixture owner', me: true }, createTime: '2026-01-01T00:00:02Z' };
  thread.replies = [post];
  writeFileSync(file, JSON.stringify(document));
  reply = { stdout: post };
} else if (command === 'docs update_doc') {
  assert.equal(value('documentId'), 'fixture-hub');
  const revision = value('writeControl');
  if (revision) assert.equal(JSON.parse(revision).requiredRevisionId, document.revisionId);
  for (const flag of flags.filter(flag => flag.startsWith('--requests='))) {
    const request = JSON.parse(flag.slice('--requests='.length));
    if (request.addDocumentTab) {
      const properties = request.addDocumentTab.tabProperties;
      assert.equal(document.tabs.some(tab => tab.tabProperties.tabId === properties.tabId), false);
      document.tabs.push({ tabProperties: properties, documentTab: { body: { content: [
        { paragraph: { elements: [{ textRun: { content: '' } }] } },
      ] } } });
    } else if (request.insertText) {
      const { location, text } = request.insertText;
      assert.equal(location.index, 1);
      const tab = document.tabs.find(tab => tab.tabProperties.tabId === location.tabId);
      assert.ok(tab);
      const previous = tab.documentTab.body.content.flatMap(block => block.paragraph.elements)
        .map(element => element.textRun.content).join('');
      // Docs puts each line in its own paragraph. A routing line and the
      // Project introduction must remain separate even in the same insert.
      const lines = (text + previous).split('\n');
      tab.documentTab.body.content = lines.map((line, index) => ({ paragraph: {
        elements: [{ textRun: { content: line + (index < lines.length - 1 ? '\n' : '') } }],
      } }));
    } else if (request.updateDocumentTabProperties) {
      const { tabProperties, fields } = request.updateDocumentTabProperties;
      assert.equal(fields, 'title');
      const tab = document.tabs.find(tab => tab.tabProperties.tabId === tabProperties.tabId);
      assert.ok(tab);
      tab.tabProperties.title = tabProperties.title;
    } else {
      throw new Error(`Unexpected PM Docs request: ${Object.keys(request).join(',')}`);
    }
  }
  document.revisionId = String(Number(document.revisionId) + 1);
  writeFileSync(file, JSON.stringify(document));
  reply = { stdout: { documentId: 'fixture-hub', replies: [] } };
} else {
  reply = { stderr: `Error: unexpected PM Google command ${command}`, code: 64 };
}
writeFileSync(join(dir, 'scenario.json'), JSON.stringify({ [command]: reply }));
await import('../../google/testing/fake-gwscli.mjs');

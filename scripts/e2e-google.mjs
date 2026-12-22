// Retain the shared gwscli call logger. Native mode is the only Docs fixture;
// the runtime PM's stateful Docs fixture left with the HappyHerd runtime.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.env.FAKE_GWSCLI_DIR;
const [service, tool, ...flags] = process.argv.slice(2);
const command = `${service} ${tool}`;
const value = key => flags.find(flag => flag.startsWith(`--${key}=`))?.slice(key.length + 3);
const docId = value('documentId');
if (docId) assert.match(docId, /^[a-zA-Z0-9._-]+$/);
const file = join(root, docId && docId !== 'fixture-hub' ? `document-${docId}.json` : 'document.json');
const metadataFile = join(root, 'pm-metadata.json');
const clone = value => globalThis.structuredClone(value);

const tabsOf = tabs => (tabs ?? []).flatMap(tab => [tab, ...tabsOf(tab.childTabs)]);
const textFields = new Set(['backgroundColor', 'baselineOffset', 'bold', 'fontSize', 'foregroundColor',
  'italic', 'link', 'smallCaps', 'strikethrough', 'underline', 'weightedFontFamily']);
const paragraphFields = new Set(['alignment', 'avoidWidowAndOrphan', 'borderBetween', 'borderBottom',
  'borderLeft', 'borderRight', 'borderTop', 'direction', 'indentEnd', 'indentFirstLine',
  'indentStart', 'keepTogether', 'keepWithNext', 'lineSpacing', 'namedStyleType', 'pageBreakBefore',
  'shading', 'spaceAbove', 'spaceBelow', 'spacingMode', 'tabStops']);
const fieldsOf = (fields, allowed) => {
  assert.equal(typeof fields, 'string');
  const keys = fields.split(',');
  assert.ok(keys.length && keys.every(key => allowed.has(key)), 'Unsupported style field');
  return keys;
};

// Docs uses UTF-16 indices; a person chip occupies one element. Preserve both
// through edits, then rebuild indexed paragraphs, nested bullets and styles.
// The fixture models the API independently of the product renderer.
function applyPresentation(tab, request) {
  assert.ok(tab, 'The requested Docs tab must exist');
  const blocks = tab.documentTab.body.content;
  assert.ok(blocks.every(block => block.sectionBreak || block.paragraph), 'Only text presentation tabs are supported');
  const chars = blocks.flatMap(block => (block.paragraph?.elements ?? []).flatMap(element => {
    assert.ok(element.textRun || element.person, 'Presentation edits cannot discard unknown elements');
    return (element.textRun?.content ?? '\ufffc').split('').map(text => ({ text,
      ...(element.person ? { person: clone(element.person) } : {}),
      style: clone(element.textRun?.textStyle ?? {}),
      paragraph: clone(block.paragraph.paragraphStyle ?? {}),
      bullet: clone(block.paragraph.bullet),
    }));
  }));
  if (!chars.length) chars.push({ text: '\n', style: {}, paragraph: {} });
  assert.equal(chars.at(-1).text, '\n', 'Docs retains its final paragraph newline');
  const operation = request.insertText ?? request.insertPerson ?? request.deleteContentRange ?? request.updateTextStyle
    ?? request.updateParagraphStyle ?? request.createParagraphBullets ?? request.deleteParagraphBullets;
  assert.ok(operation, `Unsupported native Docs mutation: ${Object.keys(request).join(',')}`);
  const location = operation.location ?? operation.range;
  assert.equal(location.tabId, tab.tabProperties.tabId);
  if (request.insertText || request.insertPerson) {
    const { index } = location;
    assert.ok(Number.isInteger(index) && index >= 1 && index <= chars.length, 'Insert index must be inside the tab');
    let person;
    if (request.insertPerson) {
      assert.deepEqual(Object.keys(operation.personProperties), ['email'], 'Person inserts must contain only an email');
      assert.equal(operation.personProperties.email, 'owner@example.com');
      // Google resolves the name; the product must never send one.
      person = { personProperties: { ...operation.personProperties, name: 'Owner' } };
    } else assert.equal(typeof operation.text, 'string');
    const inherited = chars[index - 1];
    chars.splice(index - 1, 0, ...(person ? '\ufffc' : operation.text).split('').map(text => ({ text,
      ...(person ? { person } : {}),
      style: clone(inherited.style), paragraph: clone(inherited.paragraph),
      bullet: clone(inherited.bullet),
    })));
  } else {
    const { startIndex, endIndex } = location;
    assert.ok(Number.isInteger(startIndex) && Number.isInteger(endIndex)
      && startIndex >= 1 && endIndex > startIndex && endIndex <= chars.length + 1, 'Range must be inside the tab');
    if (request.deleteContentRange) {
      assert.ok(endIndex <= chars.length, 'The final Docs newline cannot be deleted');
      chars.splice(startIndex - 1, endIndex - startIndex);
    } else if (request.updateTextStyle) {
      const { textStyle, fields } = operation;
      const keys = fieldsOf(fields, textFields);
      if (textStyle.link) assert.equal(typeof textStyle.link.url, 'string');
      if (textStyle.weightedFontFamily) assert.equal(typeof textStyle.weightedFontFamily.fontFamily, 'string');
      for (const char of chars.slice(startIndex - 1, endIndex - 1)) {
        for (const key of keys) {
          if (key in textStyle) char.style[key] = clone(textStyle[key]);
          else delete char.style[key];
        }
      }
    } else {
      if (request.updateParagraphStyle) {
        fieldsOf(operation.fields, paragraphFields);
        if (operation.paragraphStyle.namedStyleType) {
          assert.match(operation.paragraphStyle.namedStyleType, /^(NORMAL_TEXT|TITLE|SUBTITLE|HEADING_[1-6])$/);
        }
      } else if (request.createParagraphBullets) assert.ok(['BULLET_DISC_CIRCLE_SQUARE', 'NUMBERED_DIGIT_ALPHA_ROMAN',
        'NUMBERED_DECIMAL_NESTED', 'NUMBERED_DECIMAL_ALPHA_ROMAN'].includes(operation.bulletPreset),
      'Unsupported bullet preset');
      const starts = [0, ...chars.flatMap((char, index) => char.text === '\n' && index + 1 < chars.length ? [index + 1] : [])];
      // Removing list indentation changes later indices, so visit backwards.
      for (let n = starts.length - 1; n >= 0; n--) {
        const start = starts[n], end = starts[n + 1] ?? chars.length;
        if (end <= startIndex - 1 || start >= endIndex - 1) continue;
        if (request.updateParagraphStyle) {
          for (const char of chars.slice(start, end)) {
            for (const key of operation.fields.split(',')) {
              if (key in operation.paragraphStyle) char.paragraph[key] = clone(operation.paragraphStyle[key]);
              else delete char.paragraph[key];
            }
          }
        } else if (request.deleteParagraphBullets) {
          for (const char of chars.slice(start, end)) delete char.bullet;
        } else {
          let depth = 0;
          while (chars[start + depth]?.text === '\t') depth++;
          for (const char of chars.slice(start, end)) {
            char.bullet = { listId: `fixture-list-${location.tabId}-${startIndex}`, nestingLevel: depth };
          }
          chars.splice(start, depth);
        }
      }
    }
  }
  const content = blocks.filter(block => block.sectionBreak);
  let start = 0;
  while (start < chars.length) {
    let end = start;
    while (end < chars.length && chars[end++].text !== '\n') { /* Find this paragraph's end. */ }
    const elements = [];
    for (let at = start; at < end; at++) {
      const char = chars[at], last = elements.at(-1);
      if (char.person) {
        elements.push({ startIndex: at + 1, endIndex: at + 2, person: clone(char.person) });
      } else if (last?.textRun && JSON.stringify(last.textRun.textStyle) === JSON.stringify(char.style)) {
        last.textRun.content += char.text; last.endIndex = at + 2;
      } else elements.push({ startIndex: at + 1, endIndex: at + 2,
        textRun: { content: char.text, textStyle: char.style } });
    }
    content.push({ startIndex: start + 1, endIndex: end + 1, paragraph: {
      elements, paragraphStyle: chars[start].paragraph,
      ...(chars[start].bullet ? { bullet: chars[start].bullet } : {}),
    } });
    start = end;
  }
  tab.documentTab.body.content = content;
}

const readDocument = () => JSON.parse(readFileSync(file, 'utf8'));

if (!existsSync(file)) {
  await import('./google/testing/fake-gwscli.mjs');
  if (process.env.BELLOX_E2E_NATIVE === '1' && command === 'drive create_file'
    && value('contentMimeType') === 'application/vnd.google-apps.document' && !process.exitCode) {
    const scenario = JSON.parse(readFileSync(join(root, 'scenario.json'), 'utf8'));
    const created = [scenario[command]].flat().find(reply => reply.stdout?.mimeType === value('contentMimeType'));
    assert.ok(created?.stdout?.id, 'Native document creation needs its Drive receipt');
    writeFileSync(file, JSON.stringify({ documentId: created.stdout.id, revisionId: '1', comments: [], tabs: [{
      tabProperties: { tabId: 't.0', title: 'Tab 1' },
      documentTab: { body: { content: [{ startIndex: 1, endIndex: 2,
        paragraph: { elements: [{ startIndex: 1, endIndex: 2, textRun: { content: '\n' } }] } }] } },
    }] }));
  }
} else if (service === 'docs' && process.env.BELLOX_E2E_NATIVE !== '1') {
  // The runtime PM's Docs fixture left with the HappyHerd runtime.
  throw new Error('The journey runs the native Docs fixture: set BELLOX_E2E_NATIVE=1.');
} else {
  let reply;
  if (command === 'people get_user_profile') reply = { stdout: { emailAddress: 'owner@example.com', name: 'Owner' } };
  else if (command === 'drive search_files' && process.env.BELLOX_E2E_NATIVE === '1') {
    assert.ok(value('query')?.includes("parentId = 'fixture-folder'"));
    const metadata = existsSync(metadataFile) ? JSON.parse(readFileSync(metadataFile, 'utf8')) : undefined;
    reply = { stdout: { files: metadata && value('query').includes(metadata.title) ? [metadata] : [] } };
  } else if (command === 'drive get_file_permissions' && process.env.BELLOX_E2E_NATIVE === '1') {
    assert.ok(['fixture-folder', 'fixture-hub', 'fixture-pm'].includes(value('fileId')));
    reply = { stdout: { permissions: [{ type: 'user', role: 'owner', emailAddress: 'owner@example.com' }] } };
  } else if (command === 'drive create_file' && process.env.BELLOX_E2E_NATIVE === '1') {
    assert.equal(value('contentMimeType'), 'application/vnd.google-apps.document');
    assert.equal(value('parentId'), 'fixture-folder');
    assert.match(value('title'), /^BellOx PM project-a \[[a-f0-9]{24}\]$/);
    assert.ok(!existsSync(metadataFile), 'The journey must create only one private PM Doc');
    const metadata = { id: 'fixture-pm', title: value('title'), mimeType: value('contentMimeType'),
      parentId: 'fixture-folder', owner: 'owner@example.com', trashed: false };
    writeFileSync(metadataFile, JSON.stringify(metadata));
    writeFileSync(join(root, 'document-fixture-pm.json'), JSON.stringify({ documentId: metadata.id, revisionId: '1', comments: [], tabs: [{
      tabProperties: { tabId: 't.pm', title: 'PM' }, documentTab: { body: { content: [{ startIndex: 1, endIndex: 2,
        paragraph: { elements: [{ startIndex: 1, endIndex: 2, textRun: { content: '\n' } }] } }] } },
    }] }));
    reply = { stdout: metadata };
  } else if (command === 'docs read_doc') {
    const document = readDocument();
    assert.equal(value('documentId'), document.documentId);
    reply = { stdout: { content: document } };
  } else if (command === 'docs update_doc') {
    const document = readDocument();
    assert.equal(value('documentId'), document.documentId);
    if (value('writeControl')) assert.equal(JSON.parse(value('writeControl')).requiredRevisionId, document.revisionId);
    const replies = [];
    for (const flag of flags.filter(flag => flag.startsWith('--requests='))) {
      const request = JSON.parse(flag.slice('--requests='.length));
      if (request.addDocumentTab) {
        const properties = request.addDocumentTab.tabProperties;
        assert.equal(properties.tabId, undefined, 'Google assigns the tab ID');
        const parent = properties.parentTabId ? tabsOf(document.tabs).find(tab => tab.tabProperties.tabId === properties.parentTabId) : undefined;
        assert.ok(!properties.parentTabId || parent, 'The parent tab must exist');
        const siblings = parent ? (parent.childTabs ??= []) : document.tabs;
        const tabId = `t.fixture-${tabsOf(document.tabs).length}`;
        const index = properties.index ?? siblings.length;
        assert.ok(Number.isInteger(index) && index >= 0 && index <= siblings.length);
        siblings.splice(index, 0, { tabProperties: { ...properties, tabId }, documentTab: { body: { content: [
          { startIndex: 1, endIndex: 2, paragraph: { elements: [{ startIndex: 1, endIndex: 2, textRun: { content: '\n' } }] } },
        ] } } });
        replies.push({ addDocumentTab: { tabProperties: { ...properties, tabId } } });
      } else if (request.updateDocumentTabProperties) {
        const { tabProperties, fields } = request.updateDocumentTabProperties;
        assert.equal(fields, 'title');
        const tab = tabsOf(document.tabs).find(tab => tab.tabProperties.tabId === tabProperties.tabId);
        assert.ok(tab, 'The renamed tab must exist');
        tab.tabProperties.title = tabProperties.title;
        replies.push({});
      } else if (request.insertComment) {
        const { ownerCommentReceipt } = await import('./google/testing/ownerIdentity.mjs');
        assert.ok(value('writeControl'), 'Owner binding requires the current document revision');
        const { content, range } = request.insertComment;
        const tab = tabsOf(document.tabs).find(tab => tab.tabProperties.tabId === range.tabId);
        assert.equal(tab?.tabProperties.title, 'README');
        assert.ok(Number.isSafeInteger(range.startIndex) && range.startIndex >= 1 && range.endIndex > range.startIndex);
        assert.match(content, /^BellOx-agent: /);
        const receipt = ownerCommentReceipt(content, String(Number(document.revisionId) + 1));
        const thread = receipt.replies[0].api_replies[0].insertComment.commentThread;
        document.comments ??= [];
        assert.ok(!document.comments.some(comment => comment.commentId === thread.commentId), 'Binding must not post twice');
        document.comments.push({ ...thread, replies: [] });
        tab.documentTab.commentAnchors ??= {};
        tab.documentTab.commentAnchors[thread.anchorId] = { range };
        replies.push(...receipt.replies);
      } else {
        const edit = request.insertText ?? request.insertPerson ?? request.deleteContentRange ?? request.updateTextStyle
          ?? request.updateParagraphStyle ?? request.createParagraphBullets ?? request.deleteParagraphBullets;
        assert.ok(edit, `Unsupported native Docs mutation: ${Object.keys(request).join(',')}`);
        const tabId = (edit.location ?? edit.range).tabId;
        applyPresentation(tabsOf(document.tabs).find(tab => tab.tabProperties.tabId === tabId), request);
      }
    }
    document.revisionId = String(Number(document.revisionId) + 1);
    writeFileSync(file, JSON.stringify(document));
    reply = { stdout: { documentId: document.documentId, replies,
      writeControl: { requiredRevisionId: document.revisionId } } };
  } else if (command === 'drive get_file_metadata' && process.env.BELLOX_E2E_NATIVE === '1') {
    const id = value('fileId');
    assert.ok(['fixture-folder', 'fixture-hub', 'fixture-pm'].includes(id));
    reply = id === 'fixture-pm' ? { stdout: JSON.parse(readFileSync(metadataFile, 'utf8')) } : { stdout: { id, title: id === 'fixture-folder' ? 'BellOx' : 'BellOx Hub',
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
    const author = process.env.BELLOX_E2E_NATIVE === '1'
      ? { ...(await import('./google/testing/ownerIdentity.mjs')).OWNER_AUTHOR }
      : { displayName: 'Owner', me: true };
    const post = { postId: process.env.BELLOX_E2E_NATIVE === '1' ? `fixture-posted-${thread.replies.length}` : 'fixture-posted-answer', content: value('replyContent'),
      author, createTime: new Date().toISOString() };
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

import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { createWorkspace, quote } from '../../dist/google/workspace.js';
import { OXBELL_COMMANDS, SIGN_IN } from '../../dist/google/gwscli.js';
import { PROFILE, cleanup, failure, fakeGwscli } from './testing/fake.mjs';

after(cleanup);
const FOLDER = { id: 'F1', title: 'OxBell', mimeType: 'application/vnd.google-apps.folder', parentId: 'root', owner: 'owner@example.com', trashed: false, viewUrl: 'https://example.com/folders/F1' };
const POST = { postId: 'P1', authorName: 'Ada', content: '-1 from me', modifiedTime: '2026-12-19T10:00:00Z' };

// Each operation: the fake's answer, the call, the exact gwscli arguments, the value OxBell returns.
const cases = [
  {
    name: 'drive.find pages through results and drops repeats',
    scenario: { 'drive search_files': [{ stdout: { files: [FOLDER], nextPageToken: 't2' } }, { stdout: { files: [FOLDER, { ...FOLDER, id: 'F2' }] } }] },
    run: (google) => google.drive.find("title = 'OxBell'"),
    args: [['drive', 'search_files', "--query=title = 'OxBell'", '--excludeContentSnippets'],
      ['drive', 'search_files', "--query=title = 'OxBell'", '--excludeContentSnippets', '--pageToken=t2']],
    value: [FOLDER, { ...FOLDER, id: 'F2' }],
  },
  {
    name: 'drive.list quotes the folder ID',
    scenario: { 'drive search_files': { stdout: {} } },
    run: (google) => google.drive.list("it's"),
    args: [['drive', 'search_files', "--query=parentId = 'it\\'s'", '--excludeContentSnippets']],
    value: [],
  },
  {
    name: 'drive.get',
    scenario: { 'drive get_file_metadata': { stdout: FOLDER } },
    run: (google) => google.drive.get('F1'),
    args: [['drive', 'get_file_metadata', '--fileId=F1', '--excludeContentSnippets']],
    value: FOLDER,
  },
  {
    name: 'drive.createFolder makes a folder at the top of My Drive',
    scenario: { 'drive create_file': { stdout: FOLDER } },
    run: (google) => google.drive.createFolder('OxBell'),
    args: [['drive', 'create_file', '--title=OxBell', '--parentId=root', '--contentMimeType=application/vnd.google-apps.folder']],
    value: FOLDER,
  },
  {
    name: 'drive.upload sends the local file unconverted',
    scenario: { 'drive create_file': { stdout: { ...FOLDER, id: 'U1', title: 'm.tar', mimeType: 'application/x-tar', parentId: 'F1' } } },
    run: (google) => google.drive.upload('/data/m.tar', { title: 'm.tar', parentId: 'F1', contentMimeType: 'application/x-tar' }),
    args: [['drive', 'create_file', '--title=m.tar', '--parentId=F1', `--filePath=${resolve('/data/m.tar')}`, '--contentMimeType=application/x-tar', '--disableConversionToGoogleType']],
    value: { ...FOLDER, id: 'U1', title: 'm.tar', mimeType: 'application/x-tar', parentId: 'F1' },
  },
  {
    name: 'drive.download saves to a local path',
    scenario: { 'drive download_file_content': { stdout: { id: 'U1', title: 'm.tar' } } },
    run: (google) => google.drive.download('U1', '/data/out.tar'),
    args: [['drive', 'download_file_content', '--fileId=U1', `--destinationPath=${resolve('/data/out.tar')}`]],
    value: { path: resolve('/data/out.tar') },
  },
  {
    name: 'drive.copy',
    scenario: { 'drive copy_file': { stdout: { ...FOLDER, id: 'H2', title: 'Hub', mimeType: 'application/vnd.google-apps.document' } } },
    run: (google) => google.drive.copy('H1', { title: 'Hub', parentId: 'F1' }),
    args: [['drive', 'copy_file', '--fileId=H1', '--title=Hub', '--parentId=F1']],
    value: { ...FOLDER, id: 'H2', title: 'Hub', mimeType: 'application/vnd.google-apps.document' },
  },
  {
    name: 'drive.trash accepts the empty successful response',
    scenario: { 'drive trash_file': { stdout: {} } },
    run: (google) => google.drive.trash('U1'),
    args: [['drive', 'trash_file', '--fileId=U1']],
    value: { id: 'U1' },
  },
  {
    name: 'drive.trash accepts blank successful output',
    scenario: { 'drive trash_file': { stdout: '' } },
    run: (google) => google.drive.trash('U1'),
    args: [['drive', 'trash_file', '--fileId=U1']],
    value: { id: 'U1' },
  },
  {
    name: 'docs.read returns the document JSON',
    scenario: { 'docs read_doc': { stdout: { content: { title: 'Hub', body: [] } } } },
    run: (google) => google.docs.read('D1'),
    args: [['docs', 'read_doc', '--documentId=D1']],
    value: { title: 'Hub', body: [] },
  },
  {
    name: 'docs.listComments reads threads; the author is a display name only',
    scenario: { 'drive read_file_content': { stdout: { title: 'Hub', fileContent: 'x', commentThreads: [{ commentId: 'C1', status: 'OPEN', headPost: POST, replies: [{ ...POST, postId: 'P2' }] }] } } },
    run: (google) => google.docs.listComments('D1'),
    args: [['drive', 'read_file_content', '--fileId=D1', '--includeComments']],
    value: [{ commentId: 'C1', status: 'OPEN', headPost: POST, replies: [{ ...POST, postId: 'P2' }] }],
  },
  {
    name: 'docs.reply passes text that starts with a dash intact',
    scenario: { 'drive add_comment_reply': { stdout: POST } },
    run: (google) => google.docs.reply('D1', 'C1', '-1 from me'),
    args: [['drive', 'add_comment_reply', '--fileId=D1', '--commentId=C1', '--replyContent=-1 from me']],
    value: POST,
  },
  {
    name: 'sheets.read',
    scenario: { 'sheets get_values': { stdout: { range: 'Tasks!A1:B2', values: [['a', 1], [true]] } } },
    run: (google) => google.sheets.read('S1', 'Tasks!A1:B2'),
    args: [['sheets', 'get_values', '--spreadsheetId=S1', '--range=Tasks!A1:B2']],
    value: { range: 'Tasks!A1:B2', values: [['a', 1], [true]] },
  },
  {
    name: 'drive.createDocument has Drive convert Markdown into a Google Doc in the folder',
    scenario: { 'drive create_file': { stdout: { id: 'D1', title: 'Notes', mimeType: 'application/vnd.google-apps.document', parentId: 'F1' } } },
    run: (google) => google.drive.createDocument('Notes', 'F1', '# Notes\n\n- `one`\n'),
    args: [['drive', 'create_file', '--title=Notes', '--parentId=F1', '--textContent=# Notes\n\n- `one`\n', '--contentMimeType=text/markdown']],
    value: { id: 'D1', title: 'Notes', mimeType: 'application/vnd.google-apps.document', parentId: 'F1', owner: undefined, trashed: false, viewUrl: undefined },
  },
  {
    name: 'docs.update sends one JSON request per --requests flag, in order',
    scenario: { 'docs update_doc': { stdout: { replies: [{}, {}] } } },
    run: (google) => google.docs.update('D1', [{ insertText: { text: 'a, b', location: { index: 1 } } }, { deleteTab: { tabId: 't.1' } }]),
    args: [['docs', 'update_doc', '--documentId=D1', '--requests={"insertText":{"text":"a, b","location":{"index":1}}}', '--requests={"deleteTab":{"tabId":"t.1"}}']],
    value: { replies: [{}, {}] },
  },
  {
    name: 'sheets.write sends one JSON row per --values flag',
    scenario: { 'sheets update_values': { stdout: { content: { updatedCells: 4, status: 'OK' } } } },
    run: (google) => google.sheets.write('S1', 'Tasks!A1:B2', [['a', 1], [true, 'b, c']]),
    args: [['sheets', 'update_values', '--spreadsheetId=S1', '--range=Tasks!A1:B2', '--values=["a",1]', '--values=[true,"b, c"]']],
    value: { content: { updatedCells: 4, status: 'OK' } },
  },
];

describe('operations', () => {
  it('includes trash and Docs edits in the shared sign-in command list', () => {
    for (const command of ['drive trash_file', 'docs update_doc']) {
      assert.ok(OXBELL_COMMANDS.includes(command));
      assert.ok(SIGN_IN.includes(`"${command}"`));
    }
  });
  for (const { name, scenario, run, args, value } of cases) {
    it(`${name}, as the checked account`, async () => {
      const { gwscli, calls } = fakeGwscli(scenario);
      assert.deepEqual(await run(createWorkspace(gwscli)), { ok: true, value });
      assert.deepEqual(calls(), [PROFILE, ...args]);
    });
  }

  it('passes errors through as typed results', async () => {
    const { gwscli } = fakeGwscli({ 'drive get_file_metadata': { stderr: 'Error: NOT_FOUND: File not found: F9.', code: 1 } });
    assert.equal(failure(await createWorkspace(gwscli).drive.get('F9')).kind, 'not-found');
  });

  for (const [stderr, kind] of [
    ['Error: PERMISSION_DENIED: Access denied.', 'no-access'],
    ['Error: NOT_FOUND: File not found: U1.', 'not-found'],
    ['Error: RESOURCE_EXHAUSTED: Rate limit exceeded.', 'rate-limited'],
    ['Error: confirmation input required.', 'needs-approval'],
  ]) {
    it(`drive.trash preserves ${kind} failures`, async () => {
      const { gwscli, calls } = fakeGwscli({ 'drive trash_file': { stderr, code: 1 } });
      assert.equal(failure(await createWorkspace(gwscli).drive.trash('U1')).kind, kind);
      assert.deepEqual(calls(), [PROFILE, ['drive', 'trash_file', '--fileId=U1']]);
    });
  }

  it('drive.trash does nothing when the checked account differs', async () => {
    const { gwscli, calls } = fakeGwscli({}, { account: 'different@example.com' });
    assert.equal(failure(await createWorkspace(gwscli).drive.trash('U1')).kind, 'wrong-account');
    assert.deepEqual(calls(), [PROFILE]);
  });

  for (const [what, stdout, message] of [
    ['a file type without comments', { commentsNotSupported: true }, 'Google does not support comments on this file type.'],
    ['a thread without a head post', { commentThreads: [{ commentId: 'C1', replies: [] }] }, 'gwscli drive read_file_content returned output OxBell does not recognize.'],
  ]) {
    it(`refuses comments for ${what}`, async () => {
      const { gwscli } = fakeGwscli({ 'drive read_file_content': { stdout } });
      const error = failure(await createWorkspace(gwscli).docs.listComments('D1'));
      assert.deepEqual([error.kind, error.message], ['failed', message]);
    });
  }

  it('quotes backslashes and apostrophes for Drive queries', () => {
    assert.equal(quote("a\\b'c"), "'a\\\\b\\'c'");
  });
});

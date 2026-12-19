import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';

const account = 'owner@example.com';
const folderMime = 'application/vnd.google-apps.folder';
const ok = (value) => ({ ok: true, value });
const failed = (kind, message) => ({ ok: false, error: { kind, message, hint: 'Try again.' } });

// Fake transport beneath the real Workspace adapter. No subprocess or service call.
export function fakeDrive() {
  const files = new Map(), bytes = new Map(), calls = [];
  const fake = { files, bytes, calls, uploads: 0, failUploads: 0, loseReply: false, failTrash: 0, loseTrashReply: false, block: undefined };
  fake.add = (title, parentId, mimeType = folderMime) => {
    const file = { id: `file-${files.size + 1}`, title, parentId, mimeType, owner: account, trashed: false };
    files.set(file.id, file);
    return file;
  };
  fake.gwscli = { account, async call(service, tool, flags = {}) {
    calls.push({ service, tool, flags });
    assert.equal(service, 'drive');
    if (tool === 'search_files') {
      const matches = [...files.values()].filter((file) => !file.trashed && ['title', 'parentId', 'mimeType'].every((key) => {
        const value = new RegExp(`${key} = '([^']*)'`).exec(flags.query)?.[1];
        return value === undefined || file[key] === value;
      }));
      return ok({ files: matches });
    }
    if (tool === 'get_file_metadata') return files.has(flags.fileId) ? ok(files.get(flags.fileId)) : failed('not-found', 'Missing file.');
    if (tool === 'create_file') {
      if (!flags.filePath) return ok(fake.add(flags.title, flags.parentId, flags.contentMimeType));
      fake.uploads++;
      if (fake.block) await fake.block;
      if (fake.failUploads-- > 0) return failed('rate-limited', 'Upload rate limited.');
      const file = fake.add(flags.title, flags.parentId, flags.contentMimeType);
      bytes.set(file.id, await readFile(flags.filePath));
      if (fake.loseReply) { fake.loseReply = false; return failed('failed', 'Upload response was lost.'); }
      return ok(file);
    }
    if (tool === 'trash_file') {
      if (fake.failTrash-- > 0) return failed('rate-limited', 'Trash rate limited.');
      const file = files.get(flags.fileId);
      if (!file) return failed('not-found', 'Missing file.');
      file.trashed = true;
      if (fake.loseTrashReply) { fake.loseTrashReply = false; return failed('failed', 'Trash response was lost.'); }
      return ok(null);
    }
    if (tool === 'download_file_content') {
      await writeFile(flags.destinationPath, bytes.get(flags.fileId));
      return ok({});
    }
    throw new Error(`Unexpected fake operation ${tool}`);
  } };
  return fake;
}

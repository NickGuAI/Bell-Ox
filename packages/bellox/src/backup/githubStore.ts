import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { ArchiveError, createGitHubClient, type GitHubRepositoryOptions } from '../archive/github.js';
import { BackupStoreError, type BackupStore, type OwnedBackup } from './store.js';

const LIMIT = 96 * 1024 * 1024;
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const fail = (kind: string) => new BackupStoreError(kind, `GitHub backup operation refused (${kind}). Check the selected private repository and access.`);
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail('invalid-remote');
  return value as Record<string, unknown>;
};
const json = (bytes: Buffer): unknown => { try { return JSON.parse(bytes.toString('utf8')); } catch { throw fail('invalid-remote'); } };
const blob = (bytes: Buffer, sha: string) => createHash(sha.length === 40 ? 'sha1' : 'sha256').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');

/** Repository Contents API; branch is fixed for this queue instance and persisted in job identity. */
export async function createGitHubBackupStore(options: GitHubRepositoryOptions & { repositoryId: string; branch?: string }): Promise<BackupStore & { branch: string }> {
  const client = createGitHubClient({ ...options, limits: { timeoutMs: 120_000, ...options.limits } });
  const call: typeof client.contents = async (...args) => {
    try { return await client.contents(...args); }
    catch (error) { throw error instanceof ArchiveError ? fail(error.code) : fail('request'); }
  };
  async function scope(work: ReturnType<typeof client.budget>, expectedBranch?: string) {
    const repo = object(json((await call('GET', [], work)).bytes));
    try { client.checkRepository({ id: repo.node_id, nameWithOwner: repo.full_name, isPrivate: repo.private,
      visibility: repo.visibility === 'private' ? 'PRIVATE' : repo.visibility }, options.repositoryId); }
    catch (error) { throw fail(error instanceof ArchiveError ? error.code : 'invalid-remote'); }
    const branch = repo.default_branch;
    if (typeof branch !== 'string' || !branch || branch.length > 255 || /[\p{C}]/u.test(branch)) throw fail('invalid-remote');
    if (expectedBranch && branch !== expectedBranch) throw fail('wrong-destination');
    return branch;
  }
  const branch = options.branch ?? await scope(client.budget());
  const identity = JSON.stringify([options.repositoryId, branch]);
  const folderId = `${identity}/.bellox/backups`;
  const snapshotPath = (id: string) => { if (!ID.test(id)) throw fail('invalid-id'); return ['.bellox', 'backups', `bellox-${id}.json.gz`]; };
  function metadata(value: unknown, path: readonly string[]) {
    const file = object(value);
    if (file.type !== 'file' || file.path !== path.join('/') || file.name !== path.at(-1)
      || typeof file.sha !== 'string' || !SHA.test(file.sha) || file.submodule_git_url || file.target
      || !Number.isSafeInteger(file.size) || (file.size as number) < 0 || (file.size as number) > LIMIT) throw fail('invalid-remote');
    return { sha: file.sha, size: file.size as number };
  }
  async function get(path: string[], work: ReturnType<typeof client.budget>) {
    const response = await call('GET', path, work, { ref: branch, missing: true });
    return response.status === 404 ? undefined : metadata(json(response.bytes), path);
  }
  async function bytes(path: string[], file: { sha: string; size: number }, work: ReturnType<typeof client.budget>) {
    const data = (await call('GET', path, work, { ref: branch, raw: true })).bytes;
    if (data.length !== file.size || blob(data, file.sha) !== file.sha) throw fail('invalid-remote');
    return data;
  }
  async function current(receipt: OwnedBackup, work: ReturnType<typeof client.budget>) {
    await scope(work, branch);
    if (!receipt.owned || receipt.folderId !== folderId || !SHA.test(receipt.fileId)) return undefined;
    const file = await get(snapshotPath(receipt.snapshotId), work);
    // A content 404 can be transient. Keep the receipt eligible for later rechecking;
    // only a successful DELETE response can permanently retire it.
    return file?.sha === receipt.fileId ? 'live' : undefined;
  }
  return {
    kind: 'github', identity, branch, requireIdentity() {}, async prepare() {},
    async upload(id, data, _temporary, archive) {
      const path = archive ? ['.bellox', 'archive', ...(archive.project ? [archive.project] : []), archive.title] : snapshotPath(id);
      if (data.length > LIMIT) throw fail('limit');
      const work = client.budget();
      await scope(work, branch);
      let file = await get(path, work);
      let owned = false;
      if (file) {
        if (!(await bytes(path, file, work)).equals(data)) throw fail('invalid-remote');
      } else {
        await scope(work, branch); // Fresh privacy and identity check immediately before each mutation.
        const made = await call('PUT', path, work, { body: { message: 'BellOx backup', branch, content: data.toString('base64') } });
        if (made.status !== 201) throw fail('invalid-remote');
        const returned = metadata(object(json(made.bytes)).content, path);
        file = await get(path, work);
        if (!file || file.sha !== returned.sha || !(await bytes(path, file, work)).equals(data)) throw fail('invalid-remote');
        owned = true;
      }
      return { fileId: file.sha, folderId: archive ? `${identity}/${path.slice(0, -1).join('/')}` : folderId, owned };
    },
    async list() {
      const work = client.budget(); await scope(work, branch);
      const response = await call('GET', ['.bellox', 'backups'], work, { ref: branch, missing: true });
      if (response.status === 404) return [];
      const value = json(response.bytes), entries = Array.isArray(value) ? value : object(value).entries;
      if (!Array.isArray(entries) || entries.length >= 1000) throw fail('limit');
      return entries.flatMap((entry) => {
        const name = object(entry).name;
        const id = typeof name === 'string' ? /^bellox-(.+)\.json\.gz$/.exec(name)?.[1] : undefined;
        if (!id || !ID.test(id)) return [];
        return [{ snapshotId: id, fileId: metadata(entry, snapshotPath(id)).sha }];
      }).sort((a, b) => a.snapshotId.localeCompare(b.snapshotId));
    },
    async download(id, destination) {
      const work = client.budget(); await scope(work, branch);
      const path = snapshotPath(id), file = await get(path, work);
      if (!file) throw fail('not-found');
      await writeFile(destination, await bytes(path, file, work));
    },
    async retention() { return {
      current: (receipt) => current(receipt, client.budget()),
      async remove(receipt) {
        const work = client.budget(), state = await current(receipt, work);
        if (!state) return false;
        await scope(work, branch);
        await call('DELETE', snapshotPath(receipt.snapshotId), work, { body: { message: 'BellOx backup retention', branch, sha: receipt.fileId } });
        return true;
      },
    }; },
  };
}

import { createHash } from 'node:crypto';

export function gitObjectFormat(commit) {
  if (/^[0-9a-f]{40}$/i.test(commit)) return 'sha1';
  if (/^[0-9a-f]{64}$/i.test(commit)) return 'sha256';
  throw new Error('Expected a full SHA-1 or SHA-256 upstream commit ID');
}

// Git hashes the blob header and raw bytes, independently of the local repository.
export function gitBlobId(bytes, commit) {
  return createHash(gitObjectFormat(commit))
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest('hex');
}

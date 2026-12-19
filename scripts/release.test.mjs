import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { releaseArtifacts, releaseMetadata } from './release.mjs';

test('a stable release requires the matching existing tag ref', () => {
  assert.deepEqual(releaseMetadata('1.2.3', 'refs/tags/v1.2.3', false), {
    tag: 'v1.2.3', npm_tag: 'latest', prerelease: 'false',
  });
  assert.throws(() => releaseMetadata('1.2.3', 'refs/heads/main', false), /Release ref/);
  assert.throws(() => releaseMetadata('1.2.3', 'refs/tags/v1.2.4', false), /Release ref/);
});

test('a prerelease uses next and a dry run permits a branch or pull request ref', () => {
  assert.deepEqual(releaseMetadata('0.0.0-next.0', 'refs/pull/1/merge', true), {
    tag: 'v0.0.0-next.0', npm_tag: 'next', prerelease: 'true',
  });
  assert.equal(releaseMetadata('1.0.0', 'refs/heads/main', true).prerelease, 'false');
  assert.throws(() => releaseMetadata('1.0.0', 'refs/tags/v2.0.0', true), /Release ref/);
});

test('invalid versions cannot inject output, paths, or tags', () => {
  for (const version of ['1.0', '01.0.0', '1.0.0-01', '1.0.0-a..b', '1.0.0\nother=true', '../1.0.0', '1.0.0+build']) {
    assert.throws(() => releaseMetadata(version, 'refs/heads/main', true), /valid release version/);
  }
});

test('release artifacts contain a checksum of the exact tarball and reject another package', () => {
  const directory = mkdtempSync(join(tmpdir(), 'bellox-release-'));
  try {
    const filename = 'bellox-1.2.3.tgz';
    writeFileSync(join(directory, filename), 'abc');
    const pack = [{ name: 'bellox', version: '1.2.3', filename }];
    assert.deepEqual(releaseArtifacts(pack, '1.2.3', directory), { tarball: filename });
    assert.equal(readFileSync(join(directory, 'SHA256SUMS'), 'utf8'),
      `ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  ${filename}\n`);
    assert.throws(() => releaseArtifacts([], '1.2.3', directory), /exactly one/);
    assert.throws(() => releaseArtifacts(pack, '1.2.4', directory), /does not match/);
    assert.throws(() => releaseArtifacts([{ ...pack[0], filename: `../${filename}` }], '1.2.3', directory), /does not match/);
    assert.throws(() => releaseArtifacts([{ ...pack[0], name: 'different' }], '1.2.3', directory), /does not match/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

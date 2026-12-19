import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { releaseArtifacts } from './release.mjs';

const npmCli = process.env.npm_execpath;
const packCheck = fileURLToPath(new URL('pack-check.mjs', import.meta.url));

// A dependency-free package whose prepack writes a new build number on every pack,
// so two packs of the same source always produce different tarballs.
function writeFixture(directory, version) {
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'package.json'), JSON.stringify({
    name: 'bellox',
    version,
    type: 'module',
    bin: { bellox: 'cli.js' },
    files: ['cli.js', 'build.json'],
    scripts: { prepack: 'node stamp.mjs' },
  }));
  writeFileSync(join(directory, 'cli.js'), [
    '#!/usr/bin/env node',
    "import { readFileSync } from 'node:fs';",
    "const { version } = JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8'));",
    "if (process.argv[2] === '--version') console.log(version);",
    '',
  ].join('\n'));
  writeFileSync(join(directory, 'stamp.mjs'), [
    "import { existsSync, readFileSync, writeFileSync } from 'node:fs';",
    "const build = existsSync('build.json') ? JSON.parse(readFileSync('build.json', 'utf8')).build + 1 : 1;",
    "writeFileSync('build.json', JSON.stringify({ build }));",
    '',
  ].join('\n'));
}

test('the release keeps the one tarball it installed, and a second pack cannot replace it', (t) => {
  assert.ok(npmCli, 'Run these tests through npm test');
  const root = mkdtempSync(join(tmpdir(), 'bellox-release-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    ...process.env,
    npm_config_cache: join(root, 'cache'),
    npm_config_offline: 'true',
    npm_config_update_notifier: 'false',
  };
  const source = join(root, 'package');
  const artifacts = join(root, 'artifacts');
  const tarball = join(artifacts, 'bellox-1.2.3.tgz');
  const builds = () => JSON.parse(readFileSync(join(source, 'build.json'), 'utf8')).build;
  const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
  const check = (...args) => spawnSync(process.execPath, [packCheck, ...args], { cwd: source, env, encoding: 'utf8' });
  writeFixture(source, '1.2.3');

  const kept = check('--keep', artifacts);
  assert.equal(kept.status, 0, kept.stderr);
  assert.equal(builds(), 1, 'the release must pack exactly once');
  assert.deepEqual(readdirSync(artifacts).sort(), ['SHA256SUMS', 'bellox-1.2.3.tgz', 'pack.json']);
  const tested = sha256(tarball);
  assert.match(kept.stdout, new RegExp(`Installed bellox@1\\.2\\.3 from bellox-1\\.2\\.3\\.tgz \\(SHA-256 ${tested}\\)`));
  const pack = JSON.parse(readFileSync(join(artifacts, 'pack.json'), 'utf8'));
  assert.deepEqual(releaseArtifacts(pack, '1.2.3', artifacts), { tarball: 'bellox-1.2.3.tgz' });

  const again = check('--keep', artifacts);
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /must be empty before packing/);

  // Packing again, as a separate release step would, writes different bytes under the
  // same name. The checksum recorded from the installed bytes rejects them.
  const repack = spawnSync(process.execPath, [npmCli, 'pack', '--pack-destination', artifacts], { cwd: source, env, encoding: 'utf8' });
  assert.equal(repack.status, 0, repack.stderr);
  assert.equal(builds(), 2);
  assert.notEqual(sha256(tarball), tested);
  assert.throws(() => releaseArtifacts(pack, '1.2.3', artifacts), /SHA256SUMS does not match/);

  // An existing tarball is checked as it is, without packing.
  const existing = check('--tarball', tarball);
  assert.equal(existing.status, 0, existing.stderr);
  assert.equal(builds(), 2);
  writeFixture(source, '1.2.4');
  assert.notEqual(check('--tarball', tarball).status, 0, 'a tarball of another version must fail');
});

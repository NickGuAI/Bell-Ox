import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { assertManifestOrder } from './manifest-order.mjs';

// Run the shell entry point's exact Node program on every CI operating system.
const source = readFileSync(new URL('./verify-import.sh', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const program = source.split("<<'NODE'\n")[1].split('\nNODE\n')[0];
const binary = Buffer.concat([Buffer.from('雪 café\r\n'), Buffer.from([0, 255, 128, 1, 0, 250])]);
const unicode = Buffer.from('Éclair 雪\r\nsecond line\n');

function fixture(t, headFormat, upstreamFormat) {
  const directory = mkdtempSync(join(tmpdir(), 'bellox-import-format-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const upstream = join(directory, 'upstream');
  const head = join(directory, 'head');
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'NickGuAI', GIT_COMMITTER_NAME: 'NickGuAI',
    GIT_AUTHOR_EMAIL: '76655953+NickGuAI@users.noreply.github.com',
    GIT_COMMITTER_EMAIL: '76655953+NickGuAI@users.noreply.github.com',
  };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR']) delete env[key];
  const inRepo = (directory) => (...args) => execFileSync('git', [
    '-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args,
  ], { cwd: directory, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (directory, path, bytes) => {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), bytes);
  };
  for (const [directory, format] of [[upstream, upstreamFormat], [head, headFormat]]) {
    mkdirSync(directory);
    const git = inRepo(directory);
    git('init', '--quiet', `--object-format=${format}`);
    git('config', 'core.autocrlf', 'false');
  }
  for (const [path, bytes] of [
    ['server/runtime/binary.bin', binary],
    ['server/runtime/unicode.txt', unicode],
    ['server/runtime/changed.txt', 'upstream\n'],
    ['server/cli/kept.txt', 'CLI import\n'],
    ['server/cli/changed.txt', 'upstream CLI\n'],
    ['server/cli/omitted.txt', 'unshipped fixture\n'],
    ['server/patch.txt', 'support file\n'],
  ]) write(upstream, path, bytes);
  const upstreamGit = inRepo(upstream);
  upstreamGit('add', '.');
  upstreamGit('commit', '--quiet', '-m', 'Synthetic upstream');
  const commit = upstreamGit('rev-parse', 'HEAD');
  const git = inRepo(head);
  for (const [path, bytes] of [
    ['packages/demo/binary.bin', binary],
    ['packages/demo/unicode.txt', unicode],
    ['packages/demo/changed.txt', 'distribution adaptation\n'],
    ['packages/demo/added.txt', 'distribution addition\n'],
    ['packages/cli/kept.txt', 'CLI import\n'],
    ['packages/cli/changed.txt', 'CLI adaptation\n'],
    ['packages/cli/added.txt', 'CLI addition\n'],
    ['patches/runtime.txt', 'support file\n'],
  ]) write(head, path, bytes);
  mkdirSync(join(head, 'scripts'));
  for (const file of ['git-blob.mjs', 'manifest-order.mjs']) {
    copyFileSync(new URL(`./${file}`, import.meta.url), join(head, 'scripts', file));
  }
  const manifest = {
    repository: upstream, commit,
    mappings: [
      { source: 'server/cli', target: 'packages/cli' },
      { source: 'server/runtime', target: 'packages/demo' },
      { source: 'server/patch.txt', target: 'patches/runtime.txt' },
    ],
    runtimeImport: {
      packages: ['packages/demo'], supportPaths: ['patches/runtime.txt'],
      changedPaths: [
        { path: 'packages/demo/added.txt', reason: 'Distribution addition.' },
        { path: 'packages/demo/changed.txt', reason: 'Distribution adaptation.' },
      ],
    },
    cliImport: {
      target: 'packages/cli',
      changedPaths: [
        { path: 'packages/cli/added.txt', reason: 'CLI addition.' },
        { path: 'packages/cli/changed.txt', reason: 'CLI adaptation.' },
      ],
      omittedPaths: [{ path: 'packages/cli/omitted.txt', reason: 'Unshipped upstream fixture.' }],
    },
  };
  const writeManifest = () => write(head, 'scripts/upstream-import.json', JSON.stringify(manifest));
  writeManifest();
  git('add', '.');
  git('commit', '--quiet', '-m', 'Import synthetic fixtures');
  const upstreamBlob = upstreamGit('rev-parse', 'HEAD:server/runtime/binary.bin');
  const headBlob = git('rev-parse', 'HEAD:packages/demo/binary.bin');
  assert.equal(upstreamBlob.length, upstreamFormat === 'sha1' ? 40 : 64);
  assert.equal(headBlob.length, headFormat === 'sha1' ? 40 : 64);
  if (headFormat !== upstreamFormat) assert.notEqual(headBlob, upstreamBlob);
  const run = () => {
    const result = spawnSync(process.execPath, ['--input-type=module'], { cwd: head, encoding: 'utf8', env, input: program });
    return { ...result, output: result.stdout + result.stderr };
  };
  return { head, git, run, upstream, commit, manifest, writeManifest };
}

test('the committed import manifest has unique paths in UTF-8 byte order', () => {
  assertManifestOrder(JSON.parse(readFileSync(new URL('./upstream-import.json', import.meta.url), 'utf8')));
});

test('every path list rejects unsorted and duplicate entries before an upstream fetch', (t) => {
  const { head, run, manifest, writeManifest } = fixture(t, 'sha256', 'sha1');
  manifest.repository = join(head, 'unavailable-upstream');
  const pathEntry = path => ({ path, reason: 'Synthetic ordering fixture.' });
  for (const [parent, field, name, entry] of [
    [manifest, 'mappings', 'mappings (by target)', target => ({ source: 'server/runtime', target })],
    [manifest, 'excluded', 'excluded', pathEntry],
    [manifest.runtimeImport, 'packages', 'runtimeImport.packages', path => path],
    [manifest.runtimeImport, 'supportPaths', 'runtimeImport.supportPaths', path => path],
    [manifest.runtimeImport, 'changedPaths', 'runtimeImport.changedPaths', pathEntry],
    [manifest.cliImport, 'changedPaths', 'cliImport.changedPaths', pathEntry],
    [manifest.cliImport, 'omittedPaths', 'cliImport.omittedPaths', pathEntry],
    [manifest, 'removedPaths', 'removedPaths', pathEntry],
  ]) {
    const original = parent[field];
    for (const [paths, expected] of [
      [['packages/z', 'packages/a'], `Unsorted ${name}: packages/z must follow packages/a`],
      [['packages/a', 'packages/z', 'packages/a'], `Duplicate path in ${name}: packages/a`],
    ]) {
      parent[field] = paths.map(entry);
      writeManifest();
      const result = run();
      assert.notEqual(result.status, 0, result.output);
      assert.ok(result.output.includes(expected), result.output);
      assert.ok(!result.output.includes('unavailable-upstream'), result.output);
    }
    if (original === undefined) delete parent[field];
    else parent[field] = original;
  }
});

test('path ordering uses UTF-8 bytes and permits a path classified in separate lists', (t) => {
  const { run, manifest, writeManifest } = fixture(t, 'sha256', 'sha1');
  // UTF-16 code-unit sorting puts the supplementary character first; UTF-8 does not.
  manifest.excluded = ['server/fixtures/\uE000.txt', 'server/fixtures/\u{10000}.txt']
    .map(path => ({ path, reason: 'Synthetic ordering fixture.' }));
  manifest.cliImport.changedPaths.push(manifest.runtimeImport.changedPaths[0]);
  writeManifest();
  const result = run();
  assert.equal(result.status, 0, result.output);
  assert.match(result.stdout, /4 changed or added files/);

  manifest.excluded.reverse();
  writeManifest();
  const reversed = run();
  assert.notEqual(reversed.status, 0, reversed.output);
  assert.match(reversed.output, /Unsorted excluded: .*UTF-8 byte order/);
});

for (const [headFormat, upstreamFormat] of [
  ['sha1', 'sha1'], ['sha256', 'sha1'], ['sha1', 'sha256'], ['sha256', 'sha256'],
]) {
  test(`import verifier accepts mapped ${upstreamFormat} upstream bytes in ${headFormat} head`, (t) => {
    const { run } = fixture(t, headFormat, upstreamFormat);
    const result = run();
    assert.equal(result.status, 0, result.output);
    assert.match(result.stdout, /Verified 4 files unchanged/);
    assert.match(result.stdout, /4 changed or added files, 1 omissions and 0 removed paths \(0 files\) have manifest reasons/);
  });
}

test('cross-format verification still rejects working/index drift, mode changes, missing and unclassified files', (t) => {
  const { head, git, run } = fixture(t, 'sha256', 'sha1');
  const write = (path, bytes) => writeFileSync(join(head, path), bytes);
  const rejected = (message) => {
    const result = run();
    assert.notEqual(result.status, 0, result.output);
    assert.match(result.output, message);
  };
  assert.equal(run().status, 0);

  write('packages/demo/binary.bin', Buffer.concat([binary, Buffer.from([2])]));
  rejected(/Working file differs/);
  write('packages/demo/binary.bin', binary);

  write('packages/demo/unicode.txt', 'changed staged bytes\n');
  git('add', 'packages/demo/unicode.txt');
  write('packages/demo/unicode.txt', unicode);
  rejected(/Imported blob or mode differs/);
  git('add', 'packages/demo/unicode.txt');

  git('update-index', '--chmod=+x', 'packages/demo/unicode.txt');
  rejected(/Imported blob or mode differs/);
  git('update-index', '--chmod=-x', 'packages/demo/unicode.txt');

  git('update-index', '--force-remove', 'packages/demo/binary.bin');
  rejected(/binary\.bin/);
  git('add', 'packages/demo/binary.bin');

  write('packages/demo/unexpected.txt', 'unclassified\n');
  git('add', 'packages/demo/unexpected.txt');
  rejected(/Unclassified file/);
  git('update-index', '--force-remove', 'packages/demo/unexpected.txt');

  git('update-index', '--force-remove', 'packages/demo/added.txt');
  rejected(/Listed changed file does not exist/);
});

test('mapped CLI omissions and changed files require an accurate classification with a reason', (t) => {
  const { head, git, run, manifest, writeManifest } = fixture(t, 'sha256', 'sha1');
  const rejected = (message) => {
    const result = run();
    assert.notEqual(result.status, 0, result.output);
    assert.match(result.output, message);
  };
  writeFileSync(join(head, 'packages/cli/omitted.txt'), 'unshipped fixture\n');
  git('add', 'packages/cli/omitted.txt');
  rejected(/Omitted file is present/);
  git('update-index', '--force-remove', 'packages/cli/omitted.txt');
  rmSync(join(head, 'packages/cli/omitted.txt'));

  const omission = manifest.cliImport.omittedPaths[0];
  manifest.cliImport.omittedPaths = [];
  writeManifest();
  rejected(/Imported blob or mode differs: packages\/cli\/omitted.txt/);
  manifest.cliImport.omittedPaths = [omission, { path: 'packages/cli/unknown.txt', reason: 'Synthetic missing path.' }];
  writeManifest();
  rejected(/Unknown omission/);
  manifest.cliImport.omittedPaths = [{ ...omission, reason: '' }];
  writeManifest();
  rejected(/Missing classification reason/);
  manifest.cliImport.omittedPaths = [omission];
  writeManifest();

  git('update-index', '--force-remove', 'packages/cli/changed.txt');
  rejected(/Changed file is missing/);
  git('add', 'packages/cli/changed.txt');
  git('update-index', '--force-remove', 'packages/cli/added.txt');
  rejected(/Listed changed file does not exist/);
  git('add', 'packages/cli/added.txt');
  assert.equal(run().status, 0);
});

test('removed paths take out every upstream file below them, keep BellOx files, and stay out', (t) => {
  const { head, git, run, manifest, writeManifest } = fixture(t, 'sha256', 'sha1');
  const rejected = (message) => {
    const result = run();
    assert.notEqual(result.status, 0, result.output);
    assert.match(result.output, message);
  };
  // A single file, and a whole runtime package whose BellOx addition stays.
  git('rm', '--quiet', 'packages/cli/kept.txt', 'packages/demo/binary.bin', 'packages/demo/unicode.txt', 'packages/demo/changed.txt');
  manifest.runtimeImport.changedPaths = manifest.runtimeImport.changedPaths.filter(({ path }) => path !== 'packages/demo/changed.txt');
  manifest.removedPaths = [
    { path: 'packages/cli/kept.txt', reason: 'Synthetic removal of one file.' },
    { path: 'packages/demo', reason: 'Synthetic removal of a package.' },
  ];
  writeManifest();
  const result = run();
  assert.equal(result.status, 0, result.output);
  assert.match(result.stdout, /Verified 1 files unchanged/); // the support patch stays
  assert.match(result.stdout, /3 changed or added files, 1 omissions and 2 removed paths \(4 files\) have manifest reasons/);

  writeFileSync(join(head, 'packages/demo/unicode.txt'), unicode);
  git('add', 'packages/demo/unicode.txt');
  rejected(/Removed file is present: packages\/demo\/unicode.txt \(removed by packages\/demo\)/);
  git('rm', '--quiet', '--cached', 'packages/demo/unicode.txt');

  manifest.removedPaths.push({ path: 'packages/unknown', reason: 'Synthetic path absent upstream.' });
  writeManifest();
  rejected(/Unknown removal: packages\/unknown/);
  manifest.removedPaths = [{ path: 'packages/cli/kept.txt', reason: '' }, manifest.removedPaths[1]];
  writeManifest();
  rejected(/Missing classification reason: packages\/cli\/kept.txt/);
});

test('verification remains offline when the upstream commit is already available locally', (t) => {
  const { git, run, upstream, commit } = fixture(t, 'sha1', 'sha1');
  git('fetch', '--quiet', upstream, commit);
  rmSync(upstream, { recursive: true, force: true });
  const result = run();
  assert.equal(result.status, 0, result.output);
  assert.match(result.stdout, /Verified 4 files unchanged/);
});

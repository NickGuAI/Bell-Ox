import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

// Run the shell entry point's exact Node program on every CI operating system.
const source = readFileSync(new URL('./verify-import.sh', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const program = source.split("<<'NODE'\n")[1].split('\nNODE\n')[0];
const helper = new URL('./git-blob.mjs', import.meta.url);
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
  for (const [directory, format] of [[upstream, upstreamFormat], [head, headFormat]]) {
    mkdirSync(join(directory, 'packages/demo'), { recursive: true });
    const git = inRepo(directory);
    git('init', '--quiet', `--object-format=${format}`);
    git('config', 'core.autocrlf', 'false');
    writeFileSync(join(directory, 'packages/demo/binary.bin'), binary);
    writeFileSync(join(directory, 'packages/demo/unicode.txt'), unicode);
    writeFileSync(join(directory, 'packages/demo/changed.txt'), directory === upstream ? 'upstream\n' : 'distribution adaptation\n');
  }
  const upstreamGit = inRepo(upstream);
  upstreamGit('add', '.');
  upstreamGit('commit', '--quiet', '-m', 'Synthetic upstream');
  const commit = upstreamGit('rev-parse', 'HEAD');
  const git = inRepo(head);
  mkdirSync(join(head, 'scripts'));
  copyFileSync(helper, join(head, 'scripts/git-blob.mjs'));
  writeFileSync(join(head, 'packages/demo/added.txt'), 'distribution addition\n');
  writeFileSync(join(head, 'scripts/upstream-import.json'), JSON.stringify({
    repository: upstream, commit,
    runtimeImport: {
      repository: upstream, commit, packages: ['packages/demo'], supportPaths: [],
      changedPaths: [
        { path: 'packages/demo/changed.txt', reason: 'Distribution adaptation.' },
        { path: 'packages/demo/added.txt', reason: 'Distribution addition.' },
      ],
    },
  }));
  git('add', '.');
  git('commit', '--quiet', '-m', 'Import synthetic fixtures');
  const upstreamBlob = upstreamGit('rev-parse', 'HEAD:packages/demo/binary.bin');
  const headBlob = git('rev-parse', 'HEAD:packages/demo/binary.bin');
  assert.equal(upstreamBlob.length, upstreamFormat === 'sha1' ? 40 : 64);
  assert.equal(headBlob.length, headFormat === 'sha1' ? 40 : 64);
  if (headFormat !== upstreamFormat) assert.notEqual(headBlob, upstreamBlob);
  const run = () => {
    const result = spawnSync(process.execPath, ['--input-type=module'], { cwd: head, encoding: 'utf8', env, input: program });
    return { ...result, output: result.stdout + result.stderr };
  };
  return { head, git, run, upstream, commit };
}

for (const [headFormat, upstreamFormat] of [
  ['sha1', 'sha1'], ['sha256', 'sha1'], ['sha1', 'sha256'], ['sha256', 'sha256'],
]) {
  test(`import verifier accepts identical bytes from ${upstreamFormat} upstream in ${headFormat} head`, (t) => {
    const { run } = fixture(t, headFormat, upstreamFormat);
    const result = run();
    assert.equal(result.status, 0, result.output);
    assert.match(result.stdout, /Verified 2 files unchanged/);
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
  rejected(/neither imported nor listed as changed|Unclassified file/);
  git('update-index', '--force-remove', 'packages/demo/unexpected.txt');

  git('update-index', '--force-remove', 'packages/demo/added.txt');
  rejected(/Listed changed file does not exist/);
});

test('verification remains offline when the upstream commit is already available locally', (t) => {
  const { git, run, upstream, commit } = fixture(t, 'sha1', 'sha1');
  git('fetch', '--quiet', upstream, commit);
  rmSync(upstream, { recursive: true, force: true });
  const result = run();
  assert.equal(result.status, 0, result.output);
  assert.match(result.stdout, /Verified 2 files unchanged/);
});

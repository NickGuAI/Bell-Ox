import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

// Exercise the shell entry point's exact Node program on all CI systems.
const verifier = readFileSync(new URL('./verify-import.sh', import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n').split("<<'NODE'\n")[1].split('\nNODE\n')[0];
const byPath = (left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path));
const row = (area, name) => `| ${area}. ${name} | \`packages/demo/src/${name}/\` | Offline fixture. | \`packages/demo/src/${name}/index.test.mjs\` |`;
const table = '| Task point | Module folders | What CI proves | Tests |\n| --- | --- | --- | --- |';

test('unrelated manifest paths and CI area rows merge with plain Git and pass both verifiers', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'bellox-metadata-merge-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const upstream = join(directory, 'upstream');
  const head = join(directory, 'head');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(directory, 'empty-config'),
    GIT_AUTHOR_NAME: 'NickGuAI', GIT_COMMITTER_NAME: 'NickGuAI',
    GIT_AUTHOR_EMAIL: '76655953+NickGuAI@users.noreply.github.com',
    GIT_COMMITTER_EMAIL: '76655953+NickGuAI@users.noreply.github.com',
    PR_BODY: '',
  });
  writeFileSync(env.GIT_CONFIG_GLOBAL, '');
  for (const key of ['GUARD_BASE', 'GUARD_HEAD', 'GUARD_TREE', 'GITHUB_STEP_SUMMARY']) delete env[key];
  const gitIn = (cwd) => (...args) => execFileSync('git', [
    '-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args,
  ], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (cwd, path, text) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), text);
  };
  for (const [cwd, format] of [[upstream, 'sha1'], [head, 'sha256']]) {
    mkdirSync(cwd);
    gitIn(cwd)('init', '--quiet', `--object-format=${format}`);
    gitIn(cwd)('config', 'core.autocrlf', 'false');
  }
  write(upstream, 'runtime/unchanged.txt', 'Pinned bytes.\n');
  const upstreamGit = gitIn(upstream);
  upstreamGit('add', '.');
  upstreamGit('commit', '--quiet', '-m', 'Synthetic upstream');
  const manifest = {
    repository: upstream, commit: upstreamGit('rev-parse', 'HEAD'),
    mappings: [{ source: 'runtime', target: 'packages/demo' }],
    excluded: [],
    runtimeImport: {
      packages: ['packages/demo'], supportPaths: [],
      changedPaths: ['alpha', 'middle', 'zulu'].map((name) => ({
        path: `packages/demo/src/${name}/index.test.mjs`, reason: 'Synthetic offline test.',
      })),
    },
    cliImport: { target: 'packages/cli', changedPaths: [], omittedPaths: [] },
  };
  write(head, 'packages/demo/unchanged.txt', 'Pinned bytes.\n');
  for (const { path } of manifest.runtimeImport.changedPaths) write(head, path, '// Offline fixture.\n');
  write(head, 'scripts/upstream-import.json', `${JSON.stringify(manifest, null, 2)}\n`);
  write(head, 'docs/CI.md', [
    '# Checks', '', '## What CI proves', '',
    '### a. Alpha', '', table, row('a', 'alpha'), '',
    '### m. Middle', '', table, row('m', 'middle'), '',
    '### z. Zulu', '', table, row('z', 'zulu'), '',
    '## Other checks', '',
  ].join('\n'));
  for (const name of ['git-blob.mjs', 'manifest-order.mjs', 'sync-guard.mjs']) {
    copyFileSync(new URL(`./${name}`, import.meta.url), join(head, 'scripts', name));
  }
  const git = gitIn(head);
  const commit = (message) => {
    git('add', '.');
    git('commit', '--quiet', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  const base = commit('Import fixture with sorted paths and area tables');
  const addArea = (branch, area, name, anchor) => {
    git('switch', '--quiet', '-c', branch, base);
    const data = JSON.parse(readFileSync(join(head, 'scripts/upstream-import.json'), 'utf8'));
    const path = `packages/demo/src/${name}/index.test.mjs`;
    data.runtimeImport.changedPaths.push({ path, reason: 'Independent offline fixture.' });
    data.runtimeImport.changedPaths.sort(byPath);
    write(head, path, '// Independent offline fixture.\n');
    write(head, 'scripts/upstream-import.json', `${JSON.stringify(data, null, 2)}\n`);
    const doc = readFileSync(join(head, 'docs/CI.md'), 'utf8');
    const rows = [row(area, name), row(area, anchor)].sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
    write(head, 'docs/CI.md', doc.replace(row(area, anchor), rows.join('\n')));
    const result = commit(`Add ${name} fixture and its map row`);
    assert.deepEqual(git('diff', '--name-only', base, result).split('\n'), [
      'docs/CI.md', path, 'scripts/upstream-import.json',
    ]);
    return result;
  };
  const left = addArea('left', 'a', 'beta', 'alpha');
  const right = addArea('right', 'z', 'yankee', 'zulu');
  assert.equal(git('merge-base', left, right), base);
  git('switch', '--quiet', 'left');
  // No resolver, merge driver, strategy option, or manually prepared merge result.
  git('merge', '--no-edit', 'right');
  assert.equal(git('ls-files', '--unmerged'), '');
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(git('show', '-s', '--format=%P', 'HEAD'), `${left} ${right}`);
  const merged = JSON.parse(readFileSync(join(head, 'scripts/upstream-import.json'), 'utf8'));
  assert.deepEqual(merged.runtimeImport.changedPaths.map(({ path }) => path), [
    'alpha', 'beta', 'middle', 'yankee', 'zulu',
  ].map((name) => `packages/demo/src/${name}/index.test.mjs`));
  const imported = spawnSync(process.execPath, ['--input-type=module'], {
    cwd: head, env, encoding: 'utf8', input: verifier,
  });
  assert.equal(imported.status, 0, imported.stdout + imported.stderr);
  assert.match(imported.stdout, /Verified 1 files unchanged/);
  assert.match(imported.stdout, /5 changed or added files, 0 omissions and 0 removed paths/);
  const mapped = spawnSync(process.execPath, ['scripts/sync-guard.mjs', base, 'HEAD'], {
    cwd: head, env, encoding: 'utf8',
  });
  assert.equal(mapped.status, 0, mapped.stdout + mapped.stderr);
  assert.match(mapped.stdout, /\*\*Passed\*\*/);
  assert.match(mapped.stdout, /5 task point row\(s\)/);
});

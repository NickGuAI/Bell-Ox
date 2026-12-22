import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkMap, escapeReason, evaluate, isSource, isTest, readMap, summarize } from './sync-guard.mjs';

const base = new Set(['packages', 'packages/demo', 'packages/demo/src', 'packages/demo/src/old', 'packages/demo/test']);
const run = (changes, body = '') => evaluate({
  changes: changes.map((entry) => ({ status: entry[0], path: entry.slice(2) })), baseDirectories: base, body,
});

test('files are classified as source, test, or neither', () => {
  for (const path of ['packages/demo/src/cli.ts', 'packages/demo/src/old/run.mjs', 'packages/demo/src/jobs/observer.py']) {
    assert.equal(isSource(path), true, path);
  }
  for (const path of [
    'packages/demo/src/old/run.test.mjs', 'packages/demo/src/old/run.spec.ts', 'packages/demo/test/cli.test.mjs',
    'packages/demo/src/jobs/tests/test_observer.py', 'packages/demo/src/jobs/observer_test.py',
  ]) {
    assert.equal(isTest(path), true, path);
    assert.equal(isSource(path), false, path);
  }
  for (const path of [
    'packages/demo/src/old/fake-store.mjs', 'packages/demo/src/old/testing/fake.mjs', 'packages/demo/src/old/README.md',
    'packages/demo/package.json', 'scripts/release.mjs', 'docs/CI.md',
  ]) assert.equal(isSource(path), false, path);
});

test('a planted source change without a test fails; with a test in the same package it passes', () => {
  const failed = run(['M packages/demo/src/old/run.ts']);
  assert.equal(failed.passed, false);
  assert.deepEqual(failed.problems, [
    'Source in packages/demo/src changed without a test change in packages/demo: packages/demo/src/old/run.ts',
  ]);
  assert.equal(run(['M packages/demo/src/old/run.ts', 'M packages/demo/src/old/run.test.mjs']).passed, true);
  assert.equal(run(['A packages/demo/src/old/extra.ts', 'A packages/demo/test/extra.test.mjs']).passed, true);
  assert.equal(run(['M packages/demo/src/old/run.ts', 'M scripts/release.test.mjs']).passed, false);
  assert.equal(run(['M packages/demo/src/old/run.ts', 'D packages/demo/src/old/run.test.mjs']).passed, false);
});

test('deletions, test helpers, Markdown and files outside packages need no test', () => {
  assert.equal(run(['D packages/demo/src/old/run.ts']).passed, true);
  assert.equal(run(['M packages/demo/src/old/fake-store.mjs', 'M packages/demo/src/old/README.md']).passed, true);
  assert.equal(run(['M README.md', 'M scripts/release.mjs', 'M packages/demo/package.json']).passed, true);
});

test('a planted new module folder, package or workflow without docs/CI.md fails', () => {
  const folder = run(['A packages/demo/src/jobs/index.ts', 'A packages/demo/src/jobs/index.test.mjs']);
  assert.deepEqual(folder.problems, ['packages/demo/src/jobs added without a change to docs/CI.md']);
  assert.deepEqual(run(['A packages/other/src/index.ts', 'A packages/other/test/index.test.mjs']).newFolders, ['packages/other']);
  assert.equal(run(['A packages/other/package.json']).passed, false);
  const workflow = run(['A .github/workflows/nightly.yml']);
  assert.deepEqual(workflow.problems, ['.github/workflows/nightly.yml added without a change to docs/CI.md']);
  assert.equal(run(['R .github/workflows/renamed.yaml']).passed, false);

  assert.equal(run(['A packages/demo/src/jobs/index.ts', 'A packages/demo/src/jobs/index.test.mjs', 'M docs/CI.md']).passed, true);
  assert.equal(run(['A .github/workflows/nightly.yml', 'M docs/CI.md']).passed, true);
  assert.equal(run(['M .github/workflows/ci.yml']).passed, true);
  assert.equal(run(['A packages/demo/src/old/more.ts', 'A packages/demo/src/old/more.test.mjs']).passed, true);
});

test('the escape line waives the rules only with a reason of three words', () => {
  const body = 'Renames the helpers.\n\nMechanical change: rename only, no behaviour change\n';
  assert.equal(escapeReason(body), 'rename only, no behaviour change');
  assert.equal(escapeReason('  mechanical change:   moved files  '), 'moved files');
  assert.equal(escapeReason('No escape here'), null);

  const waived = run(['M packages/demo/src/old/run.ts', 'A .github/workflows/nightly.yml'], body);
  assert.equal(waived.passed, true);
  assert.equal(waived.waived, true);
  assert.equal(waived.problems.length, 2);
  for (const reason of ['Mechanical change:', 'Mechanical change: rename', 'Mechanical change: rename only']) {
    assert.equal(run(['M packages/demo/src/old/run.ts'], reason).passed, false, reason);
  }
  assert.equal(run(['M packages/demo/src/old/run.ts'], 'mechanical change: file moves, no logic').passed, true);
});

test('the summary shows each rule, the escape and its reason', () => {
  const waived = summarize(run(['M packages/demo/src/old/run.ts'], 'Mechanical change: rename only, no behaviour change'));
  assert.match(waived, /\*\*Passed by the escape line\*\*/);
  assert.match(waived, /\| Escape line \| \*\*used\*\*: Mechanical change: rename only, no behaviour change \|/);
  assert.match(waived, /Waived:\n- Source in packages\/demo\/src changed without a test change/);

  const failed = summarize(run(['A packages/demo/src/jobs/a.ts'], 'Mechanical change: rename'));
  assert.match(failed, /\*\*Failed\*\*/);
  assert.match(failed, /\| Source changes come with tests \| fail \| packages\/demo: 1 source file\(s\), 0 test file\(s\) \|/);
  assert.match(failed, /added: `packages\/demo\/src\/jobs`; `docs\/CI.md` changed: no/);
  assert.match(failed, /rejected: the line needs a reason of at least three words \(got "rename"\)/);

  assert.match(summarize(run(['M README.md'])), /\| Source changes come with tests \| no source change \|/);
});

const mapDoc = (...rows) => [
  '# Checks', '', '## What CI proves', '', 'Intro.', '',
  '| Task point | Module folders | What CI proves | Tests |', '| --- | --- | --- | --- |', ...rows, '', '## Next', '| x | y |',
].join('\n');
const tree = new Set([
  'docs', 'docs/CI.md', 'packages', 'packages/demo', 'packages/demo/src', 'packages/demo/src/cli.ts',
  'packages/demo/src/old', 'packages/demo/src/old/run.ts', 'packages/demo/src/old/run.test.mjs',
]);

test('the map is read from the table under "What CI proves"', () => {
  const map = readMap(mapDoc(
    '| a. Old | `packages/demo/src/old/` | runs \\| stops | `packages/demo/src/old/run.test.mjs` |',
    '| b. Later | – | nothing yet | – |',
  ));
  assert.deepEqual(map, { rows: 2, folders: ['packages/demo/src/old/'], tests: ['packages/demo/src/old/run.test.mjs'] });
  assert.equal(readMap('# Checks\n\nNo map.\n'), null);
  assert.equal(readMap('## What CI proves\n\n| Task point | Proves |\n| --- | --- |\n| a | b |\n'), null);
});

const areaTable = (name, ...rows) => [
  `### ${name}`, '', '| Task point | Module folders | What CI proves | Tests |',
  '| --- | --- | --- | --- |', ...rows, '',
].join('\n');

test('every area table is checked, but later document tables cannot fill a missing area', () => {
  const first = areaTable('a. Existing', '| a. Existing | `packages/demo/src/old/` | runs | `packages/demo/src/old/run.test.mjs` |');
  const later = areaTable('b. Jobs', '| b. Jobs | `packages/demo/src/jobs/` | runs | `packages/demo/src/jobs/index.test.mjs` |');
  const grown = new Set([...tree, 'packages/demo/src/jobs', 'packages/demo/src/jobs/index.test.mjs']);
  const doc = `## What CI proves\n\n${first}\n${later}\n## Next\n\n${areaTable('c. Other', '| c. Other | `missing/` | x | `missing.test.mjs` |')}`;
  const map = readMap(doc);
  assert.equal(map.rows, 2);
  assert.deepEqual(checkMap(map, grown), []);
  assert.deepEqual(checkMap(readMap(`## What CI proves\n\n${first}\n## Next\n\n${later}`), grown), [
    'packages/demo/src/jobs has no row in the map in docs/CI.md',
  ]);
  assert.deepEqual(checkMap(readMap(doc.replace('`packages/demo/src/jobs/index.test.mjs`', '`packages/demo/src/jobs/gone.test.mjs`')), grown), [
    'The map in docs/CI.md names packages/demo/src/jobs/gone.test.mjs, which does not exist',
  ]);
});

test('area rows must be unique and in UTF-8 byte order, without weakening path checks', () => {
  const row = (key) => `| ${key} | \`packages/demo/src/old/\` | x | – |`;
  const sorted = areaTable('a. Area', row('a. Z'), row('a. a'), row('a. é'));
  assert.deepEqual(checkMap(readMap(`## What CI proves\n${sorted}`), tree), []);
  const unsorted = readMap(`## What CI proves\n${areaTable('a. Area', row('a. a'), row('a. Z'))}`);
  assert.match(checkMap(unsorted, tree)[0], /map area "a. Area" is not in byte order: "a. Z" follows "a. a"/);
  const duplicate = readMap(`## What CI proves\n${areaTable('a. Area', row('a. Z'), row('a. Z'))}`);
  assert.match(checkMap(duplicate, tree)[0], /map area "a. Area" has duplicate row "a. Z"/);
  const result = evaluate({
    changes: [], baseDirectories: base, body: 'Mechanical change: only moved existing code',
    map: unsorted, headPaths: tree,
  });
  assert.equal(result.passed, false);
});

test('the committed map keeps one section per roadmap area and sorted rows', () => {
  const doc = readFileSync(new URL('../docs/CI.md', import.meta.url), 'utf8');
  const section = doc.split(/^## What CI proves\s*$/m)[1].split(/^## /m)[0];
  const areas = [...section.matchAll(/^### ([a-z])\. [^\n]+\n([\s\S]*?)(?=^### |$(?![\s\S]))/gm)];
  assert.deepEqual(areas.map((area) => area[1]), [...'abcdefghijklmno']);
  for (const [, letter, body] of areas) {
    const keys = body.split('\n').filter((line) => /^\| [a-z]\. /.test(line))
      .map((line) => line.split('|')[1].trim());
    assert.ok(keys.length > 0, `Area ${letter} needs a row`);
    assert.ok(keys.every((key) => key.startsWith(`${letter}. `)), `Area ${letter} contains another area's row`);
    assert.deepEqual(keys, [...new Set(keys)].sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right))));
  }
  assert.equal(readMap(doc).rows, areas.reduce((count, area) => count + (area[2].match(/^\| [a-z]\. /gm)?.length ?? 0), 0));
});

test('a planted module folder without a row, or a stale path in the map, fails and cannot be waived', () => {
  const good = readMap(mapDoc('| a | `packages/demo/src/old/` | x | `packages/demo/src/old/run.test.mjs` |'));
  assert.deepEqual(checkMap(good, tree), []);
  const grown = new Set([...tree, 'packages/demo/src/jobs', 'packages/demo/src/jobs/index.ts']);
  assert.deepEqual(checkMap(good, grown), ['packages/demo/src/jobs has no row in the map in docs/CI.md']);
  const stale = readMap(mapDoc('| a | `packages/demo/src/old/` | x | `packages/demo/src/old/gone.test.mjs` |'));
  assert.deepEqual(checkMap(stale, tree), ['The map in docs/CI.md names packages/demo/src/old/gone.test.mjs, which does not exist']);
  assert.match(checkMap(null, tree)[0], /has no map/);

  const result = evaluate({
    changes: [{ status: 'M', path: 'packages/demo/src/old/run.ts' }], baseDirectories: base,
    body: 'Mechanical change: rename only, no behaviour change', map: stale, headPaths: tree,
  });
  assert.equal(result.waived, true);
  assert.equal(result.passed, false);
  assert.match(summarize(result), /names every module folder and only existing paths \(not waivable\) \| fail \|/);
  assert.match(summarize(result), /Map problems:\n- The map in docs\/CI.md names packages\/demo\/src\/old\/gone.test.mjs/);
});

const script = fileURLToPath(new URL('sync-guard.mjs', import.meta.url));

test('the map is checked in the merge result, so a branch cut before the map passes', () => {
  const directory = mkdtempSync(join(tmpdir(), 'oxbell-sync-guard-merge-'));
  const identity = '1+bot@users.noreply.github.com';
  const env = { ...process.env, GIT_AUTHOR_NAME: 'Bot', GIT_AUTHOR_EMAIL: identity, GIT_COMMITTER_NAME: 'Bot', GIT_COMMITTER_EMAIL: identity };
  const git = (...args) => execFileSync('git', ['-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', ...args],
    { cwd: directory, encoding: 'utf8', env }).trim();
  const write = (path, text) => {
    mkdirSync(join(directory, dirname(path)), { recursive: true });
    writeFileSync(join(directory, path), text);
  };
  const commit = (message) => {
    git('add', '.');
    git('commit', '--quiet', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  const check = (...refs) => spawnSync(process.execPath, [script, ...refs], { cwd: directory, encoding: 'utf8', env: { ...env, PR_BODY: '' } });
  try {
    git('init', '--quiet');
    write('packages/demo/src/old/run.ts', 'export const run = 1;\n');
    write('packages/demo/src/old/run.test.mjs', 'test\n');
    write('docs/CI.md', '# Checks\n');
    commit('Start without a map');
    git('checkout', '--quiet', '-b', 'feature');
    write('README.md', 'Feature notes.\n');
    const head = commit('Branch cut before the map');
    git('checkout', '--quiet', 'main');
    write('docs/CI.md', mapDoc('| a | `packages/demo/src/old/` | runs | `packages/demo/src/old/run.test.mjs` |'));
    const main = commit('Add the map');
    git('merge', '--quiet', '--no-ff', '--no-edit', 'feature');
    const merged = git('rev-parse', 'HEAD');

    const inMerge = check(main, head, merged);
    assert.equal(inMerge.status, 0, inMerge.stdout);
    assert.match(inMerge.stdout, /\| pass \| 1 task point row\(s\), 2 path\(s\) \|/);
    const inBranch = check(main, head);
    assert.equal(inBranch.status, 1);
    assert.match(inBranch.stdout, /docs\/CI.md has no map/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the command reads the change and the map from git; the escape waives only the two rules', () => {
  const directory = mkdtempSync(join(tmpdir(), 'oxbell-sync-guard-'));
  const identity = '1+bot@users.noreply.github.com';
  const env = { ...process.env, GIT_AUTHOR_NAME: 'Bot', GIT_AUTHOR_EMAIL: identity, GIT_COMMITTER_NAME: 'Bot', GIT_COMMITTER_EMAIL: identity };
  const git = (...args) => execFileSync('git', ['-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', ...args],
    { cwd: directory, encoding: 'utf8', env }).trim();
  const write = (path, text) => {
    mkdirSync(join(directory, dirname(path)), { recursive: true });
    writeFileSync(join(directory, path), text);
  };
  const commit = (message) => {
    git('add', '.');
    git('commit', '--quiet', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  const check = (from, to, body) => {
    const summary = join(directory, '..', `${directory.split(/[\\/]/).pop()}-summary.md`);
    writeFileSync(summary, '');
    const result = spawnSync(process.execPath, [script, from, to], {
      cwd: directory, encoding: 'utf8', env: { ...env, GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: summary, PR_BODY: body },
    });
    const text = readFileSync(summary, 'utf8');
    rmSync(summary, { force: true });
    return { status: result.status, stdout: result.stdout, summary: text };
  };
  const oldRow = '| a | `packages/demo/src/old/` | runs | `packages/demo/src/old/run.test.mjs` |';
  const escape = 'Moves code.\nMechanical change: generated code moved, no logic change';
  try {
    git('init', '--quiet');
    write('packages/demo/src/old/run.ts', 'export const run = 1;\n');
    write('packages/demo/src/old/run.test.mjs', 'test\n');
    write('docs/CI.md', mapDoc(oldRow));
    const start = commit('Start');

    write('packages/demo/src/old/run.ts', 'export const run = 2;\n');
    const edit = commit('Edit without a test');
    const failed = check(start, edit, '');
    assert.equal(failed.status, 1);
    assert.match(failed.summary, /packages\/demo: 1 source file\(s\), 0 test file\(s\)/);
    assert.match(failed.stdout, /::error::Sync guard: Source in packages\/demo\/src changed/);
    const waived = check(start, edit, escape);
    assert.equal(waived.status, 0, waived.stdout);
    assert.match(waived.summary, /\*\*used\*\*: Mechanical change: generated code moved, no logic change/);
    assert.match(waived.stdout, /::warning::Sync guard: /);

    write('packages/demo/src/jobs/index.ts', 'export {};\n');
    write('packages/demo/src/jobs/index.test.mjs', 'test\n');
    const folder = commit('Add a module folder');
    const unmapped = check(start, folder, escape);
    assert.equal(unmapped.status, 1);
    assert.match(unmapped.summary, /added: `packages\/demo\/src\/jobs`; `docs\/CI.md` changed: no/);
    assert.match(unmapped.summary, /- packages\/demo\/src\/jobs has no row in the map in docs\/CI.md/);

    write('docs/CI.md', mapDoc(oldRow, '| b | `packages/demo/src/jobs/` | starts | `packages/demo/src/jobs/index.test.mjs` |'));
    const mapped = commit('Map the module');
    const passed = check(start, mapped, '');
    assert.equal(passed.status, 0, passed.stdout);
    assert.match(passed.summary, /\*\*Passed\*\*/);
    assert.match(passed.summary, /\| pass \| 2 task point row\(s\), 4 path\(s\) \|/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the command runs when started through a symbolic link, and does not pass silently', () => {
  const directory = mkdtempSync(join(tmpdir(), 'oxbell-sync-guard-link-'));
  const repo = join(directory, 'repo');
  const identity = '1+bot@users.noreply.github.com';
  const env = { ...process.env, GIT_AUTHOR_NAME: 'Bot', GIT_AUTHOR_EMAIL: identity, GIT_COMMITTER_NAME: 'Bot', GIT_COMMITTER_EMAIL: identity };
  const git = (...args) => execFileSync('git', ['-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', ...args],
    { cwd: repo, encoding: 'utf8', env }).trim();
  try {
    mkdirSync(join(repo, 'packages', 'demo', 'src'), { recursive: true });
    git('init', '--quiet');
    writeFileSync(join(repo, 'packages', 'demo', 'src', 'run.ts'), 'export const run = 1;\n');
    git('add', '.');
    git('commit', '--quiet', '-m', 'Start');
    const start = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'packages', 'demo', 'src', 'run.ts'), 'export const run = 2;\n');
    git('commit', '--quiet', '-am', 'Edit without a test');
    const link = join(directory, 'linked-scripts');
    symlinkSync(dirname(script), link, 'junction');
    const result = spawnSync(process.execPath, [join(link, 'sync-guard.mjs'), start, 'HEAD'], { cwd: repo, encoding: 'utf8', env });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /## Sync guard/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

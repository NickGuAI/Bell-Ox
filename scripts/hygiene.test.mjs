import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  addedLines, isAcceptedEmail, looksSynthetic, parseAllowList, readRange, scanChange, scanIdentity, scanLine,
} from './hygiene.mjs';

// Planted literals are assembled at run time, so this file passes the check it tests.
const slash = (...parts) => parts.join('/');
const at = (local, domain) => `${local}@${domain}`;
const dotted = (...octets) => octets.join('.');
// Fixed parts that read like real identifiers once joined; fixed, so the tests never flake.
const uuid = ['8f3c2a91', 'd4e7', '4b1f', '9a6c', '2e5d8b7f1c04'].join('-');
const token = (length) => ['mq7xk2vd9p', 'l3wz8rt5hn', '1yb4gj6fsc', '0aZ7Qk2Vb9', 'Nm3Lr8Tp5W'].join('').slice(0, length);
const allow = parseAllowList(readFileSync(new URL('hygiene-allow.txt', import.meta.url), 'utf8'));
const kinds = (line) => scanLine(line, allow).map((finding) => finding.kind);

test('a planted home path of any system fails', () => {
  const planted = [
    `cd ${slash('', 'home', 'alex', 'work')}`,
    `"cwd": "${slash('', 'Users', 'alex', 'project')}"`,
    `path = 'C:${'\\'}Users${'\\'}alex${'\\'}AppData'`,
    `"C:${'\\\\'}Users${'\\\\'}alex${'\\\\'}repo"`,
    `see file://${slash('', 'home', 'alex', 'notes.md')}`,
    `wsl ${slash('', 'mnt', 'c', 'Users', 'alex')}`,
    `(${slash('', 'var', 'home', 'alex')})`,
  ];
  for (const line of planted) assert.deepEqual(kinds(line), ['home path'], line);
});

test('URLs, relative paths, variables, placeholders and runner homes are not home paths', () => {
  for (const line of [
    'https://example.com/home/page and https://github.com/Users/list',
    'import x from "src/home/index.ts"; open ./Users/readme',
    'cd ~/project && ls $HOME/.config "%USERPROFILE%"',
    `${slash('', 'home', '<user>', 'x')} ${slash('', 'Users', '...', 'x')}`,
    `${slash('', 'home', 'runner', 'work')} ${slash('', 'Users', 'runner')} C:${'\\'}Users${'\\'}runneradmin`,
    `${slash('', 'home', 'test')} ${slash('C:', 'Users', 'test')} ${slash('', 'home', 'example-user')} ${slash('', 'Users', 'you')}`,
  ]) assert.deepEqual(kinds(line), [], line);
});

test('a personal e-mail address fails; noreply, placeholder and ssh addresses pass', () => {
  assert.deepEqual(kinds(`contact ${at('alex.doe', 'company.io')}`), ['e-mail address']);
  assert.deepEqual(kinds(`<${at('alex', 'mail.co.uk')}>`), ['e-mail address']);
  for (const address of [
    at('12345+someone', 'users.noreply.github.com'), at('noreply', 'github.com'), at('no-reply', 'vendor.dev'),
    at('user', 'example.com'), at('dev', 'site.test'), at('git', 'github.com'),
  ]) {
    assert.equal(isAcceptedEmail(address), true, address);
    assert.deepEqual(kinds(`x ${address} y`), [], address);
  }
  assert.deepEqual(kinds('npm i @types/node@20.19.43 eslint@10.17.0 actions/checkout@3d3c42e5aac5'), []);
});

test('commit identities must use a GitHub noreply address', () => {
  assert.deepEqual(scanIdentity('author', 'Someone', at('12345+someone', 'users.noreply.github.com'), allow), []);
  assert.deepEqual(scanIdentity('committer', 'GitHub', at('noreply', 'github.com'), allow), []);
  assert.deepEqual(scanIdentity('author', 'Someone', at('someone', 'company.io'), allow).map((finding) => finding.kind),
    ['author e-mail is not a GitHub noreply address']);
});

test('a planted session or document identifier fails; synthetic ones pass', () => {
  for (const line of [
    `session ${uuid}`,
    `id: c${token(24)}`,
    `resume session_${token(24)}`,
    `page ${'7a1f9c2e8d4b6a3f'}${'0e5c9b2d7f1a8c3b'}`,
  ]) assert.deepEqual(kinds(line), ['session or document identifier'], line);
  for (const line of [
    `https://docs.google.com/document/${'d'}/${token(44)}/edit`,
    `https://claude.ai/${'chat'}/${uuid}`,
    `https://acme.slack.com/${'archives'}/C0${token(9).toUpperCase()}`,
  ]) assert.ok(kinds(line).includes('document or session link'), line);
  for (const line of [
    '00000000-0000-0000-0000-000000000000', 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    '123e4567-e89b-12d3-a456-426614174000', 'session_0123456789abcdefghij',
    'Generated with [Claude Code](https://claude.ai/code)',
    'https://drive.google.com/drive/folders/fixture-saved', `id: ${'csynthetic'}000000000000001`,
    'git sha 3d3c42e5aac5ba805825da76410c181273ba90b1',
  ]) assert.deepEqual(kinds(line), [], line);
  assert.equal(looksSynthetic('00000000-0000-4000-8000-000000000001'), true);
  assert.equal(looksSynthetic(uuid), false);
});

test('a planted private network address or host name fails; public and example ones pass', () => {
  for (const line of [
    `http://${dotted(10, 1, 2, 3)}:8080`, `ssh ${dotted(192, 168, 1, 23)}`, `host ${dotted(172, 20, 4, 5)}.`,
    `tailnet ${dotted(100, 100, 7, 9)}`, `[${['fd7a', '115c', 'a1e0', '', '1'].join(':')}]`,
  ]) assert.deepEqual(kinds(line), ['private network address'], line);
  assert.deepEqual(kinds(`ip-${[10, 0, 1, 5].join('-')}`), ['private network address']);
  for (const host of [
    dotted('build-box', 'local'), dotted('db-1', 'corp', 'internal'), dotted('laptop', `tail${token(6)}`, 'ts', 'net'),
    dotted('nas-01', 'lan'), dotted('Alexs-MacBook-Pro', 'local'),
  ]) {
    assert.deepEqual(kinds(`connect to ${host}`), ['private host name'], host);
  }
  for (const line of [
    'listen on 127.0.0.1 and 0.0.0.0', 'docs use 192.0.2.10 and 203.0.113.7', 'range 10.0.0.0/8 to 10.255.255.255',
    'version 1.2.3.4', 'copy .env.local and settings.local.json', 'host.docker.internal',
    'if (flags.local || options.local) return iface.internal; bypass internal.corp',
    'a host such as <name>-1.local',
  ]) assert.deepEqual(kinds(line), [], line);
});

test('a planted secret fails; a fake placeholder token passes', () => {
  assert.deepEqual(kinds(`token=${'ghp'}_${token(36)}`), ['secret']);
  assert.deepEqual(kinds(`${'-'.repeat(5)}BEGIN OPENSSH ${'PRIVATE'} KEY${'-'.repeat(5)}`), ['secret']);
  assert.deepEqual(kinds(`token=${'ghp'}_${'x'.repeat(36)}`), []);
});

test('the allow list ignores comments, case and the direction of slashes', () => {
  const list = parseAllowList(`# comment\n\n  ${slash('C:', 'Users', 'Builder')}  \n`);
  assert.deepEqual([...list], [slash('c:', 'users', 'builder')]);
  assert.deepEqual(scanLine(`C:${'\\\\'}users${'\\\\'}builder${'\\\\'}x`, list), []);
  assert.equal(scanLine(`C:${'\\'}Users${'\\'}other`, list).length, 1);
});

test('added lines keep their file and new line number', () => {
  const diff = [
    'diff --git a/a.txt b/a.txt', '--- a/a.txt', '+++ b/a.txt', '@@ -2,0 +3,2 @@ context',
    '+first', '+second', '@@ -9 +11 @@', '-old', '+third', '--- a/gone.txt', '+++ /dev/null', '@@ -1 +0,0 @@', '-x',
  ].join('\n');
  assert.deepEqual(addedLines(diff), [
    { file: 'a.txt', line: 3, text: 'first' },
    { file: 'a.txt', line: 4, text: 'second' },
    { file: 'a.txt', line: 11, text: 'third' },
  ]);
});

const script = fileURLToPath(new URL('hygiene.mjs', import.meta.url));

function repository() {
  const directory = mkdtempSync(join(tmpdir(), 'bellox-hygiene-'));
  const run = (args, identity = at('1+bot', 'users.noreply.github.com')) => execFileSync('git', [
    '-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', ...args,
  ], {
    cwd: directory, encoding: 'utf8', env: {
      ...process.env, GIT_AUTHOR_NAME: 'Bot', GIT_AUTHOR_EMAIL: identity,
      GIT_COMMITTER_NAME: 'Bot', GIT_COMMITTER_EMAIL: identity,
    },
  }).trim();
  run(['init', '--quiet']);
  writeFileSync(join(directory, 'README.md'), 'clean\n');
  run(['add', '.']);
  run(['commit', '--quiet', '-m', 'Start']);
  return { directory, run };
}

function check(directory, base, head, env = {}) {
  const summary = join(directory, '..', `${directory.split(/[\\/]/).pop()}-summary.md`);
  const result = spawnSync(process.execPath, [script], {
    cwd: directory, encoding: 'utf8',
    env: { ...process.env, GITHUB_ACTIONS: 'true', HYGIENE_BASE: base, HYGIENE_HEAD: head, GITHUB_STEP_SUMMARY: summary, ...env },
  });
  const text = readFileSync(summary, 'utf8');
  rmSync(summary, { force: true });
  return { status: result.status, stdout: result.stdout, summary: text };
}

test('the command fails on a planted home path, commit message and identity, and passes a clean change', () => {
  const { directory, run } = repository();
  try {
    const base = run(['rev-parse', 'HEAD']);
    writeFileSync(join(directory, 'notes.md'), `ok\nlog at ${slash('', 'home', 'alex', 'run.log')}\n`);
    run(['add', '.']);
    run(['commit', '--quiet', '-m', `Add notes\n\nAsk ${at('alex', 'company.io')}`], at('alex', 'company.io'));
    const head = run(['rev-parse', 'HEAD']);

    const failed = check(directory, base, head);
    assert.equal(failed.status, 1);
    assert.match(failed.summary, /\| notes\.md:2 \| home path \| `\/ho…ex` \|/);
    assert.match(failed.summary, /author e-mail is not a GitHub noreply address/);
    assert.match(failed.summary, /committer e-mail is not a GitHub noreply address/);
    assert.match(failed.summary, /message line 3 \| e-mail address/);
    assert.match(failed.stdout, /::error file=notes\.md,line=2::Private literal \(home path\)/);
    assert.doesNotMatch(failed.stdout + failed.summary, /home\/alex|alex@company/);

    const title = check(directory, head, head, { PR_TITLE: `Fix for ${at('alex', 'company.io')}` });
    assert.equal(title.status, 1);
    assert.match(title.summary, /pull request title \| e-mail address/);

    run(['reset', '--quiet', '--hard', base]);
    writeFileSync(join(directory, 'notes.md'), 'Contact the maintainers through issues.\n');
    run(['add', '.']);
    run(['commit', '--quiet', '-m', 'Add notes']);
    const clean = check(directory, base, run(['rev-parse', 'HEAD']), { PR_BODY: 'Adds notes.\nNo private data.' });
    assert.equal(clean.status, 0, clean.stdout);
    assert.match(clean.summary, /No private literal found in 1 commit\(s\), 1 added line\(s\), 1 new file name\(s\)/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('without a usable base only the head commit is scanned, and the summary says so', () => {
  const { directory, run } = repository();
  try {
    const head = run(['rev-parse', 'HEAD']);
    const cwd = process.cwd();
    process.chdir(directory);
    try {
      const change = readRange('0'.repeat(40), head);
      assert.equal(change.commits.length, 1);
      assert.deepEqual(change.paths, ['README.md']);
      assert.equal(scanChange(change, allow).length, 0);
    } finally {
      process.chdir(cwd);
    }
    const result = check(directory, 'missing-base', head);
    assert.equal(result.status, 0, result.stdout);
    assert.match(result.summary, /only the head commit was scanned/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

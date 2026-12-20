import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  addedLines, fetchUpstreamTree, findExempt, isAcceptedEmail, looksSynthetic, parseAllowList, parseConfig, readRange, scanChange,
  scanIdentity, scanLine,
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

// An invented worker label (B and digits); fixtures never use a real one.
const label = ['B', '987'].join('');
const manifestKinds = (line) => scanLine(line, allow, { manifest: true }).map((finding) => finding.kind);

test('in an import manifest a worker label fails; the reason without it passes', () => {
  for (const line of [
    `        "reason": "${label}: keeps the fixture home apart."`,
    `        "reason": "Keeps the fixture home apart. ${label}: adds one check."`,
    `        "reason": "Adds one check (${label})."`,
  ]) assert.deepEqual(manifestKinds(line), ['worker label'], line);
  for (const line of [
    '        "reason": "Keeps the fixture home apart. Adds one check."',
    '        "reason": "Hashes SHA-256 and UTF-8 bytes; B2B, Base64, AB12, B-tree and HTTP2 are not labels."',
    '        "path": "packages/bellox/src/index.ts",',
  ]) assert.deepEqual(manifestKinds(line), [], line);
});

// The label that signs an invented worker's comments, in the <role-name>-agent: form agents use.
const agentLabel = `${['B', '999'].join('')}-agent`;
const labels = (line) => scanLine(line, allow, { manifest: true })
  .filter((finding) => finding.kind === 'worker label').map((finding) => finding.value).sort();

test('in an import manifest a worker\'s agent label fails, once per use; other agents\' labels and look-alikes pass', () => {
  for (const line of [
    `        "reason": "${agentLabel}: keeps the fixture home apart."`,
    `        "reason": "Keeps the fixture home apart. ${agentLabel}: adds one check."`,
    `        "reason": "Signed by ${agentLabel}."`,
    `        "reason": "${agentLabel.toUpperCase()}: adds one check."`,
  ]) assert.equal(labels(line).length, 1, line);
  assert.deepEqual(labels(`        "reason": "${agentLabel}: one. ${agentLabel}: two. ${label}: three."`),
    [label, agentLabel, agentLabel]);
  for (const line of [
    '        "reason": "Replies start with OldBlue-agent: or Project-A-PM-agent: at character 0."',
    '        "reason": "Keeps B64-encoded fields, B12-bit samples, B-agent text, AB999-agent and B2B names."',
  ]) assert.deepEqual(labels(line), [], line);
  assert.deepEqual(kinds(`        "reason": "${agentLabel}: adds one check."`), []);
});

test('worker labels are checked in import manifests only', () => {
  const line = `        "reason": "${label}: keeps the fixture home apart."`;
  assert.deepEqual(kinds(line), []);
  const files = ['scripts/upstream-import.json', 'packages/x/upstream-import.json', 'docs/notes.md', 'scripts/upstream-import.json.bak'];
  const findings = scanChange({ lines: files.map((file) => ({ file, line: 4, text: line })), paths: files, commits: [] }, allow);
  assert.deepEqual(findings.map((finding) => `${finding.where} ${finding.kind}`), [
    'scripts/upstream-import.json:4 worker label', 'packages/x/upstream-import.json:4 worker label',
  ]);
});

test('the committed import manifest names no worker', () => {
  const lines = readFileSync(new URL('upstream-import.json', import.meta.url), 'utf8').split('\n');
  const labelled = lines.flatMap((line, index) => (manifestKinds(line).includes('worker label') ? [index + 1] : []));
  assert.deepEqual(labelled, [], `worker labels on lines ${labelled.join(', ')} of scripts/upstream-import.json`);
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
  run(['init', '--quiet', '--object-format=sha1']);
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

test('the command fails on a worker label added to an import manifest, and passes once it is gone', () => {
  const { directory, run } = repository();
  try {
    const base = run(['rev-parse', 'HEAD']);
    const classify = (reason) => {
      mkdirSync(join(directory, 'scripts'), { recursive: true });
      writeFileSync(join(directory, 'scripts', 'upstream-import.json'),
        `${JSON.stringify({ cliImport: { changedPaths: [{ path: 'src/index.ts', reason }] } }, null, 2)}\n`);
      run(['add', '.']);
      run(['commit', '--quiet', '-m', 'Classify the router']);
      return run(['rev-parse', 'HEAD']);
    };
    const failed = check(directory, base, classify(`${label}: routes the fixture command.`));
    assert.equal(failed.status, 1);
    assert.match(failed.summary, /\| scripts\/upstream-import\.json:6 \| worker label \| `\*{4}` \|/);
    assert.match(failed.summary, /delete the worker label and keep the reason/);
    assert.match(failed.stdout, /::error file=scripts\/upstream-import\.json,line=6::Private literal \(worker label\)/);
    assert.doesNotMatch(failed.stdout + failed.summary, new RegExp(label));

    run(['reset', '--quiet', '--hard', base]);
    const clean = check(directory, base, classify('Routes the fixture command.'));
    assert.equal(clean.status, 0, clean.stdout);
    assert.match(clean.summary, /No private literal found/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the command fails on a worker\'s agent label in an import manifest, the same way on every run', () => {
  const { directory, run } = repository();
  try {
    const base = run(['rev-parse', 'HEAD']);
    mkdirSync(join(directory, 'scripts'));
    writeFileSync(join(directory, 'scripts', 'upstream-import.json'), `${JSON.stringify({ cliImport: { changedPaths: [
      { path: 'src/index.ts', reason: `${agentLabel}: routes the fixture command.` },
      { path: 'src/other.ts', reason: 'Replies start with OldBlue-agent: at character 0.' },
    ] } }, null, 2)}\n`);
    run(['add', '.']);
    run(['commit', '--quiet', '-m', 'Classify the router']);
    const head = run(['rev-parse', 'HEAD']);
    const first = check(directory, base, head);
    assert.equal(first.status, 1);
    assert.match(first.summary, /1 private literal\(s\) found/);
    assert.match(first.summary, /\| scripts\/upstream-import\.json:6 \| worker label \| `B99…nt` \|/);
    assert.doesNotMatch(first.stdout + first.summary, new RegExp(agentLabel));
    const again = check(directory, base, head);
    assert.deepEqual([again.status, again.stdout, again.summary], [first.status, first.stdout, first.summary]);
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

test('the allow list also names accepted upstreams', () => {
  const config = parseConfig([
    '# test', slash('C:', 'Users', 'Builder'), `upstream https://example.test/upstream.git ${'a'.repeat(40)}`,
    `upstream https://example.test/upstream256.git ${'b'.repeat(64)}`,
  ].join('\n'));
  assert.deepEqual([...config.allow], [slash('c:', 'users', 'builder')]);
  assert.deepEqual(config.upstreams, [
    { repository: 'https://example.test/upstream.git', commit: 'a'.repeat(40) },
    { repository: 'https://example.test/upstream256.git', commit: 'b'.repeat(64) },
  ]);
  assert.deepEqual(parseConfig(readFileSync(new URL('hygiene-allow.txt', import.meta.url), 'utf8')).upstreams, [{
    repository: 'https://github.com/NickGuAI/HappyHerd.git', commit: 'dc23a567f14af0d3bca765f29104b3738ba6f206',
  }]);
});

test('exempt files apply the ordinary e-mail rules and explicit allowances', () => {
  const address = at('casey.rivera', 'mail-host.dev');
  const allowed = parseAllowList(`# Public upstream attribution, retained unchanged.\n${address}\n`);
  for (const exempt of [false, true]) {
    assert.deepEqual(scanLine(address, new Set(), { exempt }), [{ kind: 'e-mail address', value: address }]);
    assert.deepEqual(scanLine(address.toUpperCase(), allowed, { exempt }), []);
    for (const accepted of [
      at('user', 'example.com'), at('dev', 'site.test'), at('12345+someone', 'users.noreply.github.com'),
      at('noreply', 'github.com'), at('git', 'github.com'),
    ]) assert.deepEqual(scanLine(accepted, new Set(), { exempt }), []);
  }
});

test('exempt files apply the ordinary home-path rules on every system', () => {
  for (const exempt of [false, true]) {
    for (const home of [slash('', 'home', 'casey'), slash('', 'Users', 'casey'), ['C:', 'Users', 'casey'].join('\\')]) {
      assert.deepEqual(scanLine(home, new Set(), { exempt }), [{ kind: 'home path', value: home }]);
      assert.deepEqual(scanLine(home, parseAllowList(home), { exempt }), []);
    }
    for (const home of [slash('', 'home', 'user'), slash('', 'Users', 'example-user'), ['C:', 'Users', 'test'].join('\\')]) {
      assert.deepEqual(scanLine(home, new Set(), { exempt }), []);
    }
  }
});

test('exempt files apply the ordinary document-link rules and explicit allowances', () => {
  const link = `docs.google.com/document/${'d'}/${token(44)}/edit`;
  for (const exempt of [false, true]) {
    assert.deepEqual(scanLine(`https://${link}`, new Set(), { exempt }), [{ kind: 'document or session link', value: link }]);
    assert.deepEqual(scanLine(`https://${link}`, parseAllowList(link), { exempt }), []);
    for (const id of ['fixture-document', 'reference', 'x']) {
      assert.deepEqual(scanLine(`https://docs.google.com/document/${'d'}/${id}/edit`, new Set(), { exempt }), []);
    }
  }
});

test('the import exemption still skips other kinds of literals', () => {
  const line = `${uuid} ${dotted(10, 1, 2, 3)}`;
  assert.deepEqual(scanLine(line).map((finding) => finding.kind), ['private network address', 'session or document identifier']);
  assert.deepEqual(scanLine(line, new Set(), { exempt: true }), []);
});

test('only a changed file with the same blob as its mapped upstream file is exempt', () => {
  const commit = 'a'.repeat(40);
  const manifest = (data) => ({ path: 'scripts/upstream-import.json', data: { repository: 'https://example.test/upstream', commit, ...data } });
  const mappings = [
    { source: 'server/cli/src', target: 'packages/demo/src' },
    { source: 'server/cli/src/special', target: 'packages/demo/src/special' },
    { source: 'server/LICENSE', target: 'licenses/UPSTREAM-LICENSE' },
  ];
  const upstream = new Map([
    ['server/cli/src/same.ts', 'b1'], ['server/cli/src/edited.ts', 'b2'], ['server/cli/src/special/x.ts', 'b3'],
    ['server/LICENSE', 'b4'],
  ]);
  const headBlobs = new Map([
    ['packages/demo/src/same.ts', 'b1'], ['packages/demo/src/edited.ts', 'b2-edited'], ['packages/demo/src/special/x.ts', 'b3'],
    ['licenses/UPSTREAM-LICENSE', 'b4'], ['packages/demo/src/new.ts', 'b9'], ['docs/notes.md', 'b1'],
  ]);
  const changed = [...headBlobs.keys()];
  const reads = [];
  const upstreamTree = (repository, at) => {
    reads.push(`${repository}@${at}`);
    return upstream;
  };
  const { exempt, report } = findExempt({
    changed, manifests: [manifest({ mappings })], headBlobs, upstreamTree,
    upstreams: [{ repository: 'https://example.test/upstream.git', commit }],
  });
  assert.deepEqual([...exempt.keys()].sort(), ['licenses/UPSTREAM-LICENSE', 'packages/demo/src/same.ts', 'packages/demo/src/special/x.ts']);
  assert.equal(exempt.get('packages/demo/src/special/x.ts').source, 'server/cli/src/special/x.ts');
  assert.deepEqual(report.map(({ files, differ, note }) => ({ files, differ, note })), [{ files: 3, differ: 2, note: '' }]);
  assert.deepEqual(reads, [`https://example.test/upstream@${commit}`]);

  const other = findExempt({
    changed, manifests: [manifest({ mappings, commit: 'b'.repeat(40) })], headBlobs, upstreamTree,
    upstreams: [{ repository: 'https://example.test/upstream.git', commit }],
  });
  assert.equal(other.exempt.size, 0);
  assert.match(other.report[0].note, /not an accepted upstream commit/);
  const failing = findExempt({
    changed, manifests: [manifest({ mappings })], headBlobs, upstreams: [{ repository: 'https://example.test/upstream', commit }],
    upstreamTree: () => { throw new Error('network down'); },
  });
  assert.equal(failing.exempt.size, 0);
  assert.match(failing.report[0].note, /could not read the upstream \(network down\); nothing is exempt/);
});

function gitIn(directory) {
  const identity = at('1+bot', 'users.noreply.github.com');
  return (...args) => execFileSync('git', ['-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', ...args], {
    cwd: directory, encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 'Bot', GIT_AUTHOR_EMAIL: identity, GIT_COMMITTER_NAME: 'Bot', GIT_COMMITTER_EMAIL: identity },
  }).trim();
}

const writeIn = (directory) => (path, text) => {
  mkdirSync(join(directory, dirname(path)), { recursive: true });
  writeFileSync(join(directory, path), text);
};

for (const [headFormat, upstreamFormat] of [['sha1', 'sha1'], ['sha256', 'sha1'], ['sha1', 'sha256'], ['sha256', 'sha256']]) {
test(`the command exempts unchanged files and scans edits (${headFormat} head, ${upstreamFormat} upstream)`, () => {
  const directory = mkdtempSync(join(tmpdir(), 'bellox-hygiene-import-'));
  try {
    const upstreamDir = join(directory, 'upstream');
    const repo = join(directory, 'repo');
    mkdirSync(upstreamDir);
    mkdirSync(repo);
    const address = at('casey.rivera', 'mail-host.dev');
    const imported = {
      'email.ts': `// Public attribution: ${address}\n`,
      'home.ts': `// ${slash('', 'Users', 'casey')}\n`,
      'placeholder.ts': `// ${slash('', 'home', 'user')}\n`,
      'document.ts': `// https://docs.google.com/document/${'d'}/${token(44)}/edit\n`,
      'accepted.ts': `// ${at('user', 'example.com')}\n// https://docs.google.com/document/${'d'}/fixture-document/edit\n`,
      'same.ts': `// ${uuid}\n// ${dotted(10, 1, 2, 3)}\n`,
      'binary.bin': Buffer.from([0, 255, 128, 195, 169, 10]),
    };
    const upstreamGit = gitIn(upstreamDir);
    const upstreamWrite = writeIn(upstreamDir);
    upstreamGit('init', '--quiet', `--object-format=${upstreamFormat}`);
    for (const [file, text] of Object.entries(imported)) upstreamWrite(`server/cli/src/${file}`, text);
    upstreamWrite('server/cli/src/edited.ts', imported['same.ts']);
    upstreamGit('add', '.');
    upstreamGit('commit', '--quiet', '-m', 'Upstream');
    const pinned = upstreamGit('rev-parse', 'HEAD');
    const tree = fetchUpstreamTree(upstreamDir, pinned);
    assert.equal(tree.get('server/cli/src/binary.bin'), upstreamGit('rev-parse', `${pinned}:server/cli/src/binary.bin`));

    const git = gitIn(repo);
    const write = writeIn(repo);
    git('init', '--quiet', `--object-format=${headFormat}`);
    copyFileSync(script, join(repo, 'hygiene.mjs'));
    copyFileSync(new URL('./git-blob.mjs', import.meta.url), join(repo, 'git-blob.mjs'));
    const source = 'https://example.test/upstream.git';
    const config = `upstream ${source} ${pinned}\n`;
    write('hygiene-allow.txt', config);
    write('README.md', 'Demo.\n');
    git('add', '.');
    git('commit', '--quiet', '-m', 'Start');
    const base = git('rev-parse', 'HEAD');
    write('scripts/upstream-import.json', JSON.stringify({
      schemaVersion: 2, repository: source, commit: pinned,
      mappings: [{ source: 'server/cli/src', target: 'packages/demo/src' }], excluded: [],
    }, null, 2));
    write('packages/demo/src/email.ts', imported['email.ts']);
    git('add', '.');
    git('commit', '--quiet', '-m', 'Import');
    let head = git('rev-parse', 'HEAD');

    const run = (scriptPath) => {
      const summary = join(directory, 'summary.md');
      writeFileSync(summary, '');
      const result = spawnSync(process.execPath, [scriptPath], {
        cwd: repo, encoding: 'utf8',
        env: {
          ...process.env, GITHUB_ACTIONS: 'true', HYGIENE_BASE: base, HYGIENE_HEAD: head,
          GITHUB_STEP_SUMMARY: summary, HYGIENE_UPSTREAM_DIR: upstreamDir,
        },
      });
      return { status: result.status, output: result.stdout + result.stderr, summary: readFileSync(summary, 'utf8') };
    };
    const email = run(join(repo, 'hygiene.mjs'));
    assert.equal(email.status, 1, email.output);
    assert.match(email.summary, /\*\*Imported unchanged:\*\* 1 file\(s\) and 1 line\(s\) are exempt/);
    assert.match(email.summary, /\| packages\/demo\/src\/email.ts:1 \| e-mail address \|/);
    assert.match(email.summary, /^1 private literal\(s\) found/m);

    write('hygiene-allow.txt', `${config}# Public upstream attribution, retained unchanged.\n${address}\n`);
    git('add', '.');
    git('commit', '--quiet', '-m', 'Allow public upstream attribution');
    head = git('rev-parse', 'HEAD');
    const allowed = run(join(repo, 'hygiene.mjs'));
    assert.equal(allowed.status, 0, allowed.output);
    assert.match(allowed.summary, /No private literal found/);

    for (const [file, text] of Object.entries(imported)) write(`packages/demo/src/${file}`, text);
    write('packages/demo/src/edited.ts', `${imported['same.ts']}// one more line\n`);
    git('add', '.');
    git('commit', '--quiet', '-m', 'Import remaining fixtures');
    head = git('rev-parse', 'HEAD');
    // Classification follows the committed head, even if working files differ.
    write('packages/demo/src/edited.ts', imported['same.ts']);
    write('packages/demo/src/same.ts', 'different working bytes\n');
    const result = run(join(repo, 'hygiene.mjs'));
    assert.equal(result.status, 1, result.output);
    assert.match(result.summary, /\*\*Imported unchanged:\*\* 7 file\(s\) and 8 line\(s\) are exempt/);
    assert.match(result.summary, /\| `scripts\/upstream-import.json` \| .+ \| 7 \| 1 \| – \|/);
    assert.match(result.summary, /\| packages\/demo\/src\/home.ts:1 \| home path \|/);
    assert.match(result.summary, /\| packages\/demo\/src\/document.ts:1 \| document or session link \|/);
    assert.match(result.summary, /\| packages\/demo\/src\/edited.ts:1 \| session or document identifier \|/);
    assert.match(result.summary, /\| packages\/demo\/src\/edited.ts:2 \| private network address \|/);
    assert.doesNotMatch(result.summary, /email\.ts|placeholder\.ts|same\.ts|accepted\.ts/);
    assert.match(result.summary, /^4 private literal\(s\) found/m);

    // Through a linked folder (a junction on Windows) the command must still run.
    const link = join(directory, 'linked');
    symlinkSync(repo, link, 'junction');
    const linked = run(join(link, 'hygiene.mjs'));
    assert.equal(linked.status, 1, linked.output);
    assert.match(linked.summary, /^4 private literal\(s\) found/m);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
}

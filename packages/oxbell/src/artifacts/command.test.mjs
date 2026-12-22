import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { ARTIFACT_HELP, handleArtifactCommand } from '../../dist/artifacts/index.js';
import { createFakeVercel } from './fake-vercel.mjs';

const cleanups = [];
after(() => cleanups.forEach((cleanup) => cleanup()));

function folder() {
  const directory = mkdtempSync(join(tmpdir(), 'oxbell-artifacts-test-'));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/** A fake vercel, a OxBell home and a working folder with review.html. */
function setup(settings) {
  const vercel = createFakeVercel(settings);
  cleanups.push(vercel.cleanup);
  const cwd = folder();
  writeFileSync(join(cwd, 'review.html'), '<h1>Review</h1>');
  return { vercel, cwd, env: { ...vercel.env, OXBELL_HOME_DIR: folder() } };
}

/** Runs `oxbell artifact ...` in this process and collects what it prints. */
async function oxbell(args, { env, cwd, stdin } = {}) {
  const stdout = [];
  const stderr = [];
  const code = await handleArtifactCommand(args, {
    env, cwd, print: (text) => stdout.push(text), error: (text) => stderr.push(text), stdin: async () => stdin,
  });
  return { code, stdout: stdout.join('\n'), stderr: stderr.join('\n') };
}

test('publish, list and comments as text', async () => {
  const { vercel, cwd, env } = setup();
  const published = await oxbell(['publish', 'review.html'], { env, cwd });
  const url = `https://${vercel.state().deployments[1].url}`;
  assert.equal(published.code, 0);
  assert.equal(published.stdout, [
    url,
    'New artifact review, a preview in the Vercel project oxbell-review.',
    'Comment on the page with the Vercel Toolbar. Read comments: oxbell artifact comments review --new',
  ].join('\n'));
  assert.equal((await oxbell(['list'], { env, cwd })).stdout, ['review', url, 'comments not checked yet', join(cwd, 'review.html')].join('\t'));

  const thread = vercel.comment('oxbell-review', 'Make the heading blue.\nAnd bigger.');
  const comments = await oxbell(['comments', 'review', '--new'], { env, cwd });
  assert.match(comments.stdout, new RegExp(`^Thread ${thread} on /\\n  \\[new\\] reviewer, 2026-12-19T12:00:\\d\\d\\.000Z:\\n    Make the heading blue\\.\\n    And bigger\\.$`));
  assert.equal((await oxbell(['comments', 'review', '--new'], { env, cwd })).stdout, 'No new comments.');
  assert.match((await oxbell(['comments', 'review'], { env, cwd })).stdout, /^Thread \S+ on \/\n {2}reviewer, /, 'without --new: listed, not marked new');
});

test('the agent loop with --json: publish, poll twice, reply, resolve', async () => {
  const { vercel, cwd, env } = setup();
  const published = JSON.parse((await oxbell(['publish', 'review.html', '--json'], { env, cwd })).stdout);
  assert.equal(published.created, true);
  assert.equal(published.artifact.name, 'review');
  assert.equal('seen' in published.artifact, false);

  const thread = vercel.comment('oxbell-review', 'Shorter title?');
  const poll1 = JSON.parse((await oxbell(['comments', 'review', '--new', '--json'], { env, cwd })).stdout);
  const poll2 = JSON.parse((await oxbell(['comments', 'review', '--new', '--json'], { env, cwd })).stdout);
  assert.deepEqual(poll1.threads.map((item) => item.id), [thread]);
  assert.deepEqual(poll2.threads, []);

  writeFileSync(join(cwd, 'reply.md'), 'Shortened to **four** words.');
  const replied = JSON.parse((await oxbell(['reply', 'review', thread, '--file', 'reply.md', '--json'], { env, cwd })).stdout);
  assert.equal(replied.message.text, 'Shortened to **four** words.');
  assert.equal((await oxbell(['reply', 'review', thread, '--file', '-'], { env, cwd, stdin: 'And from stdin.' })).stdout, `Replied in thread ${thread}.`);
  assert.equal((await oxbell(['resolve', 'review', thread, '--message', 'Done.'], { env, cwd })).stdout, `Resolved thread ${thread}, with a closing reply.`);

  const dashed = vercel.comment('oxbell-review', 'Another?', { newId: '-x7Kq' });
  assert.equal((await oxbell(['resolve', 'review', '--', dashed], { env, cwd })).stdout, `Resolved thread ${dashed}.`);

  const [stored] = vercel.state().threads;
  assert.deepEqual(stored.messages.map((message) => message.text), ['Shorter title?', 'Shortened to **four** words.', 'And from stdin.', 'Done.']);
  assert.equal(stored.resolved, true);
  assert.equal(JSON.parse((await oxbell(['list', '--json'], { env, cwd })).stdout).artifacts[0].checked.openThreads, 1);
});

test('failures print a JSON error with a code, or one line on standard error', async () => {
  const { cwd, env } = setup({ signedIn: false });
  const json = await oxbell(['publish', 'review.html', '--json'], { env, cwd });
  assert.equal(json.code, 1);
  assert.deepEqual(JSON.parse(json.stdout), {
    error: 'The Vercel CLI is not signed in. Run `vercel login`, then try again.',
    code: 'not-signed-in',
    detail: 'Error: No existing credentials found. Please run `vercel login` or pass "--token"',
  });
  const text = await oxbell(['comments', 'nothing'], { env, cwd });
  assert.deepEqual([text.code, text.stdout], [1, '']);
  assert.match(text.stderr, /^Error: No published artifact "nothing"\. Run `oxbell artifact list`/);
  assert.deepEqual(JSON.parse((await oxbell(['list', '--json'], { env: { PATH: folder(), OXBELL_HOME_DIR: folder() }, cwd })).stdout), { artifacts: [] });
});

test('a wrong command or wrong arguments exit 2 with the usage', async () => {
  const { cwd, env } = setup();
  for (const args of [
    ['deploy'], ['publish'], ['list', '--new'], ['comments', 'review', '--unknown'],
    ['reply', 'review', 'thr_1'], ['reply', 'review', 'thr_1', '--message', 'a', '--file', 'b'],
  ]) {
    const result = await oxbell(args, { env, cwd });
    assert.equal(result.code, 2, args.join(' '));
    assert.match(result.stderr, /^Error: (Usage: oxbell artifact \w+|Unknown artifact command: deploy)/, args.join(' '));
  }
});

test('help lists every command', async () => {
  for (const args of [[], ['--help'], ['help']]) assert.deepEqual(await oxbell(args), { code: 0, stdout: ARTIFACT_HELP, stderr: '' });
  for (const command of ['publish <path>', 'list', 'comments <artifact> [--new]', 'reply <artifact> <thread>', 'resolve <artifact> <thread>']) {
    assert.ok(ARTIFACT_HELP.includes(`oxbell artifact ${command}`), command);
  }
});

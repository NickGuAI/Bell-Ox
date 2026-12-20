import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { listComments, publishArtifact, readRecord, replyToThread, resolveThread } from '../../dist/artifacts/index.js';
import { createFakeVercel } from './fake-vercel.mjs';

const cleanups = [];
after(() => cleanups.forEach((cleanup) => cleanup()));

function folder() {
  const directory = mkdtempSync(join(tmpdir(), 'bellox-artifacts-test-'));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function fakeVercel(settings) {
  const vercel = createFakeVercel(settings);
  cleanups.push(vercel.cleanup);
  return vercel;
}

/** An artifact named "review", published to a new fake vercel. */
async function published(settings) {
  const vercel = fakeVercel(settings);
  const home = folder();
  const page = join(folder(), 'review.html');
  writeFileSync(page, '<h1>Review</h1>');
  await publishArtifact(page, { home, env: vercel.env });
  return { vercel, home, options: { home, env: vercel.env } };
}

/** Each thread with the texts of its new messages. */
const newTexts = (threads) => threads.map((thread) => [thread.id, thread.messages.filter((message) => message.new).map((message) => message.text)]);

test('polling with --new returns each comment once, across polls', async () => {
  const { vercel, home, options } = await published();
  const first = vercel.comment('bellox-review', 'The title is too long.');

  const poll1 = await listComments('review', { ...options, onlyNew: true });
  assert.deepEqual(newTexts(poll1.threads), [[first, ['The title is too long.']]]);
  assert.equal(poll1.threads[0].page, '/');
  assert.equal(poll1.threads[0].messages[0].author, 'reviewer');
  assert.match(poll1.threads[0].messages[0].createdAt, /^2026-12-19T12:00:\d\d\.000Z$/);

  vercel.comment('bellox-review', 'And the chart has no unit.', { thread: first });
  const second = vercel.comment('bellox-review', 'Typo in the footer.', { path: '/notes.html' });
  const poll2 = await listComments('review', { ...options, onlyNew: true });
  assert.deepEqual(newTexts(poll2.threads), [[first, ['And the chart has no unit.']], [second, ['Typo in the footer.']]]);
  assert.equal(poll2.threads[1].page, '/notes.html');
  assert.equal(poll2.threads[0].messages.length, 2, 'the thread keeps its earlier message, as not new');

  const poll3 = await listComments('review', { ...options, onlyNew: true });
  assert.deepEqual(poll3.threads, []);

  const [artifact] = await readRecord(home);
  assert.equal(artifact.checked.openThreads, 2);
  const lists = vercel.calls().filter((args) => args[0] === 'comments' && args[1] === 'list');
  assert.equal(lists.length, 3);
  for (const args of lists) {
    assert.ok(args.includes(`--project=${artifact.project.id}`) && args.includes('--all-branches') && args.includes('--json'));
  }
});

test('a thread longer than the window that list carries is read in full with inspect', async () => {
  const { vercel, options } = await published();
  const long = vercel.comment('bellox-review', 'One');
  vercel.comment('bellox-review', 'Two', { thread: long });
  vercel.comment('bellox-review', 'Three', { thread: long });
  const short = vercel.comment('bellox-review', 'Alone');

  const { threads } = await listComments('review', options);

  assert.deepEqual(threads.map((thread) => [thread.id, thread.messages.map((message) => message.text)]), [
    [long, ['One', 'Two', 'Three']],
    [short, ['Alone']],
  ]);
  assert.deepEqual(vercel.calls().filter((args) => args[1] === 'inspect').map((args) => args.at(-1)), [long]);
});

test('without --new every open thread is listed, and nothing is marked as returned', async () => {
  const { vercel, options } = await published();
  const thread = vercel.comment('bellox-review', 'Looks good.');
  assert.deepEqual(newTexts((await listComments('review', options)).threads), [[thread, ['Looks good.']]]);
  assert.deepEqual(newTexts((await listComments('review', { ...options, onlyNew: true })).threads), [[thread, ['Looks good.']]]);
});

test('a reply reaches vercel unchanged on standard input, and is not returned as new', async () => {
  const { vercel, options } = await published();
  const thread = vercel.comment('bellox-review', 'Can you shorten it?');
  await listComments('review', { ...options, onlyNew: true });
  const text = 'Done: "Q4 & Q1" -> one line. 100% shorter!\n\n- `code` kept\n- ünïcode kept';

  const { message } = await replyToThread('review', thread, text, options);

  const stored = vercel.state().threads[0].messages.at(-1);
  assert.equal(stored.text, text);
  assert.equal(message.id, stored.id);
  const call = vercel.state().calls.at(-1);
  assert.deepEqual(call.args, ['comments', 'reply', `--project=${vercel.state().projects[0].id}`, '--scope=team_fixture', '--file=-', '--json', '--', thread]);
  assert.equal(call.input, text);
  assert.deepEqual((await listComments('review', { ...options, onlyNew: true })).threads, []);
});

test('resolve closes a thread, after an optional closing reply', async () => {
  const { vercel, options } = await published();
  const one = vercel.comment('bellox-review', 'Fix the logo.');
  const two = vercel.comment('bellox-review', 'Swap the colours.');

  const closed = await resolveThread('review', one, { ...options, message: 'Fixed in the new preview.' });
  await resolveThread('review', two, options);

  assert.equal(closed.resolved, true);
  assert.equal(closed.reply.text, 'Fixed in the new preview.');
  assert.deepEqual(vercel.state().threads.map((thread) => [thread.id, thread.resolved, thread.messages.length]), [[one, true, 2], [two, true, 1]]);
  const comments = vercel.calls().filter((args) => args[0] === 'comments');
  assert.deepEqual(comments.map((args) => [args[1], args.at(-1)]), [
    ['inspect', one], ['reply', one], ['inspect', one], ['resolve', one], ['inspect', two], ['resolve', two],
  ]);
  assert.ok(comments[3].includes('--yes'));
  assert.deepEqual((await listComments('review', options)).threads, []);
});

test('a thread ID that starts with "-" is passed after "--", never as an option', async () => {
  const { vercel, options } = await published();
  const thread = vercel.comment('bellox-review', 'One', { newId: '-x7Kq' });
  vercel.comment('bellox-review', 'Two', { thread });
  vercel.comment('bellox-review', 'Three', { thread });

  const { threads } = await listComments('review', { ...options, onlyNew: true });
  await replyToThread('review', thread, 'Answer', options);
  await resolveThread('review', thread, options);

  assert.deepEqual(newTexts(threads), [['-x7Kq', ['One', 'Two', 'Three']]]);
  const calls = vercel.calls().filter((args) => args.includes('-x7Kq'));
  assert.deepEqual(calls.map((args) => [args[1], args.slice(-2)]), [
    ['inspect', ['--', '-x7Kq']], ['inspect', ['--', '-x7Kq']], ['reply', ['--', '-x7Kq']],
    ['inspect', ['--', '-x7Kq']], ['resolve', ['--', '-x7Kq']],
  ]);
  assert.deepEqual(vercel.state().threads[0].messages.at(-1).text, 'Answer');
  assert.equal(vercel.state().threads[0].resolved, true);
});

test('every page of open threads is read', async () => {
  const { vercel, options } = await published({ pageSize: 2 });
  const ids = ['One', 'Two', 'Three'].map((text) => vercel.comment('bellox-review', text));

  const { threads } = await listComments('review', options);

  assert.deepEqual(threads.map((thread) => thread.id), ids);
  const pages = vercel.calls().filter((args) => args[1] === 'list');
  assert.deepEqual(pages.map((args) => args.find((arg) => arg.startsWith('--next=')) ?? null), [null, '--next=2']);
});

test('a bad thread ID, an empty reply or an unknown artifact stops before vercel runs', async () => {
  const { vercel, options } = await published();
  const before = vercel.calls().length;
  await assert.rejects(replyToThread('review', 'thr_1 & more', 'Hello', options), { name: 'ArtifactError', code: 'invalid' });
  await assert.rejects(resolveThread('review', 'thr_1', { ...options, message: ' ' }), { name: 'ArtifactError', code: 'invalid' });
  await assert.rejects(listComments('nothing', options), (error) => {
    assert.equal(error.code, 'not-found');
    assert.match(error.message, /bellox artifact list/);
    return true;
  });
  assert.equal(vercel.calls().length, before);
});

test('an error from vercel comes back with its message', async () => {
  const { options } = await published();
  await assert.rejects(replyToThread('review', 'thr_404', 'Hello', options), (error) => {
    assert.equal(error.code, 'failed');
    assert.equal(error.message, '`vercel comments inspect` failed: Thread not found');
    return true;
  });
});

test('comments give the same clear messages when vercel is missing, too old or signed out', async () => {
  const { home } = await published();
  await assert.rejects(listComments('review', { home, env: { PATH: folder() } }), { name: 'VercelError', code: 'missing' });
  for (const [settings, code] of [[{ version: '60.0.0' }, 'too-old'], [{ signedIn: false }, 'not-signed-in']]) {
    const other = fakeVercel(settings);
    await assert.rejects(listComments('review', { home, env: other.env, onlyNew: true }), { name: 'VercelError', code });
    assert.ok(other.calls().every((args) => args[0] !== 'comments'), '`vercel comments` never runs');
  }
});

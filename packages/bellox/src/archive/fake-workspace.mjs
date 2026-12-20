// Offline Workspace state shared by the real Google adapter and Hub watcher.
// This file is also the fake gwscli executable; it never invokes a Google CLI.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGwscli } from '../../dist/google/gwscli.js';
import { createWorkspace } from '../../dist/google/workspace.js';

const EXECUTABLE = fileURLToPath(import.meta.url);
const BRIDGE = fileURLToPath(new URL('./fake-watch.py', import.meta.url));
const ACCOUNT = 'owner@example.invalid';
const OWNER = 'Fixture Owner';
const START = '2026-01-02T12:00:00.000Z';
const load = (path) => JSON.parse(readFileSync(path, 'utf8'));
const store = (path, state) => writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`);
const paragraph = (content) => ({ paragraph: { elements: [{ textRun: { content: `${content}\n` } }] } });

function post(state, content, authorName = OWNER) {
  if (typeof content !== 'string' || !content || typeof authorName !== 'string' || !authorName) {
    throw new Error('Fake Workspace posts require content and an author.');
  }
  state.counter += 1;
  const time = new Date(Date.parse(START) + state.counter * 1000).toISOString();
  return { postId: `fixture-post-${state.counter}`, authorName, content, createTime: time, modifiedTime: time };
}

function flatPost(value) {
  const { postId, authorName, content, modifiedTime } = value;
  return { postId, authorName, content, modifiedTime };
}

function main() {
  const path = process.env.FAKE_UWA_WORKSPACE_STATE;
  if (!path) throw new Error('Fake Workspace requires its explicit state file.');
  const state = load(path);
  const args = process.argv.slice(2);
  state.calls.push(['gwscli', ...args]);
  try {
    let result;
    if (JSON.stringify(args) === JSON.stringify(['people', 'get_user_profile'])) {
      result = { emailAddress: state.account, name: state.owner };
    } else if (JSON.stringify(args) === JSON.stringify(['docs', 'read_doc', `--documentId=${state.documentId}`])) {
      result = { content: state.document };
    } else if (JSON.stringify(args) === JSON.stringify(['drive', 'read_file_content', `--fileId=${state.documentId}`, '--includeComments'])) {
      result = { commentThreads: state.threads.map((thread) => ({
        commentId: thread.commentId, status: thread.status,
        headPost: flatPost(thread.headPost), replies: thread.replies.map(flatPost),
      })) };
    } else if (args.length === 5 && args[0] === 'drive' && args[1] === 'add_comment_reply'
      && args[2] === `--fileId=${state.documentId}` && args[3].startsWith('--commentId=')
      && args[4].startsWith('--replyContent=')) {
      const thread = state.threads.find((item) => item.commentId === args[3].slice('--commentId='.length));
      if (!thread) throw new Error('Fake Workspace reply names an unknown thread.');
      const reply = post(state, args[4].slice('--replyContent='.length), state.owner);
      thread.replies.push(reply);
      result = flatPost(reply);
    } else {
      throw new Error('Unexpected fake Workspace command.');
    }
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } finally {
    store(path, state);
  }
}

/** Stateful fake services; cleanup removes only this fixture's new directory. */
export function fakeWorkspace(t) {
  const directory = mkdtempSync(join(tmpdir(), 'bellox-uwa-workspace-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const statePath = join(directory, 'workspace.json');
  const watcherDirectory = join(directory, 'watcher');
  const documentId = 'fixture-launch-hub';
  const tabId = 'fixture-project-a';
  store(statePath, {
    documentId, tabId, account: ACCOUNT, owner: OWNER, pm: 'Launch PM', session: 'fixture-session-a',
    start: START, counter: 0, threads: [], calls: [], sends: [],
    document: {
      documentId, title: 'Fixture launch workspace',
      tabs: [
        { tabProperties: { tabId: 'fixture-readme', title: 'README' }, documentTab: {
          body: { content: [paragraph('Fixture launch hub'), paragraph('Who may trigger agents'), paragraph(`- ${OWNER}`)] },
          commentAnchors: {},
        } },
        { tabProperties: { tabId, title: 'Fixture sum project' }, documentTab: {
          body: { content: [
            paragraph('PM: Launch PM, session fixture-session-a. PM Doc: fixture job context.'),
            paragraph('Fixture operands: 2 and 3.'),
            paragraph('Acceptance criteria: return the sum, repeat the addition, and include discussion and accepted-answer citations.'),
            paragraph('The person reviews and accepts the result in the Workspace thread.'),
          ] },
          commentAnchors: {},
        } },
      ],
    },
  });
  const update = (change) => {
    const state = load(statePath);
    const result = change(state);
    store(statePath, state);
    return result;
  };
  return {
    documentId,
    workspace: createWorkspace(createGwscli({
      account: ACCOUNT, executable: EXECUTABLE,
      env: { FAKE_UWA_WORKSPACE_STATE: statePath }, timeoutMs: 5000,
    })),
    readState: () => load(statePath),
    readWatcherState() {
      const folder = join(watcherDirectory, documentId);
      const read = (name) => existsSync(join(folder, name)) ? load(join(folder, name)) : {};
      return { places: {}, seen: {}, ...read('hub.json'), watcher: read(`tab-${tabId}.json`) };
    },
    addRequest({ content, criteria, author = OWNER }) {
      return update((state) => {
        const text = criteria === undefined ? content : `${content}\nAcceptance criteria: ${criteria}`;
        const headPost = post(state, text, author);
        const commentId = `fixture-thread-${state.counter}`;
        const anchorId = `fixture-anchor-${state.counter}`;
        state.threads.push({ commentId, anchorId, status: 'OPEN', plainTextQuote: 'Fixture operands: 2 and 3.', headPost, replies: [] });
        const page = state.document.tabs.find((tab) => tab.tabProperties.tabId === tabId).documentTab;
        page.commentAnchors[anchorId] = { anchorId, ranges: [{ tabId }] };
        return commentId;
      });
    },
    personReply(commentId, content) {
      return update((state) => {
        const thread = state.threads.find((item) => item.commentId === commentId);
        if (!thread) throw new Error('Fake Workspace reply names an unknown thread.');
        const reply = post(state, content);
        thread.replies.push(reply);
        return reply;
      });
    },
    poll() {
      const result = spawnSync('python3', [BRIDGE, statePath, watcherDirectory], {
        encoding: 'utf8', timeout: 10_000, maxBuffer: 1_000_000,
        env: { PATH: process.env.PATH, PYTHONDONTWRITEBYTECODE: '1' },
      });
      if (result.error?.code === 'ENOENT') throw new Error('The offline launch proof requires python3 on POSIX.');
      if (result.error) throw new Error(`Fake watcher bridge could not finish: ${result.error.code ?? 'unknown error'}.`);
      if (result.status !== 0) throw new Error(`Fake watcher bridge failed: ${result.stderr.slice(0, 2000)}`);
      return JSON.parse(result.stdout);
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === EXECUTABLE) {
  try { main(); } catch (error) {
    process.stderr.write(`Error: ${error.message.slice(0, 500)}\n`);
    process.exitCode = 1;
  }
}

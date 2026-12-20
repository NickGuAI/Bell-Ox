import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createGwscli } from '../google/gwscli.js';
import { archiveProjectManagerTab, createProjectManagerTab } from './hub.js';

const directories: string[] = [];
const options = {
  hub: { documentId: 'fixture-hub', account: 'owner@example.com' },
  projectId: 'fixture-project',
  projectName: 'Example Project',
  sessionId: 'fixture-session',
  tabId: 't.fixture-pm',
};
const header = 'PM: Example Project PM, session fixture-session.';

function document(line?: string, extra: Record<string, unknown> = {}) {
  return { content: {
    revisionId: 'fixture-revision',
    tabs: line ? [{
      tabProperties: { tabId: options.tabId, title: `${options.projectName} PM` },
      documentTab: { body: { content: [{ paragraph: { elements: [{ textRun: { content: `${line}\n` } }] } }] } },
    }] : [],
    ...extra,
  } };
}

async function fixture(scenario: Record<string, unknown>) {
  const dir = await mkdtemp(join(tmpdir(), 'bellox-pm-hub-test-'));
  directories.push(dir);
  await writeFile(join(dir, 'scenario.json'), JSON.stringify({
    'people get_user_profile': { stdout: { emailAddress: options.hub.account, name: 'Owner' } },
    ...scenario,
  }));
  const gwscli = createGwscli({
    account: options.hub.account,
    executable: fileURLToPath(new URL('../google/testing/fake-gwscli.mjs', import.meta.url)),
    env: { ...process.env, FAKE_GWSCLI_DIR: dir },
  });
  return {
    gwscli,
    calls: async (): Promise<string[][]> => (await readFile(join(dir, 'calls.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line)),
  };
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('project-manager Hub tabs through gwscli', () => {
  it('adds one tab and watcher-compatible header in one batch, then verifies it', async () => {
    const fake = await fixture({
      'docs read_doc': [{ stdout: document() }, { stdout: document(header) }],
      'docs update_doc': { stdout: { replies: [{ addDocumentTab: { tabProperties: { tabId: options.tabId } } }, {}] } },
    });
    expect(await createProjectManagerTab(options, fake)).toEqual({
      tabId: options.tabId,
      tabUrl: 'https://docs.google.com/document/d/fixture-hub/edit?tab=t.fixture-pm',
    });
    const calls = await fake.calls();
    expect(calls.map((call) => call.slice(0, 2).join(' '))).toEqual([
      'people get_user_profile', 'docs read_doc', 'docs update_doc', 'docs read_doc',
    ]);
    const requests = calls[2].filter((arg) => arg.startsWith('--requests=')).map((arg) => JSON.parse(arg.slice('--requests='.length)));
    expect(requests).toEqual([
      { addDocumentTab: { tabProperties: { tabId: options.tabId, title: `${options.projectName} PM` } } },
      { insertText: { location: { tabId: options.tabId, index: 1 }, text: `${header}\nProject: fixture-project\n\nAdd a comment here to give this project manager a task.\n` } },
    ]);
    expect(requests[1].insertText.text.split('\n')[0]).toMatch(/^PM: ([^,]+), session ([\w-]+)\.(?:\s|$)/);
  });

  it('reuses an already verified nested tab without another write', async () => {
    const nested = document(header).content.tabs[0];
    const fake = await fixture({ 'docs read_doc': { stdout: document(undefined, {
      tabs: [{ tabProperties: { tabId: 'fixture-parent' }, childTabs: [nested] }],
    }) } });
    expect((await createProjectManagerTab(options, fake)).tabId).toBe(options.tabId);
    expect((await fake.calls()).length).toBe(2);
  });

  it('does not overwrite another session sharing a tab ID', async () => {
    const fake = await fixture({ 'docs read_doc': { stdout: document('PM: Other, session other-session.') } });
    await expect(createProjectManagerTab(options, fake)).rejects.toThrow('different session');
    expect((await fake.calls()).length).toBe(2);
  });

  it('fails when gwscli exits successfully but its update did not create the expected header', async () => {
    const fake = await fixture({
      'docs read_doc': { stdout: document() },
      'docs update_doc': { stdout: { replies: [{ error: 'synthetic request failure' }] } },
    });
    await expect(createProjectManagerTab(options, fake)).rejects.toThrow('could not be verified');
  });

  it('reports account mismatch before reading or editing the Hub', async () => {
    const fake = await fixture({
      'people get_user_profile': { stdout: { emailAddress: 'other@example.com' } },
    });
    await expect(createProjectManagerTab(options, fake)).rejects.toThrow('but BellOx uses');
    expect((await fake.calls()).length).toBe(1);
  });

  it('keeps Google refusal actionable without accepting an unverified tab', async () => {
    const fake = await fixture({
      'docs read_doc': { stdout: document() },
      'docs update_doc': { code: 1, stderr: 'Error: PERMISSION_DENIED' },
    });
    await expect(createProjectManagerTab(options, fake)).rejects.toThrow('Ask the owner for access');
    expect((await fake.calls()).length).toBe(3);
  });

  it('archives the routing header and title while keeping all existing text and discussion', async () => {
    const fake = await fixture({
      'docs read_doc': [{ stdout: document(header) }, { stdout: document(`Archived ${header}`) }],
      'docs update_doc': { stdout: { replies: [{}, {}] } },
    });
    await archiveProjectManagerTab(options, fake);
    const calls = await fake.calls();
    const update = calls.find((call) => call[1] === 'update_doc')!;
    expect(update).toContain('--writeControl={"requiredRevisionId":"fixture-revision"}');
    expect(update.filter((arg) => arg.startsWith('--requests=')).map((arg) => JSON.parse(arg.slice('--requests='.length)))).toEqual([
      { insertText: { location: { tabId: options.tabId, index: 1 }, text: 'Archived ' } },
      { updateDocumentTabProperties: { tabProperties: { tabId: options.tabId, title: 'Archived: Example Project PM' }, fields: 'title' } },
    ]);
    expect(`Archived ${header}`).not.toMatch(/^PM: ([^,]+), session ([\w-]+)\.(?:\s|$)/);
  });

  it('retries archival without adding another prefix', async () => {
    const fake = await fixture({ 'docs read_doc': { stdout: document(`Archived ${header}`) } });
    await archiveProjectManagerTab(options, fake);
    expect((await fake.calls()).length).toBe(2);
  });

  it('does not change a replacement header or write without a revision guard', async () => {
    const replacement = await fixture({ 'docs read_doc': { stdout: document('User replaced this header') } });
    await expect(archiveProjectManagerTab(options, replacement)).rejects.toThrow('no longer names this session');
    expect((await replacement.calls()).length).toBe(2);
    const missingRevision = await fixture({ 'docs read_doc': { stdout: document(header, { revisionId: undefined }) } });
    await expect(archiveProjectManagerTab(options, missingRevision)).rejects.toThrow('Hub revision is missing');
    expect((await missingRevision.calls()).length).toBe(2);
  });

  it('keeps punctuation in the Project name so the roster and reply label agree', async () => {
    const exact = 'PM: Example, Project PM, session fixture-session.';
    const fake = await fixture({
      'docs read_doc': [{ stdout: document() }, { stdout: document(exact) }],
      'docs update_doc': { stdout: { replies: [{}, {}] } },
    });
    await createProjectManagerTab({ ...options, projectName: 'Example, Project' }, fake);
    const update = (await fake.calls()).find(call => call[1] === 'update_doc')!;
    const requests = update.filter(arg => arg.startsWith('--requests=')).map(arg => JSON.parse(arg.slice('--requests='.length)));
    expect(requests[0].addDocumentTab.tabProperties.title).toBe('Example, Project PM');
    expect(requests[1].insertText.text.split('\n')[0]).toBe(exact);
  });

  it('refuses a multiline name before writing a misleading header', async () => {
    const fake = await fixture({});
    await expect(createProjectManagerTab({ ...options, projectName: 'Example\nProject' }, fake)).rejects.toThrow();
    await expect(fake.calls()).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

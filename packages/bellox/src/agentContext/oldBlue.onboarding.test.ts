import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BuiltCliFixture, PROJECT_ID, PROJECT_NAME } from '../pm/testing/builtCliFixture';
import { readProjectManager, readProjectManagers } from '../pm/records';
import { ensureOldBlueRole } from './oldBlue';

const provider = fileURLToPath(new URL('./testing/oldblue-onboarding.mjs', import.meta.url));
const cli = fileURLToPath(new URL('../../bin/bellox.mjs', import.meta.url));
let fixture: BuiltCliFixture;
let rolePath: string;

beforeEach(async () => {
  vi.stubEnv('NO_PROXY', '127.0.0.1,localhost,::1');
  fixture = await new BuiltCliFixture().start();
  await writeFile(join(fixture.root, 'network.jsonl'), '');
  fixture.enableProjectCatalog();
  vi.stubEnv('BELLOX_HOME_DIR', fixture.home);
  rolePath = (await ensureOldBlueRole()).commanderPath;
});

afterEach(async () => {
  try {
    expect(fixture.unexpected).toEqual([]);
    expect(await fixture.networkAttempts()).toBe('');
    for (const call of await fixture.calls()) {
      expect(['people get_user_profile', 'docs read_doc', 'docs update_doc']).toContain(call.slice(0, 2).join(' '));
      expect(call.join(' ')).not.toMatch(/add_comment_reply|createComment|resolveComment/);
    }
  } finally { await fixture.close(); vi.unstubAllEnvs(); }
});

async function deliver(overrides: Record<string, unknown> = {}) {
  const request = { id: 'fixture-request', authorized: true, name: PROJECT_NAME, workspace: fixture.workspace, ...overrides };
  // A delivered request starts up to seven sequential CLI processes; each has
  // its own 20-second bound. The outer budget must cover the whole sequence.
  const result = await fixture.run([cli, rolePath, JSON.stringify(request)], provider, 120_000);
  expect(result.code, result.stderr).toBe(0);
  expect(result.stdout).toMatch(/^<bellox-hub-reply id="fixture-request">[^]*<\/bellox-hub-reply>\n$/);
  expect(result.stdout).not.toContain('OldBlue-agent:');
  return result.stdout;
}
const creates = () => fixture.requests.filter(call => call.method === 'POST' && call.path === '/v1/projects');

describe('OldBlue delivered-request contract through the built CLI (scripted provider)', () => {
  it.each([false, true])('creates or reuses the Project and exactly one PM across repeats; existing=%s', async (existing) => {
    fixture.enableProjectCatalog(existing);
    // The build embeds the role, so the guide is available without repository docs.
    const entry = new URL('../../dist/index.mjs', import.meta.url);
    const text = await readFile(entry, 'utf8');
    const imports = [...text.matchAll(/^import '\.\/([^']+\.mjs)';/gm)];
    const chunks = await Promise.all(imports.map(match => readFile(new URL(match[1], entry), 'utf8')));
    expect([text, ...chunks].join('\n')).toContain('The watcher alone posts a Hub reply.');
    const first = await deliver();
    const pm = await readProjectManager(fixture.home, PROJECT_ID);
    expect(pm).toMatchObject({ status: 'active', projectName: PROJECT_NAME });
    expect(first).toContain(pm!.hubTabUrl);
    expect(first).toContain('Your Project manager is ready:');
    expect(await deliver()).toBe(first);
    expect(creates()).toHaveLength(existing ? 0 : 1);
    expect(fixture.launches).toBe(1);
    expect(await readProjectManagers(fixture.home)).toHaveLength(1);
    const document = JSON.parse(await readFile(join(fixture.google, 'document.json'), 'utf8'));
    expect(document.tabs).toHaveLength(1);
    expect((await fixture.calls()).filter(call => call[1] === 'update_doc')).toHaveLength(1);
  }, 180_000);

  it('reconciles a lost Project-create response without a second create', async () => {
    fixture.loseProjectCreateResponse = true;
    expect(await deliver()).toContain('Your Project manager is ready:');
    expect(creates()).toHaveLength(1);
    expect(fixture.launches).toBe(1);
  }, 150_000);

  it('reports a Project permission refusal without creating a PM', async () => {
    fixture.denyProjectCreate = true;
    const answer = await deliver();
    expect(answer).toContain('Project setup is incomplete:');
    expect(answer).not.toContain('Your Project manager is ready:');
    expect(creates()).toHaveLength(1);
    expect(fixture.launches).toBe(0);
    expect(await fixture.calls()).toEqual([]);
    expect(await readProjectManagers(fixture.home)).toEqual([]);
  }, 150_000);

  it('keeps an incomplete PM for recovery and reports repeated Docs denial without another session', async () => {
    await writeFile(join(fixture.google, 'denied'), 'synthetic Docs refusal');
    expect(await deliver()).toContain('Project setup is incomplete:');
    expect(await deliver()).toContain('incomplete operation');
    expect(creates()).toHaveLength(1);
    expect(fixture.launches).toBe(1);
    expect(await readProjectManagers(fixture.home)).toEqual([]);
    expect(await readProjectManager(fixture.home, PROJECT_ID)).toMatchObject({ status: 'creating', sessionId: 'fixture-session' });
  }, 180_000);

  it.each([{ authorized: false }, { workspace: '' }])('asks or refuses before mutation for %j', async (request) => {
    const answer = await deliver(request);
    expect(answer).not.toContain('Your Project manager is ready:');
    expect(fixture.requests.map(call => call.path)).toEqual(['/v1/auth']);
    expect(fixture.launches).toBe(0);
    expect(await fixture.calls()).toEqual([]);
  });

  it('asks for an ID when exact Project names are ambiguous', async () => {
    fixture.enableProjectCatalog(true, true);
    expect(await deliver()).toContain('Please choose the exact Project ID');
    expect(creates()).toEqual([]);
    expect(fixture.launches).toBe(0);
    expect(await fixture.calls()).toEqual([]);
  });
});

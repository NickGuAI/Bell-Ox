import { access, mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_HAPPYHERD_COMMANDER_AVATAR_BYTES } from '@happyherd/wire';
import { createSessionMetadata } from '@/utils/createSessionMetadata';
import { defaultAssistantCommanderMarkdown } from './defaultAssistantTemplate';

import {
  contextEnvironment,
  contextMetadataFromEnvironment,
  instructionReceiptMetadata,
  listCommanders,
  mergeContextPrompt,
  parseCommanderIdentity,
  prepareCommanderContext,
  readContextPromptFromEnvironment,
} from './commanderContext';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, access: vi.fn(actual.access) };
});

let root: string;
const originalEnv = { ...process.env };
const originalTmpDir = os.tmpdir();

beforeEach(async () => {
  // Canonicalize macOS temp aliases and Windows short-name temp paths alike.
  root = await realpath(await mkdtemp(path.join(originalTmpDir, 'happyherd-context-')));
  process.env.TMPDIR = path.join(root, 'tmp');
  await mkdir(process.env.TMPDIR, { recursive: true });
  process.env.BELLOX_HOME_DIR = path.join(root, '.happyherd');
  await mkdir(process.env.BELLOX_HOME_DIR, { recursive: true });
  await writeFile(path.join(process.env.BELLOX_HOME_DIR, 'AGENTS.md'), '# Global\nAlways verify.\n');
  const commanderDir = path.join(process.env.BELLOX_HOME_DIR, 'commanders', 'fixture-commander');
  const memoryDir = path.join(commanderDir, 'agentcontext', 'memory');
  await mkdir(memoryDir, { recursive: true });
  await writeFile(path.join(commanderDir, 'COMMANDER.md'), [
    '---',
    'identity_and_scope:',
    '  name: Fixture Commander',
    '  commander_id: fixture-commander',
    `  workspace: ${root}/workspace`,
    '  role: Engineering commander',
    '---',
    '# Mission',
    'Ship verified work.',
  ].join('\n'));
  await writeFile(path.join(memoryDir, '0-observations.jsonl'), '{"private":"L1 evidence stays on demand"}\n');
  await writeFile(path.join(memoryDir, '1-working-memory.md'), '# Current lane\nFinish the runtime repair.\n');
  await writeFile(path.join(memoryDir, '2-long-term-memory.md'), '# Durable constraints\nVerify before delivery.\n');
});

afterEach(async () => {
  vi.mocked(access).mockReset();
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(access).mockImplementation(actual.access);
  await rm(root, { recursive: true, force: true });
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnv)) delete process.env[key];
  }
  Object.assign(process.env, originalEnv);
});

describe('Commander context', () => {
  it('parses the supported identity fields only', () => {
    expect(parseCommanderIdentity('---\nidentity_and_scope:\n  name: Fixture Commander\n  commander_id: a\n  workspace: /x\n---\n')).toEqual({
      name: 'Fixture Commander', commanderId: 'a', workspace: '/x',
    });
  });

  it('round-trips JSON-quoted Windows identity fields emitted by the Assistant template', () => {
    const identity = {
      id: 'fixture-commander', name: 'Fixture "Commander"',
      workspace: String.raw`C:\Users\fixture-user\workspace`, role: 'Engineering commander',
    };
    expect(parseCommanderIdentity(defaultAssistantCommanderMarkdown(identity))).toEqual({
      commanderId: identity.id, name: identity.name, workspace: identity.workspace, role: identity.role,
    });
  });

  it('preserves literal single-quoted and non-JSON quoted identity values', () => {
    const markdown = String.raw`---
identity_and_scope:
  name: 'Fixture Commander'
  workspace: "C:\workspace"
---
`;
    expect(parseCommanderIdentity(markdown)).toEqual({ name: 'Fixture Commander', workspace: String.raw`C:\workspace` });
  });

  it('does not infer identity from unsupported header prose', () => {
    expect(parseCommanderIdentity([
      'You are Legacy, an unsupported commander.',
      'Workspace: `/tmp/legacy`',
    ].join('\n'))).toEqual({});
  });

  it('lists valid commanders and their existing paths', async () => {
    const result = await listCommanders();
    expect(result.commanders).toHaveLength(1);
    expect(result.commanders[0]).toMatchObject({ id: 'fixture-commander', name: 'Fixture Commander' });
    expect(result.globalAgentsPath).toBe(path.join(root, '.happyherd', 'AGENTS.md'));
  });

  it('lists a bounded canonical avatar using its validated content type without embedding bytes', async () => {
    const avatarPath = path.join(root, '.happyherd', 'commanders', 'fixture-commander', 'avatar.png');
    // Existing Commander profiles may contain JPEG bytes behind the canonical
    // avatar.png filename, so MIME comes from the signature, not the suffix.
    const avatar = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02, 0xff, 0xd9]);
    await writeFile(avatarPath, avatar);

    const result = await listCommanders();

    expect(result.commanders[0].avatar).toEqual({
      path: avatarPath,
      mimeType: 'image/jpeg',
      byteLength: avatar.byteLength,
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(result.commanders[0]).not.toHaveProperty('avatar.content');
  });

  it('ignores malformed, oversized, and linked avatars without hiding the Commander', async () => {
    const commanderDir = path.join(root, '.happyherd', 'commanders', 'fixture-commander');
    const avatarPath = path.join(commanderDir, 'avatar.png');

    await writeFile(avatarPath, 'not a png');
    expect((await listCommanders()).commanders[0]).not.toHaveProperty('avatar');

    for (const signatureOnly of [
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from([0xff, 0xd8, 0xff]),
      Buffer.from('RIFF0000WEBP'),
    ]) {
      await writeFile(avatarPath, signatureOnly);
      expect((await listCommanders()).commanders[0]).not.toHaveProperty('avatar');
    }

    await writeFile(avatarPath, Buffer.alloc(MAX_HAPPYHERD_COMMANDER_AVATAR_BYTES + 1));
    expect((await listCommanders()).commanders[0]).not.toHaveProperty('avatar');

    await rm(avatarPath);
    const outsideAvatar = path.join(root, 'outside-avatar.png');
    await writeFile(outsideAvatar, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    await symlink(outsideAvatar, avatarPath);
    const linkedResult = await listCommanders();
    expect(linkedResult.commanders).toHaveLength(1);
    expect(linkedResult.commanders[0]).not.toHaveProperty('avatar');
  });

  it('does not load the retired singular Commander store', async () => {
    const legacyDir = path.join(root, '.happyherd', 'commander', 'gaia');
    await mkdir(path.join(legacyDir, '.memory'), { recursive: true });
    await writeFile(path.join(legacyDir, 'COMMANDER.md'), [
      'Global runtime defaults live elsewhere.',
      '',
      'You are Gaia, onboarding commander for Example Org.',
      `Workspace: \`${root}/legacy-workspace\``,
      '',
      '## Memory',
      'Keep the existing .memory tree.',
    ].join('\n'));

    const result = await listCommanders();
    expect(result.commanders.some((commander) => commander.id === 'gaia')).toBe(false);
    await expect(prepareCommanderContext('gaia')).rejects.toThrow('was not found');
  });

  it('keeps Commander path containment inside the canonical plural root', async () => {
    const outside = path.join(root, 'outside');
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(outside, 'COMMANDER.md'), [
      'You are Escape, invalid commander.',
      `Workspace: \`${root}/workspace\``,
    ].join('\n'));
    const canonicalRoot = path.join(root, '.happyherd', 'commanders');
    await mkdir(canonicalRoot, { recursive: true });
    await symlink(outside, path.join(canonicalRoot, 'escape'));

    await expect(prepareCommanderContext('escape')).rejects.toThrow('escapes the configured AgentContext root');
  });

  it('creates a transient integrity-addressed prompt and a CLAUDE mirror', async () => {
    const projectDir = path.join(root, 'workspace');
    await mkdir(projectDir, { recursive: true });
    await writeFile(path.join(projectDir, 'AGENTS.md'), '# Project\nUse project tests.\n');
    const bundle = await prepareCommanderContext('fixture-commander', projectDir);
    const content = await readFile(bundle.bundlePath, 'utf8');
    expect(content).toContain('Always verify.');
    expect(content).toContain('Ship verified work.');
    expect(content).toContain('Finish the runtime repair.');
    expect(content).toContain('Verify before delivery.');
    expect(content).toContain(`Source: ${path.join(root, '.happyherd', 'commanders', 'fixture-commander', 'agentcontext', 'memory', '1-working-memory.md')}`);
    expect(content).toContain('Commander memory auto-load limit: 65536 bytes per file');
    expect(content).toContain('Commander L1 observations: on demand (not included)');
    expect(content).toContain('## Session archive and retrieval');
    expect(content).toContain('happyherd-session-archive');
    expect(content).not.toContain('L1 evidence stays on demand');
    expect(content).toContain('Use project tests.');
    expect(bundle.projectGuidancePath).toBe(path.join(projectDir, 'AGENTS.md'));
    expect(bundle.commanderContextFiles).toEqual([
      { kind: 'global-agents', path: path.join(root, '.happyherd', 'AGENTS.md') },
      { kind: 'commander', path: path.join(root, '.happyherd', 'commanders', 'fixture-commander', 'COMMANDER.md') },
      { kind: 'working-memory', path: path.join(root, '.happyherd', 'commanders', 'fixture-commander', 'agentcontext', 'memory', '1-working-memory.md') },
      { kind: 'long-term-memory', path: path.join(root, '.happyherd', 'commanders', 'fixture-commander', 'agentcontext', 'memory', '2-long-term-memory.md') },
    ]);
    expect(await readFile(path.join(root, '.happyherd', 'CLAUDE.md'), 'utf8')).toContain('Always verify.');
    expect(contextEnvironment(bundle)).toMatchObject({
      HAPPYHERD_COMMANDER_ID: 'fixture-commander',
      HAPPYHERD_CONTEXT_BUNDLE_PATH: bundle.bundlePath,
      HAPPYHERD_CONTEXT_HASH: bundle.contextHash,
    });
    Object.assign(process.env, contextEnvironment(bundle));
    expect(contextMetadataFromEnvironment()).not.toHaveProperty('commanderContextFiles');
    expect(await readContextPromptFromEnvironment()).toBe(content);
    expect(contextMetadataFromEnvironment().commanderContextFiles).toEqual(bundle.commanderContextFiles);
    expect(createSessionMetadata({ flavor: 'codex', machineId: 'context-machine' }).metadata.commanderContextFiles)
      .toEqual(bundle.commanderContextFiles);
    await expect(access(bundle.bundlePath)).rejects.toThrow();
    await expect(access(path.join(root, '.happyherd', 'agent-context'))).rejects.toThrow();
  });

  it('records seeded global and empty memory files but never missing memory or directory paths', async () => {
    const globalAgents = path.join(root, '.happyherd', 'AGENTS.md');
    const memoryDir = path.join(root, '.happyherd', 'commanders', 'fixture-commander', 'agentcontext', 'memory');
    await rm(globalAgents);
    await writeFile(path.join(memoryDir, '1-working-memory.md'), '');
    await rm(path.join(memoryDir, '2-long-term-memory.md'));

    const bundle = await prepareCommanderContext('fixture-commander');

    expect(bundle.commanderContextFiles).toEqual([
      { kind: 'global-agents', path: globalAgents },
      { kind: 'commander', path: bundle.commander!.commanderPath },
      { kind: 'working-memory', path: path.join(memoryDir, '1-working-memory.md') },
    ]);
    expect(await readFile(bundle.bundlePath, 'utf8')).toContain('(The memory file was empty.)');
    // A file changed after assembly must not change the consumed receipt.
    await writeFile(globalAgents, 'Later global guidance');
    Object.assign(process.env, contextEnvironment(bundle));
    await readContextPromptFromEnvironment();
    expect(contextMetadataFromEnvironment().commanderContextFiles).toEqual(bundle.commanderContextFiles);
  });

  it('clears a consumed receipt on a later absent or failed bundle read', async () => {
    const first = await prepareCommanderContext('fixture-commander');
    Object.assign(process.env, contextEnvironment(first));
    await readContextPromptFromEnvironment();
    expect(contextMetadataFromEnvironment().commanderContextFiles).toEqual(first.commanderContextFiles);

    delete process.env.HAPPYHERD_CONTEXT_BUNDLE_PATH;
    await readContextPromptFromEnvironment();
    Object.assign(process.env, contextEnvironment(first));
    expect(contextMetadataFromEnvironment()).not.toHaveProperty('commanderContextFiles');

    const next = await prepareCommanderContext('fixture-commander');
    Object.assign(process.env, contextEnvironment(next));
    await writeFile(next.bundlePath, 'corrupt');
    await expect(readContextPromptFromEnvironment()).rejects.toThrow('integrity validation');
    expect(contextMetadataFromEnvironment()).not.toHaveProperty('commanderContextFiles');
  });

  it('omits unreadable optional files from the assembled receipt', async () => {
    const globalAgents = path.join(root, '.happyherd', 'AGENTS.md');
    const memoryPath = path.join(root, '.happyherd', 'commanders', 'fixture-commander', 'agentcontext', 'memory', '1-working-memory.md');
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(access).mockImplementation(async (filePath, mode) => {
      if (filePath === globalAgents || filePath === memoryPath) {
        throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
      }
      return actual.access(filePath, mode);
    });
    const bundle = await prepareCommanderContext('fixture-commander');
    expect(bundle.commanderContextFiles.map((file) => file.kind)).toEqual(['commander', 'long-term-memory']);
  });

  it('keeps canonical Commander paths and read checks through a linked home', async () => {
    const home = path.join(root, '.happyherd');
    const linkedHome = path.join(root, 'linked-home');
    await symlink(home, linkedHome, process.platform === 'win32' ? 'junction' : 'dir');
    process.env.BELLOX_HOME_DIR = linkedHome;
    const commanderDir = path.join(home, 'commanders', 'fixture-commander');
    const memoryDir = path.join(commanderDir, 'agentcontext', 'memory');
    const memoryPath = path.join(memoryDir, '1-working-memory.md');
    const avatarPath = path.join(commanderDir, 'avatar.png');
    await writeFile(avatarPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02, 0xff, 0xd9]));
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(access).mockImplementation(async (filePath, mode) => {
      if (filePath === memoryPath) {
        throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
      }
      return actual.access(filePath, mode);
    });

    expect((await listCommanders()).commanders[0].avatar?.path).toBe(avatarPath);
    const bundle = await prepareCommanderContext('fixture-commander');
    expect(bundle.commanderContextFiles).toEqual([
      { kind: 'global-agents', path: path.join(linkedHome, 'AGENTS.md') },
      { kind: 'commander', path: path.join(commanderDir, 'COMMANDER.md') },
      { kind: 'long-term-memory', path: path.join(memoryDir, '2-long-term-memory.md') },
    ]);
    const content = await readFile(bundle.bundlePath, 'utf8');
    expect(content).toContain(`Source: ${path.join(memoryDir, '2-long-term-memory.md')}`);
    expect(content).not.toContain('Finish the runtime repair.');
  });

  it('does not expose a Commander file receipt without a selected Commander', async () => {
    delete process.env.HAPPYHERD_COMMANDER_ID;
    const bundle = await prepareCommanderContext();
    Object.assign(process.env, contextEnvironment(bundle));
    expect(bundle.commanderContextFiles).toEqual([]);
    expect(contextMetadataFromEnvironment()).not.toHaveProperty('commanderContextFiles');
  });

  it('does not infer loaded files from legacy paths or malformed receipts', async () => {
    for (const raw of [undefined, '{invalid', '[{"kind":"working-memory","path":null}]']) {
      const bundle = await prepareCommanderContext('fixture-commander');
      Object.assign(process.env, contextEnvironment(bundle));
      if (raw === undefined) delete process.env.HAPPYHERD_COMMANDER_CONTEXT_FILES;
      else process.env.HAPPYHERD_COMMANDER_CONTEXT_FILES = raw;
      await readContextPromptFromEnvironment();
      expect(contextMetadataFromEnvironment()).not.toHaveProperty('commanderContextFiles');
    }
  });

  it('bounds each automatically loaded memory file without breaking UTF-8', async () => {
    const workingMemoryPath = path.join(
      root,
      '.happyherd',
      'commanders',
      'fixture-commander',
      'agentcontext',
      'memory',
      '1-working-memory.md',
    );
    await writeFile(workingMemoryPath, `# Oversized\n${'界'.repeat(30_000)}\nMEMORY_END_MARKER\n`);

    const bundle = await prepareCommanderContext('fixture-commander');
    const content = await readFile(bundle.bundlePath, 'utf8');

    expect(content).toContain('Commander L2 working memory:');
    expect(content).toContain('; truncated)');
    expect(content).toContain('Truncated: yes');
    expect(content).not.toContain('MEMORY_END_MARKER');
    expect(content).not.toContain('\uFFFD');
  });

  it('preserves a custom CLAUDE guide without blocking Commander session preparation', async () => {
    const mirrorPath = path.join(root, '.happyherd', 'CLAUDE.md');
    await writeFile(mirrorPath, '# Stale instructions\nDo not use this copy.\n');

    await expect(prepareCommanderContext('fixture-commander')).resolves.toBeDefined();
    expect(await readFile(mirrorPath, 'utf8')).toBe('# Stale instructions\nDo not use this copy.\n');
  });

  it('preserves owner edits to a formerly managed CLAUDE copy', async () => {
    const mirrorPath = path.join(root, '.happyherd', 'CLAUDE.md');
    const edited = '<!-- Managed by HappyHerd from AGENTS.md. Do not edit this copy. -->\nOwner amendment\n';
    await writeFile(mirrorPath, edited);
    await prepareCommanderContext('fixture-commander');
    expect(await readFile(mirrorPath, 'utf8')).toBe(edited);
  });

  it('preserves a custom CLAUDE symlink that points away from canonical AGENTS.md', async () => {
    if (process.platform === 'win32') return;
    const wrongTarget = path.join(root, 'wrong-claude.md');
    const mirrorPath = path.join(root, '.happyherd', 'CLAUDE.md');
    await writeFile(wrongTarget, '# Wrong target\n');
    await symlink(wrongTarget, mirrorPath);

    await expect(prepareCommanderContext('fixture-commander')).resolves.toBeDefined();
    expect(await readFile(mirrorPath, 'utf8')).toBe('# Wrong target\n');
  });

  it('uses the actual session directory and never reloads the retired home guide', async () => {
    await writeFile(path.join(root, 'AGENTS.md'), '# Retired home root\n');
    const projectDir = path.join(root, 'workspace', 'project');
    await mkdir(projectDir, { recursive: true });
    await writeFile(path.join(root, 'workspace', 'AGENTS.md'), '# Closest project\n');

    const bundle = await prepareCommanderContext('fixture-commander', projectDir);
    const content = await readFile(bundle.bundlePath, 'utf8');

    expect(bundle.projectGuidancePath).toBe(path.join(root, 'workspace', 'AGENTS.md'));
    expect(content).toContain('Closest project');
    expect(content).not.toContain('Retired home root');
  });

  it('records a versioned digest of the instruction content delivered to a provider', () => {
    expect(instructionReceiptMetadata({
      provider: 'codex',
      layer: 'developer',
      deliveredInstruction: 'global + commander + project',
    })).toMatchObject({
      instructionReceiptVersion: 1,
      instructionProvider: 'codex',
      instructionLayer: 'developer',
      instructionHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
  });

  it('never allows a per-message reset to remove Commander context', () => {
    expect(mergeContextPrompt('base', null)).toBe('base');
    expect(mergeContextPrompt('base', 'extra')).toContain('base');
    expect(mergeContextPrompt('base', 'extra')).toContain('extra');
  });

});

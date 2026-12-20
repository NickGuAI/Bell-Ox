/**
 * BellOx scope test (task point h): a session loads only its own role's memory.
 * It runs the session loader imported from HappyHerd, unchanged, on role
 * folders made by BellOx (src/memory/roles.ts). The daemon side, that a fresh
 * side chat starts without its parent's role, is tested in
 * src/daemon/run.resume.test.ts.
 */
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ensureRoleFolder, type RoleSpec } from '@/memory/roles';
import { prepareCommanderContext } from './commanderContext';

let root: string;
let bundles: string[] = [];
const originalHome = process.env.BELLOX_HOME_DIR;

async function seed(spec: RoleSpec, mark: string): Promise<void> {
  const paths = await ensureRoleFolder(root, spec);
  await writeFile(paths.observations, `{"ts":"2026-12-18T15:04:05Z","tier":"low","text":"${mark} observation stays on demand","source":"fixture","refs":[]}\n`);
  await writeFile(paths.working, `# Working memory\n${mark} working memory.\n`);
  await writeFile(paths.longTerm, `# Long-term memory\n${mark} long-term memory.\n`);
}

async function load(roleId: string | undefined, folder: string): Promise<{ text: string; files: { kind: string; path: string }[] }> {
  const bundle = await prepareCommanderContext(roleId, folder);
  bundles.push(path.dirname(bundle.bundlePath));
  return { text: await readFile(bundle.bundlePath, 'utf8'), files: bundle.commanderContextFiles };
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), 'bellox-scope-')));
  process.env.BELLOX_HOME_DIR = root;
  const work = path.join(root, 'work');
  await seed({ id: 'oldblue', name: 'OldBlue', workspace: work, role: 'BellOx super agent' }, 'OLDBLUE');
  await seed({ id: 'project-a', name: 'Project A manager', workspace: path.join(work, 'a'), role: 'Project manager' }, 'PROJECT_A');
  await seed({ id: 'project-b', name: 'Project B manager', workspace: path.join(work, 'b'), role: 'Project manager' }, 'PROJECT_B');
});

afterEach(async () => {
  if (originalHome === undefined) delete process.env.BELLOX_HOME_DIR;
  else process.env.BELLOX_HOME_DIR = originalHome;
  await Promise.all(bundles.map((folder) => rm(folder, { recursive: true, force: true })));
  bundles = [];
  await rm(root, { recursive: true, force: true });
});

describe('memory scope at session start', () => {
  it("a project manager's session loads its own Project's memory, not another Project's or OldBlue's", async () => {
    const { text, files } = await load('project-a', path.join(root, 'work', 'a'));

    expect(text).toContain('PROJECT_A working memory.');
    expect(text).toContain('PROJECT_A long-term memory.');
    for (const foreign of ['PROJECT_B', 'OLDBLUE', 'observation stays on demand']) expect(text).not.toContain(foreign);
    const memory = path.join(root, 'commanders', 'project-a', 'agentcontext', 'memory');
    expect(files.filter((file) => file.kind.endsWith('memory'))).toEqual([
      { kind: 'working-memory', path: path.join(memory, '1-working-memory.md') },
      { kind: 'long-term-memory', path: path.join(memory, '2-long-term-memory.md') },
    ]);
  });

  it("OldBlue's session loads OldBlue's memory only", async () => {
    const { text } = await load('oldblue', path.join(root, 'work'));

    expect(text).toContain('OLDBLUE working memory.');
    expect(text).toContain('OLDBLUE long-term memory.');
    for (const foreign of ['PROJECT_A', 'PROJECT_B']) expect(text).not.toContain(foreign);
  });

  it("a worker or reviewer in Project A's folder, started without the role, loads no memory", async () => {
    // A fresh side chat reaches the loader with no role (src/daemon/run.ts).
    const { text, files } = await load(undefined, path.join(root, 'work', 'a'));

    for (const mark of ['OLDBLUE', 'PROJECT_A', 'PROJECT_B']) expect(text).not.toContain(mark);
    expect(files).toEqual([]);
  });
});

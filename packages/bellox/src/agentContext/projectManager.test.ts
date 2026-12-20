import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseCommanderIdentity } from './commanderContext';
import { ensureProjectManagerRole, projectManagerName, projectManagerReplyLabel, PROJECT_MANAGER_INSTRUCTIONS } from './projectManager';

describe('generic Project manager role', () => {
  let home: string;
  beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'bellox-pm-role-')); });
  afterEach(async () => { await rm(home, { recursive: true, force: true }); });

  it('bundles the complete current Project manager duties without their document title', async () => {
    const markdown = (await readFile(new URL('../../../../roles/project-manager.md', import.meta.url), 'utf8'))
      .replace(/\r\n/g, '\n');
    expect(markdown).toMatch(/^# Project manager\n/);
    expect(PROJECT_MANAGER_INSTRUCTIONS).toBe(markdown.slice(markdown.indexOf('\n') + 1).trim());
  });

  it('derives the exact PM name without stripping commas or changing whitespace', () => {
    expect(projectManagerName('Research, Launch')).toBe('Research, Launch PM');
    expect(projectManagerName('Fixture  Project')).toBe('Fixture  Project PM');
  });

  it.each(['Project A', 'Research, Launch', 'Fixture  Project', '研发 项目', 'Café déjà vu',
    'Cafe\u0301', 'A_2.v1/Launch', '🚀 !!!', '---...', 'A\u202e B', '𝒜 Ⅷ ²', 'X-agent']) (
    'keeps the display name and matches the watcher marker for %j', (name) => {
      const label = projectManagerReplyLabel(name, 'fixture-project');
      const script = fileURLToPath(new URL('../../hub/scripts', import.meta.url));
      const expected = execFileSync('python3', ['-B', '-c',
        'import json,sys; sys.path.insert(0,sys.argv[1]); from watch_runtime import role_label,agent_name; m=json.loads(sys.argv[2]); label=role_label(m); assert agent_name({"content":label+": answer"},[])==label; print(label+":",end="")',
        script, JSON.stringify({ projectName: name, id: 'fixture-project' })], { encoding: 'utf8' });
      expect(label).toBe(expected);
      expect(label).toMatch(/^[\p{L}\p{N}_.-]+-agent:$/u);
      expect(projectManagerName(name)).toBe(`${name} PM`);
    });

  it('uses a safe nonempty fallback when neither input can form a marker', () => {
    expect(projectManagerReplyLabel('🚀 !!!', '../unsafe: id')).toBe('project-PM-agent:');
  });

  it('keeps the installed role and linked skill on the watcher-only reply protocol', async () => {
    const runtime = await readFile(new URL('../../hub/scripts/watch_runtime.py', import.meta.url), 'utf8');
    expect(runtime).toContain('do not post to Google yourself');
    expect(runtime).toContain('bellox-hub-reply');
    const skill = await readFile(new URL('../../../../skills/bellox-project-manager/SKILL.md', import.meta.url), 'utf8');
    const schedules = await readFile(new URL('../../../../skills/bellox-project-manager/references/automations.md', import.meta.url), 'utf8');
    for (const guidance of [PROJECT_MANAGER_INSTRUCTIONS, skill, schedules]) {
      expect(guidance).toContain('bellox-hub-reply');
      expect(guidance).toContain('<Project>-PM-agent: ');
      expect(guidance).toContain('The watcher alone posts');
      expect(guidance).toContain('Do not post to Google yourself');
      expect(guidance).not.toContain('post the answer directly');
    }
    for (const guidance of [PROJECT_MANAGER_INSTRUCTIONS, skill]) {
      expect(guidance).toContain('<bellox-hub-reply id="REQUEST_ID">');
      expect(guidance).toContain('</bellox-hub-reply>');
      expect(guidance).toContain('1900 characters');
      expect(guidance).toContain('root assistant');
    }
    expect(PROJECT_MANAGER_INSTRUCTIONS).toContain('Leave user comments unprefixed and unchanged.');
  });

  it('creates a separate role and memory for each Project without reading Hub or PM records', async () => {
    const first = await ensureProjectManagerRole(home, { projectId: 'fixture-alpha', projectName: 'Fixture Alpha', workspace: join(home, 'work-alpha') });
    const second = await ensureProjectManagerRole(home, { projectId: 'fixture-beta', projectName: 'Fixture Beta', workspace: join(home, 'work-beta') });
    const markdown = await readFile(first.roleFile, 'utf8');
    expect(parseCommanderIdentity(markdown)).toEqual({
      name: 'Fixture Alpha PM', workspace: join(home, 'work-alpha'), role: 'Project manager',
    });
    expect(markdown).toContain(PROJECT_MANAGER_INSTRUCTIONS);
    expect(markdown).toContain('Your exact reply label is "Fixture-Alpha-PM-agent:".');
    expect(markdown).toContain('For a matching reply envelope return the answer body only; the watcher adds this label.');
    expect(markdown).not.toContain('Your exact reply label is "Fixture Alpha PM:".');
    expect(parseCommanderIdentity(await readFile(second.roleFile, 'utf8'))).toEqual({
      name: 'Fixture Beta PM', workspace: join(home, 'work-beta'), role: 'Project manager',
    });
    expect(first.root).not.toBe(second.root);
    for (const paths of [first, second]) {
      expect(paths.root).toBe(join(home, 'commanders', paths.id));
      for (const file of [paths.observations, paths.working, paths.longTerm]) {
        expect(await readFile(file, 'utf8')).toBe('');
      }
    }
    await writeFile(first.working, 'Only the first Project remembers this.\n');
    expect(await readFile(second.working, 'utf8')).toBe('');
    expect(await readdir(home)).toEqual(['commanders']);
  });

  it('preserves custom role instructions and all three memory files on repeated ensure', async () => {
    const options = { projectId: 'fixture-alpha', projectName: 'Fixture Alpha', workspace: join(home, 'work-alpha') };
    const paths = await ensureProjectManagerRole(home, options);
    const contents = new Map([
      [paths.roleFile, `${await readFile(paths.roleFile, 'utf8')}\nCustom Project rules remain.\n`],
      [paths.observations, '{"source":"fixture","text":"Keep the evidence."}\n'],
      [paths.working, 'Keep these current decisions.\n'],
      [paths.longTerm, 'Keep this Project history.\n'],
    ]);
    for (const [file, text] of contents) await writeFile(file, text);
    expect(await ensureProjectManagerRole(home, options)).toEqual(paths);
    for (const [file, text] of contents) expect(await readFile(file, 'utf8')).toBe(text);
  });

  it.each(['oldblue', '', '../outside', '/outside', 'fixture/child', 'fixture\\child'])(
    'rejects invalid or reserved Project ID %j before writing files', async (projectId) => {
      await expect(ensureProjectManagerRole(home, { projectId, projectName: 'Fixture Project', workspace: join(home, 'work') }))
        .rejects.toMatchObject({ code: 'invalid-role' });
      expect(await readdir(home)).toEqual([]);
    });

  it.each(['', '   ', ' Leading', 'Trailing ', 'First\nSecond', 'First\rSecond', 'First\0Second'])(
    'rejects invalid Project name %j before writing files', async (projectName) => {
      await expect(ensureProjectManagerRole(home, { projectId: 'fixture-project', projectName, workspace: join(home, 'work') }))
        .rejects.toMatchObject({ code: 'invalid-role' });
      expect(await readdir(home)).toEqual([]);
    });
});

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import {
  MEMORY_LOAD_LIMIT_BYTES,
  ensureRoleFolder,
  listRoleMemory,
  readRoleMemory,
  renderRoleFile,
  roleName,
  rolePaths,
} from '../../dist/memory/index.js';

const cleanups = [];
after(() => cleanups.forEach((cleanup) => cleanup()));

function home() {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'bellox-memory-test-')));
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

const workspace = join(tmpdir(), 'bellox-workspace');
const oldBlue = { id: 'oldblue', name: 'OldBlue', workspace, role: 'BellOx super agent' };
const projectA = { id: 'project-a', name: 'Project A PM', workspace: join(workspace, 'a'), role: 'Project manager of Project A' };

async function rejectsWith(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, 'RoleMemoryError');
    assert.equal(error.code, code);
    return true;
  });
}

test('a role folder has the shape the memory jobs and the loader read, and its role file holds no persona', async () => {
  const root = home();
  const paths = await ensureRoleFolder(root, projectA);
  assert.equal(paths.root, join(root, 'commanders', 'project-a'));
  assert.equal(paths.roleFile, join(paths.root, 'COMMANDER.md'));
  assert.equal(paths.observations, join(paths.root, 'agentcontext', 'memory', '0-observations.jsonl'));
  assert.equal(paths.working, join(paths.root, 'agentcontext', 'memory', '1-working-memory.md'));
  assert.equal(paths.longTerm, join(paths.root, 'agentcontext', 'memory', '2-long-term-memory.md'));
  assert.equal(readFileSync(paths.roleFile, 'utf8'), [
    '---',
    'identity_and_scope:',
    '  name: Project A PM',
    `  workspace: ${projectA.workspace}`,
    '  role: Project manager of Project A',
    '---',
    '# Project A PM',
    '',
  ].join('\n'));
  for (const file of [paths.observations, paths.working, paths.longTerm]) assert.equal(readFileSync(file, 'utf8'), '');
  assert.doesNotMatch(readFileSync(paths.roleFile, 'utf8'), /commander/i);
});

test('existing files are kept byte for byte', async () => {
  const root = home();
  const paths = await ensureRoleFolder(root, oldBlue);
  writeFileSync(paths.working, '# Working\nKeep me.\n');
  writeFileSync(paths.roleFile, 'edited by hand\n');
  await ensureRoleFolder(root, { ...oldBlue, name: 'Renamed', instructions: 'New text.' });
  assert.equal(readFileSync(paths.working, 'utf8'), '# Working\nKeep me.\n');
  assert.equal(readFileSync(paths.roleFile, 'utf8'), 'edited by hand\n');
});

test('instructions follow the block, and the name reads back as the loader reads it', () => {
  const text = renderRoleFile({ ...oldBlue, instructions: 'You are OldBlue.\n' });
  assert.ok(text.endsWith('# OldBlue\n\nYou are OldBlue.\n'));
  assert.equal(roleName(text), 'OldBlue');
  assert.equal(roleName('# No block\n'), undefined);
});

test('unsafe IDs, relative workspaces and multi-line fields are refused', async () => {
  for (const id of ['', '.', '..', '-flag', 'a/b', 'a\\b', 'a b', 'x'.repeat(129)]) {
    assert.throws(() => rolePaths('/home-folder', id), { name: 'RoleMemoryError', code: 'invalid-role' }, id);
  }
  await rejectsWith(ensureRoleFolder(home(), { ...oldBlue, workspace: 'relative/folder' }), 'invalid-role');
  await rejectsWith(ensureRoleFolder(home(), { ...oldBlue, name: 'Two\nlines' }), 'invalid-role');
});

test('a linked role folder is refused, as the memory jobs refuse it', { skip: process.platform === 'win32' && 'links need extra rights on Windows' }, async () => {
  const root = home();
  const paths = await ensureRoleFolder(root, projectA);
  const elsewhere = join(root, 'elsewhere');
  renameSync(paths.root, elsewhere);
  symlinkSync(elsewhere, paths.root, 'dir');
  await rejectsWith(ensureRoleFolder(root, projectA), 'unsafe-path');
});

test('the list shows OldBlue first, then Projects in ID order, with sizes and the load limit', async () => {
  const root = home();
  const b = await ensureRoleFolder(root, { ...projectA, id: 'project-b', name: 'Project B PM' });
  await ensureRoleFolder(root, projectA);
  await ensureRoleFolder(root, oldBlue);
  writeFileSync(b.working, 'x'.repeat(MEMORY_LOAD_LIMIT_BYTES + 1));
  mkdirSync(join(root, 'commanders', 'no-role-file'));

  const roles = await listRoleMemory(root);

  assert.deepEqual(roles.map((role) => [role.id, role.name]), [['oldblue', 'OldBlue'], ['project-a', 'Project A PM'], ['project-b', 'Project B PM']]);
  assert.equal(roles[2].working.bytes, MEMORY_LOAD_LIMIT_BYTES + 1);
  assert.equal(roles[2].working.overLoadLimit, true);
  assert.equal(roles[1].working.overLoadLimit, false);
  assert.equal(roles[1].observations.bytes, 0);
  assert.deepEqual(await listRoleMemory(home()), []);
});

test('show reads one role\'s working and long-term memory', async () => {
  const root = home();
  const paths = await ensureRoleFolder(root, projectA);
  writeFileSync(paths.working, '# Working\nNow.\n');
  writeFileSync(paths.longTerm, '# Long term\nAlways.\n');
  const memory = await readRoleMemory(root, 'project-a');
  assert.deepEqual(memory, {
    id: 'project-a',
    name: 'Project A PM',
    working: { path: paths.working, text: '# Working\nNow.\n' },
    longTerm: { path: paths.longTerm, text: '# Long term\nAlways.\n' },
  });
  await rejectsWith(readRoleMemory(root, 'project-z'), 'not-found');
});

const reflector = fileURLToPath(new URL('../../memory/commander-memory-cleanup/scripts/memory-reflector.py', import.meta.url));
const python = spawnSync('python3', ['-B', '-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)']);

test('the unchanged memory reflector accepts BellOx role folders as its roster', {
  skip: (process.platform === 'win32' || python.status !== 0) && 'the memory jobs need Python 3.9+ on Linux or macOS',
}, async () => {
  const root = home();
  await ensureRoleFolder(root, projectA);
  await ensureRoleFolder(root, oldBlue);
  // What `bellox commander list --json` prints: the role folders, with canonical paths.
  const roster = { commanders: (await listRoleMemory(root)).map((role) => ({ id: role.id, name: role.name, commanderPath: role.roleFile })) };
  const lister = join(root, 'list-roles.mjs');
  writeFileSync(lister, `process.stdout.write(${JSON.stringify(JSON.stringify(roster))});\n`);
  const code = [
    'import importlib.util, json, sys',
    'from pathlib import Path',
    'spec = importlib.util.spec_from_file_location("memory_reflector", sys.argv[1])',
    'module = importlib.util.module_from_spec(spec)',
    'sys.modules[spec.name] = module',
    'spec.loader.exec_module(module)',
    'found = module.discover_commanders(json.loads(sys.argv[2]), Path(sys.argv[3]))',
    'print(json.dumps([[item.commander_id, item.name, str(item.l2_file)] for item in found]))',
  ].join('\n');
  // -B: write no Python caches into the package folder.
  const result = spawnSync('python3', ['-B', '-c', code, reflector, JSON.stringify([process.execPath, lister]), root], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [
    ['oldblue', 'OldBlue', rolePaths(root, 'oldblue').working],
    ['project-a', 'Project A PM', rolePaths(root, 'project-a').working],
  ]);
});

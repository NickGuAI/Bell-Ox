import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { ensureRoleFolder, rolePaths } from '../../dist/memory/index.js';
import { listRoster, roleIdentity } from '../../dist/memory/roster.js';

const cleanups = [];
after(() => cleanups.forEach((cleanup) => cleanup()));

function home() {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'bellox-roster-test-')));
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

const workspace = join(tmpdir(), 'bellox-workspace');
const oldBlue = { id: 'oldblue', name: 'OldBlue', workspace, role: 'BellOx super agent' };
const projectA = { id: 'project-a', name: 'Project A PM', workspace: join(workspace, 'a'), role: 'Project manager of Project A' };
const bin = fileURLToPath(new URL('../../bin/bellox.mjs', import.meta.url));
const posix = process.platform !== 'win32';

test('the role identity block is read the way the session loader reads it', () => {
  assert.deepEqual(roleIdentity([
    '---', 'identity_and_scope:', '  name: "Quoted \\"PM\\""', "  workspace: '/tmp/w'", '  role: Project manager',
    '  commander_id: project-a', 'other:', '  name: ignored', '---', '# Body',
  ].join('\n')), { name: 'Quoted "PM"', workspace: '/tmp/w', role: 'Project manager', commanderId: 'project-a' });
  assert.deepEqual(roleIdentity('You are a persona.\nWorkspace: /tmp/w\n'), {});
});

test('the roster lists every valid role folder with canonical paths and leaves malformed ones out', { skip: !posix && 'links need POSIX' }, async () => {
  const root = home();
  assert.deepEqual(await listRoster(root), { commanders: [], globalAgentsPath: null });
  await ensureRoleFolder(root, projectA);
  await ensureRoleFolder(root, oldBlue);
  const roles = join(root, 'commanders');
  mkdirSync(join(roles, 'no-role-file'));
  mkdirSync(join(roles, 'other-id'));
  writeFileSync(join(roles, 'other-id', 'COMMANDER.md'), `---\nidentity_and_scope:\n  commander_id: someone-else\n  workspace: ${workspace}\n---\n`);
  mkdirSync(join(roles, 'relative'));
  writeFileSync(join(roles, 'relative', 'COMMANDER.md'), '---\nidentity_and_scope:\n  name: Relative\n  workspace: relative/path\n---\n');
  const outside = join(root, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'COMMANDER.md'), `---\nidentity_and_scope:\n  name: Outside\n  workspace: ${workspace}\n---\n`);
  symlinkSync(outside, join(roles, 'escaped'));
  writeFileSync(join(root, 'AGENTS.md'), '# Global\n');

  const roster = await listRoster(root);
  assert.deepEqual(roster.commanders, [
    { id: 'oldblue', name: 'OldBlue', role: oldBlue.role, workspace, commanderPath: rolePaths(root, 'oldblue').roleFile, agentContextPath: join(roles, 'oldblue', 'agentcontext') },
    { id: 'project-a', name: 'Project A PM', role: projectA.role, workspace: projectA.workspace, commanderPath: rolePaths(root, 'project-a').roleFile, agentContextPath: join(roles, 'project-a', 'agentcontext') },
  ]);
  assert.equal(roster.globalAgentsPath, join(root, 'AGENTS.md'));
});

const python = spawnSync('python3', ['-B', '-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)']);
const reflector = fileURLToPath(new URL('../../memory/commander-memory-cleanup/scripts/memory-reflector.py', import.meta.url));

test('the unchanged memory reflector reads its roster from the real bellox commander list --json', {
  skip: (!posix || python.status !== 0) && 'the memory jobs need Python 3.9+ on Linux or macOS',
}, async () => {
  const root = home();
  await ensureRoleFolder(root, projectA);
  await ensureRoleFolder(root, oldBlue);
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
  // The reflector sets HAPPYHERD_HOME_DIR for its child; bellox reads its own home from BELLOX_HOME_DIR.
  const env = { ...process.env, BELLOX_HOME_DIR: root };
  const result = spawnSync('python3', ['-B', '-c', code, reflector, JSON.stringify([process.execPath, bin]), root], { encoding: 'utf8', env });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [
    ['oldblue', 'OldBlue', rolePaths(root, 'oldblue').working],
    ['project-a', 'Project A PM', rolePaths(root, 'project-a').working],
  ]);
});

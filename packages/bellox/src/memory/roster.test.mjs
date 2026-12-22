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

test('bellox commander list prints the role roster without starting a provider', async () => {
  const root = home();
  await ensureRoleFolder(root, projectA);
  await ensureRoleFolder(root, oldBlue);
  const result = spawnSync(process.execPath, [bin, 'commander', 'list', '--json'], {
    encoding: 'utf8', env: { ...process.env, BELLOX_HOME_DIR: root },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).commanders.map(role => [role.id, role.name]), [
    ['oldblue', 'OldBlue'], ['project-a', 'Project A PM'],
  ]);
});

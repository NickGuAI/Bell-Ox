// Scripted provider boundary, not a model or watcher. Exercises the guide's
// command sequence only after the test delivers a synthetic authorized request.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';

const [cli, rolePath, encoded] = process.argv.slice(2);
const request = JSON.parse(encoded);
const role = readFileSync(rolePath, 'utf8');
for (const text of ['The watcher alone posts a Hub reply.', 'sole exact name match',
  'list again and reconcile', 'Return the answer body only;', 'hubTabUrl']) assert.ok(role.includes(text));

function command(args) {
  const result = spawnSync(process.execPath, [cli, ...args, '--json'], {
    cwd: process.cwd(), env: process.env, encoding: 'utf8', timeout: 20_000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error((result.stdout + result.stderr).trim());
  return JSON.parse(result.stdout);
}

function handle() {
  if (!request.authorized) return 'No authorized Projects request was delivered; no Project or PM was created.';
  if (!request.name || !request.workspace || !isAbsolute(request.workspace)
      || !statSync(request.workspace).isDirectory()) return 'Please provide the Project name and an existing absolute workspace path.';
  const find = () => command(['project', 'list']).projects.filter(project => project.name === request.name);
  let matches = find();
  if (matches.length > 1) return 'Several Projects have that name. Please choose the exact Project ID before creation.';
  let project = matches[0];
  if (!project) {
    try { project = command(['project', 'create', '--name', request.name]).project; }
    catch (error) {
      // A failed response does not prove the create was rejected. Reconcile,
      // but never issue another create during this request.
      matches = find();
      if (matches.length !== 1) throw error;
      project = matches[0];
    }
  }
  const created = command(['pm', 'create', '--project', project.id, '--path', request.workspace, '--provider', 'codex']);
  const shown = command(['pm', 'show', project.id]).projectManager;
  const roster = command(['pm', 'list']).projectManagers;
  assert.equal(shown.status, 'active');
  assert.equal(shown.sessionId, created.projectManager.sessionId);
  assert.equal(shown.hubTabUrl, created.projectManager.hubTabUrl);
  assert.equal(roster.filter(pm => pm.id === project.id).length, 1);
  return `Your Project manager is ready: ${shown.hubTabUrl}. Comment there to give it work.`;
}

let answer;
try { answer = handle(); }
catch (error) { answer = `Project setup is incomplete: ${error.message}`; }
process.stdout.write(`<bellox-hub-reply id="${request.id}">${answer.slice(0, 1900)}</bellox-hub-reply>\n`);

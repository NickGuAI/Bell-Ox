// A stand-in for the Vercel CLI in the artifact tests. It follows the command shapes in
// Vercel's documentation (https://vercel.com/docs/cli/deploy, /docs/cli/comments,
// /docs/cli/whoami, /docs/cli/global-options, /docs/deployments/environments); JSON
// fields follow the CLI's source (github.com/vercel/vercel, internals/cli-core). It
// keeps its state in the JSON file named by FAKE_VERCEL_STATE. createFakeVercel() puts it alone on a PATH, so
// tests never reach a real `vercel`, an account or the network.
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const VALUE_OPTIONS = new Set(['--file', '--limit', '--message', '--next', '--project', '--scope', '--status']);
const MESSAGE_WINDOW = 2;

const load = (statePath) => JSON.parse(readFileSync(statePath, 'utf8'));
const store = (statePath, state) => writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);

function readTree(root, directory = root, files = {}) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (directory === root && entry.name === '.vercel') continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) readTree(root, path, files);
    else files[relative(root, path).split(sep).join('/')] = readFileSync(path, 'utf8');
  }
  return files;
}

function main() {
  const statePath = process.env.FAKE_VERCEL_STATE;
  const state = load(statePath);
  const args = process.argv.slice(2);
  const options = {};
  const positional = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const equals = arg.startsWith('--') ? arg.indexOf('=') : -1;
    if (arg === '--') {
      positional.push(...args.slice(index + 1));
      break;
    } else if (equals > 0) {
      options[arg.slice(0, equals)] = arg.slice(equals + 1);
    } else if (VALUE_OPTIONS.has(arg)) {
      options[arg] = args[index + 1];
      index += 1;
    } else if (arg.startsWith('-')) {
      options[arg] = true;
    } else {
      positional.push(arg);
    }
  }
  const input = options['--file'] === '-' ? readFileSync(0, 'utf8') : '';
  const vercelVariables = Object.keys(process.env).filter((key) => key.toUpperCase().startsWith('VERCEL_'));
  let link;
  try {
    link = JSON.parse(readFileSync(join(process.cwd(), '.vercel', 'project.json'), 'utf8'));
  } catch { /* An unlinked directory has no project context. */ }
  state.calls.push({ args, cwd: process.cwd(), input, vercelVariables, link });
  const json = options['--json'] === true;
  const nextId = (prefix) => `${prefix}_${(state.counter += 1)}`;
  const print = (value) => process.stdout.write(typeof value === 'string' ? `${value}\n` : `${JSON.stringify(value, null, 2)}\n`);
  const fail = (code, message, exitCode = 1) => {
    if (json) print({ error: { code, message } });
    else process.stderr.write(`Error: ${message}\n`);
    process.exitCode = exitCode;
  };
  const signedOut = () => fail('not_authorized', 'No existing credentials found. Please run `vercel login` or pass "--token"');

  function deploy() {
    if (!state.signedIn) return signedOut();
    const directory = process.cwd();
    const linkFile = join(directory, '.vercel', 'project.json');
    let project;
    try {
      const link = JSON.parse(readFileSync(linkFile, 'utf8'));
      project = state.projects.find((item) => item.id === link.projectId && item.orgId === link.orgId);
      if (!project) return fail('not_found', 'The linked project does not exist');
    } catch {
      if (!options['--yes']) return fail('missing_yes', 'Pass --yes to set up the project without prompts', 2);
      const name = basename(directory);
      project = state.projects.find((item) => item.name === name);
      if (!project) {
        project = { id: nextId('prj'), orgId: 'team_fixture', name };
        state.projects.push(project);
      }
      mkdirSync(join(directory, '.vercel'), { recursive: true });
      writeFileSync(linkFile, JSON.stringify({ projectId: project.id, orgId: project.orgId }));
    }
    // Documented: the first deployment of a new project is a production deployment.
    const first = !state.deployments.some((item) => item.projectId === project.id);
    const target = first || options['--prod'] || state.alwaysProduction ? 'production' : 'preview';
    const id = nextId('dpl');
    const host = `${project.name}-${id.replace('dpl_', 'x')}-fixture.vercel.app`;
    state.deployments.push({ id, url: host, projectId: project.id, target, files: readTree(directory) });
    // A test can have another program write a file while this deployment runs.
    if (state.whileDeploying) writeFileSync(state.whileDeploying.file, state.whileDeploying.text);
    state.whileDeploying = null;
    const deployment = {
      id, url: `https://${host}`, productionUrl: `${project.name}.vercel.app`, inspectorUrl: `https://vercel.com/fixture/${project.name}/${id}`,
      readyState: 'READY', target: target === 'production' ? target : null, environment: target,
    };
    if (json) print({ status: 'ok', deployment, message: `Deployment ${host} ready.`, next: [] });
    else print(`https://${host}`);
  }

  function comments() {
    if (!state.signedIn) return signedOut();
    const subcommand = positional[1] ?? 'list';
    const project = state.projects.find((item) => item.id === options['--project'] || item.name === options['--project']);
    if (!project) return fail('not_found', 'Project not found');
    // --project does not discard the team's context selected by a linked checkout.
    const team = options['--scope'] ?? link?.orgId ?? state.defaultTeam;
    if (team !== project.orgId) return fail('not_authorized', 'Not authorized');
    if (state.commentFailure?.[subcommand]) return fail('request_failed', state.commentFailure[subcommand]);
    // As the API does: a listed thread carries a short window of its messages and their count.
    const listed = (thread) => ({ ...thread, messageCount: thread.messages.length, messages: thread.messages.slice(0, MESSAGE_WINDOW) });
    const full = (thread) => ({ ...thread, messageCount: thread.messages.length });
    if (subcommand === 'list') {
      const status = options['--status'] ?? 'unresolved';
      const threads = state.threads.filter((thread) => thread.projectId === project.id
        && (status === 'all' || thread.resolved === (status === 'resolved')));
      const start = Number(options['--next'] ?? 0);
      const size = Math.min(Number(options['--limit'] ?? 20), state.pageSize);
      const next = start + size < threads.length ? String(start + size) : null;
      return print({
        scope: { teamId: project.orgId, projectId: project.id, projectName: project.name },
        filters: status === 'all' ? {} : { status },
        pagination: { nextCursor: next, next },
        threads: threads.slice(start, start + size).map(listed),
      });
    }
    // Vercel 69.5.1 getThread/addMessage/updateThread take only team and thread IDs.
    // --project selects context; it does NOT constrain a thread operation to that project.
    const thread = state.threads.find((item) => item.id === positional[2]
      && state.projects.some((owner) => owner.id === item.projectId && owner.orgId === team));
    if (!thread) return fail('not_found', 'Thread not found');
    if (subcommand === 'inspect') {
      if (state.inspectResponses?.length) return print(state.inspectResponses.shift());
      return print(full(thread));
    }
    if (subcommand === 'reply') {
      const text = options['--file'] === '-' ? input : options['--message'];
      const message = { id: nextId('msg'), text, body: [], timestamp: Date.UTC(2026, 11, 19, 12, 0, state.counter), author: { type: 'user', id: 'user_fixture', username: state.user } };
      thread.messages.push(message);
      return print(message);
    }
    if (subcommand === 'resolve') {
      thread.resolved = true;
      return print({ thread: full(thread), replied: false });
    }
    return fail('unknown_subcommand', `Unknown subcommand: ${subcommand}`, 2);
  }

  if (options['--version'] || options['-v']) print(state.version);
  else if (positional[0] === 'whoami' && state.whoamiFailure) fail('request_failed', state.whoamiFailure);
  else if (positional[0] === 'whoami' && state.signedIn) print(state.user);
  else if (positional[0] === 'whoami') signedOut();
  else if (positional[0] === undefined || positional[0] === 'deploy') deploy();
  else if (positional[0] === 'comments') comments();
  else fail('unknown_command', `Unknown command: ${positional[0]}`, 2);
  store(statePath, state);
}

/** Writes the fake and a `vercel` shim into a new folder; `env` has that folder as its only PATH. */
export function createFakeVercel({
  version = '69.5.1', signedIn = true, whoamiFailure = '', alwaysProduction = false, pageSize = 100,
} = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'bellox-fake-vercel-'));
  const bin = join(directory, 'bin');
  const statePath = join(directory, 'state.json');
  mkdirSync(bin);
  store(statePath, {
    version, signedIn, whoamiFailure, alwaysProduction, pageSize, user: 'fixture-user', counter: 0, defaultTeam: 'team_fixture',
    projects: [], deployments: [], threads: [], calls: [],
  });
  const script = fileURLToPath(import.meta.url);
  if (process.platform === 'win32') {
    writeFileSync(join(bin, 'vercel.cmd'), `@"${process.execPath}" "${script}" %*\r\n`);
  } else {
    writeFileSync(join(bin, 'vercel'), `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`);
    chmodSync(join(bin, 'vercel'), 0o755);
  }
  const env = { PATH: bin, FAKE_VERCEL_STATE: statePath };
  if (process.platform === 'win32') {
    for (const key of ['SystemRoot', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP']) {
      if (process.env[key] !== undefined) env[key] = process.env[key];
    }
  }
  const update = (change) => {
    const state = load(statePath);
    change(state);
    store(statePath, state);
  };
  return {
    bin,
    env,
    state: () => load(statePath),
    update,
    /** A reviewer comments on the page: a new thread (`newId` names it), or a reply in `thread`. Returns the thread ID. */
    comment(projectName, text, { thread, author = 'reviewer', path = '/', newId } = {}) {
      let id = thread;
      update((state) => {
        const message = {
          id: `msg_${(state.counter += 1)}`, text, body: [], timestamp: Date.UTC(2026, 11, 19, 12, 0, state.counter),
          author: { type: 'user', id: `user_${author}`, username: author },
        };
        if (id !== undefined) {
          state.threads.find((item) => item.id === id).messages.push(message);
          return;
        }
        id = newId ?? `thr_${(state.counter += 1)}`;
        const project = state.projects.find((item) => item.name === projectName);
        const host = state.deployments.filter((item) => item.projectId === project.id).at(-1).url;
        state.threads.push({
          id, resolved: false, isLocalhost: false, projectId: project.id,
          context: { path, href: `https://${host}${path}` }, messages: [message],
        });
      });
      return id;
    },
    /** The argument lists of every run, in order. */
    calls: () => load(statePath).calls.map((call) => call.args),
    cleanup: () => rmSync(directory, { recursive: true, force: true }),
  };
}

if (process.env.FAKE_VERCEL_STATE !== undefined && basename(process.argv[1] ?? '') === 'fake-vercel.mjs') main();

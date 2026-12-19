// A stand-in for the Vercel CLI in the artifact tests. It follows the command shapes in
// Vercel's documentation (https://vercel.com/docs/cli/whoami and
// /docs/cli/global-options) and keeps its state in the JSON file named by
// FAKE_VERCEL_STATE. createFakeVercel() puts it alone on a PATH, so tests never reach
// a real `vercel`, an account or the network.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const VALUE_OPTIONS = new Set(['--file', '--limit', '--message', '--next', '--project', '--scope', '--status']);

const load = (statePath) => JSON.parse(readFileSync(statePath, 'utf8'));
const store = (statePath, state) => writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);

function main() {
  const statePath = process.env.FAKE_VERCEL_STATE;
  const state = load(statePath);
  const args = process.argv.slice(2);
  const options = {};
  const positional = [];
  for (let index = 0; index < args.length; index += 1) {
    if (VALUE_OPTIONS.has(args[index])) {
      options[args[index]] = args[index + 1];
      index += 1;
    } else if (args[index].startsWith('-')) {
      options[args[index]] = true;
    } else {
      positional.push(args[index]);
    }
  }
  const input = options['--file'] === '-' ? readFileSync(0, 'utf8') : '';
  const vercelVariables = Object.keys(process.env).filter((key) => key.toUpperCase().startsWith('VERCEL_'));
  state.calls.push({ args, cwd: process.cwd(), input, vercelVariables });
  const json = options['--json'] === true;
  const print = (value) => process.stdout.write(typeof value === 'string' ? `${value}\n` : `${JSON.stringify(value)}\n`);
  const fail = (code, message, exitCode = 1) => {
    if (json) print({ error: { code, message } });
    else process.stderr.write(`Error: ${message}\n`);
    process.exitCode = exitCode;
  };
  const signedOut = () => fail('not_authorized', 'No existing credentials found. Please run `vercel login` or pass "--token"');

  if (options['--version'] || options['-v']) print(state.version);
  else if (positional[0] === 'whoami' && state.whoamiFailure) fail('request_failed', state.whoamiFailure);
  else if (positional[0] === 'whoami' && state.signedIn) print(state.user);
  else if (positional[0] === 'whoami') signedOut();
  else fail('unknown_command', `Unknown command: ${positional[0]}`, 2);
  store(statePath, state);
}

/** Writes the fake and a `vercel` shim into a new folder; `env` has that folder as its only PATH. */
export function createFakeVercel({ version = '69.2.0', signedIn = true, whoamiFailure = '' } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'bellox-fake-vercel-'));
  const bin = join(directory, 'bin');
  const statePath = join(directory, 'state.json');
  mkdirSync(bin);
  store(statePath, { version, signedIn, whoamiFailure, user: 'fixture-user', counter: 0, calls: [] });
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
  return {
    bin,
    env,
    state: () => load(statePath),
    update(change) {
      const state = load(statePath);
      change(state);
      store(statePath, state);
    },
    /** The argument lists of every run, in order. */
    calls: () => load(statePath).calls.map((call) => call.args),
    cleanup: () => rmSync(directory, { recursive: true, force: true }),
  };
}

if (process.env.FAKE_VERCEL_STATE !== undefined && basename(process.argv[1] ?? '') === 'fake-vercel.mjs') main();

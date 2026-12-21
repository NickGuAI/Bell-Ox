import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGwscli } from '../../../dist/google/gwscli.js';

export const FAKE_GWSCLI = fileURLToPath(new URL('./fake-gwscli.mjs', import.meta.url));
export const OWNER = 'owner@example.com';
export const PROFILE = ['people', 'get_user_profile'];

const directories = [];

/** A new empty directory, removed by cleanup(). */
export function temporaryDirectory() {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), 'bellox-google-test-'));
  directories.push(directory);
  return directory;
}

export function cleanup() {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
}

/**
 * A fake gwscli signed in as OWNER that answers from `scenario`, an adapter
 * that runs it, and the list of calls it received.
 */
export function fakeGwscli(scenario, options = {}) {
  const directory = temporaryDirectory();
  writeFileSync(join(directory, 'scenario.json'), JSON.stringify({
    'people get_user_profile': { stdout: { emailAddress: OWNER, name: 'Owner' } },
    ...scenario,
  }));
  const env = { ...process.env, FAKE_GWSCLI_DIR: directory };
  const gwscli = createGwscli({ account: OWNER, executable: FAKE_GWSCLI, env, ...options });
  const log = join(directory, 'calls.jsonl');
  const calls = () => (existsSync(log)
    ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
    : []);
  return { gwscli, calls, env };
}

/** The error of a failed result; throws when the result succeeded. */
export function failure(result) {
  if (result.ok) throw new Error(`Expected a failure, got ${JSON.stringify(result)}`);
  return result.error;
}

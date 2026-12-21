import { SESSION_SCOPED_ENV_KEYS } from '@/daemon/sessionEnvironment';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, expect, vi } from 'vitest';

// macOS exposes tmpdir through /var, a symlink to /private/var. Resolve the
// worker's temporary root before creating fixtures; runtime guards stay strict.
process.env.TMPDIR = realpathSync(tmpdir());

const configuredHome = process.env.BELLOX_HOME_DIR;
const protectedHomes = ['.bellox', '.happyherd', '.happy', '.handy'].map(directory => join(homedir(), directory));
if (configuredHome) protectedHomes.push(configuredHome.startsWith('~') ? join(homedir(), configuredHome.slice(1)) : configuredHome);
const unitHome = mkdtempSync(join(tmpdir(), 'bellox-unit-'));
process.env.BELLOX_HOME_DIR = unitHome;
delete process.env.HAPPYHERD_HOME_DIR;
delete process.env.HAPPY_HOME_DIR;

let usedRealHome = false;
vi.mock('@/daemon/providerAccountWaits', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/daemon/providerAccountWaits')>();
    return {
        ...original,
        ProviderAccountWaits: class extends original.ProviderAccountWaits {
            constructor(...args: ConstructorParameters<typeof original.ProviderAccountWaits>) {
                if (protectedHomes.some((home) => resolve(args[0]) === resolve(home, 'provider-account-waits.json'))) {
                    usedRealHome = true;
                    throw new Error('A unit test tried to use a real application home');
                }
                super(...args);
            }
        },
    };
});

afterEach(() => {
    expect(usedRealHome, 'A unit test tried to use a real application home').toBe(false);
});
afterAll(() => rmSync(unitHome, { recursive: true, force: true }));

// A unit worker may be launched from inside a live HappyHerd session. Never
// let that parent session's reconnect, Commander, automation, or provider IDs
// become fixtures implicitly; tests that need them must opt in explicitly.
for (const key of SESSION_SCOPED_ENV_KEYS) {
    delete process.env[key];
}

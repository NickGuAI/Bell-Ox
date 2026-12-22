import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';

// macOS exposes tmpdir through /var, a symlink to /private/var. Resolve the
// worker's temporary root before creating fixtures; runtime guards stay strict.
process.env.TMPDIR = realpathSync(tmpdir());

// A unit worker may be launched from inside a live HappyHerd session. Never let
// that session's variables become fixtures implicitly; tests that need one set
// it explicitly.
for (const key of Object.keys(process.env)) {
    if (/^(?:HAPPYHERD|HAPPY)_/.test(key)) delete process.env[key];
}

// Every unit test uses its own temporary OxBell home, never the operator's.
const unitHome = mkdtempSync(join(tmpdir(), 'oxbell-unit-'));
process.env.OXBELL_HOME_DIR = unitHome;
afterAll(() => rmSync(unitHome, { recursive: true, force: true }));

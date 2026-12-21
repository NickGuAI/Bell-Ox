// Explicit service-backed checks only. Never imported by the default journey.
// Kept for a future --legacy driver; these are not native CLI requirements.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export function assertLegacyInstallation(installed) {
  assert.ok(existsSync(join(installed, 'vendor/server/dist/standalone.mjs')), 'Legacy setup requires the installed bundled server');
}
export function assertLegacyEnrollment(home, output) {
  assert.match(output, /Starting the bundled local server/);
  assert.match(output, /Account ready on http:\/\/127\.0\.0\.1:3005/);
  for (const name of ['agent.key', 'access.key', 'account-recovery.json', 'settings.json', 'server-data', 'AGENTS.md']) {
    assert.ok(existsSync(join(home, name)), `Legacy setup must create ${name}`);
  }
  for (const name of ['agent.key', 'access.key', 'account-recovery.json']) {
    assert.equal(statSync(join(home, name)).mode & 0o777, 0o600);
  }
  const settings = JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'));
  assert.equal(settings.serverUrl, 'http://127.0.0.1:3005');
  assert.equal(settings.webappUrl, settings.serverUrl);
  const access = JSON.parse(readFileSync(join(home, 'access.key'), 'utf8'));
  assert.ok(access.token && access.encryption?.machineKey, 'Legacy setup must enroll the machine');
  return { settings, access };
}

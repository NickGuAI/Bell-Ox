#!/usr/bin/env node

/**
 * Install this workspace as the global `bellox` binary for local development.
 *
 * Steps:
 *   1. build
 *   2. npm link
 *   3. verify by running `bellox --version`
 *
 * Pass --legacy-daemon to stop and restart an explicitly configured old daemon.
 * Without that flag this installer leaves running services and their data alone.
 * To undo: `npm unlink -g bellox && npm i -g bellox@latest`.
 */

const { spawnSync } = require('child_process');
const path = require('path');

const PACKAGE_DIR = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(PACKAGE_DIR, '..', '..');
const IS_WINDOWS = process.platform === 'win32';
const args = process.argv.slice(2);
if (args.some((arg) => arg !== '--legacy-daemon')) {
    console.error('Usage: node scripts/install-local.cjs [--legacy-daemon]');
    process.exit(2);
}
const legacyDaemon = args.includes('--legacy-daemon');

function run(cmd, args, { allowFailure = false, env = process.env } = {}) {
    const label = [cmd, ...args].join(' ');
    console.log(`\n▶ ${label}`);
    const result = spawnSync(cmd, args, {
        cwd: PACKAGE_DIR,
        stdio: 'inherit',
        env,
        // shell: true resolves `.cmd` shims on Windows so `pnpm`, `npm`, and `happyherd` are found.
        shell: IS_WINDOWS,
    });
    if (result.error) {
        console.error(`Failed to spawn: ${label}`, result.error.message);
        if (!allowFailure) process.exit(1);
        return 1;
    }
    const status = result.status ?? 1;
    if (status !== 0 && !allowFailure) {
        console.error(`\nExit ${status}: ${label}`);
        process.exit(status);
    }
    return status;
}

function withoutWorkspaceBinPaths() {
    const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
    const inheritedPath = process.env[pathKey] ?? '';
    const cleanPath = inheritedPath
        .split(path.delimiter)
        .filter((entry) => !(
            entry.startsWith(`${WORKSPACE_ROOT}${path.sep}`)
            && entry.endsWith(`${path.sep}node_modules${path.sep}.bin`)
        ))
        .join(path.delimiter);
    return { ...process.env, [pathKey]: cleanPath };
}

run('npm', ['run', 'build']);
if (legacyDaemon) run('bellox', ['daemon', 'stop'], { allowFailure: true });
run('npm', ['link']);
// pnpm prepends workspace node_modules/.bin to PATH for lifecycle scripts.
// A missing optional native agent package can leave a discoverable but broken
// local shim there, shadowing the user's working global Codex/Claude binary in
// every daemon-spawned session. The daemon should inherit the normal shell PATH.
const daemonEnvironment = withoutWorkspaceBinPaths();
if (legacyDaemon) run('bellox', ['daemon', 'start'], { env: daemonEnvironment });
run('bellox', ['--version'], { env: daemonEnvironment });

console.log(`\n✓ Installed from ${PACKAGE_DIR}`);
console.log('  To undo: npm unlink -g bellox && npm i -g bellox@latest');

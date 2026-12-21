import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { projectPath } from '@/projectPath';

// Only process/network boundaries are replaced. The public launcher, router,
// server lifecycle, readiness check and identity enrollment run unchanged.
const preload = `
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import childProcess from 'node:child_process';
import Module, { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
const home = process.env.BELLOX_HOME_DIR;
const record = event => fs.appendFileSync(path.join(home, 'trace.jsonl'), JSON.stringify(event) + '\\n');
// FIXTURE_SERVER_RUNNING: a server is already up. FIXTURE_SERVER_EXIT: the bundled
// server's exit status when it stops. FIXTURE_AUTH_FAILS: the server refuses the account.
let serving = process.env.FIXTURE_SERVER_RUNNING === '1';
let reportedReady = false;
const originalWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...args) => {
    // Setup prints its first-run report in one write, after the account is ready.
    if (String(chunk).includes('Next steps:')) reportedReady = true;
    return originalWrite(chunk, ...args);
};
const server = http.createServer((request, response) => {
    assert.equal(request.method, 'POST');
    assert.equal(request.url, '/v1/auth');
    assert.equal(serving, true);
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
        assert.deepEqual(Object.keys(JSON.parse(body)).sort(), ['challenge', 'publicKey', 'signature']);
        record('account-request');
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(process.env.FIXTURE_AUTH_FAILS === '1' ? { success: false } : { success: true, token: 'fixture-launcher-token' }));
    });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
server.unref();
const originalRequest = http.request;
http.request = (options, callback) => {
    assert.equal(options.hostname, '127.0.0.1');
    assert.equal(String(options.port), '3005');
    assert.equal(options.path, '/v1/auth');
    return originalRequest.call(http, { ...options, port: server.address().port }, callback);
};
https.request = () => { throw new Error('Unexpected external HTTPS request'); };
globalThis.fetch = async url => {
    assert.equal(String(url), 'http://127.0.0.1:3005/health');
    record(serving ? 'health-ready' : 'health-unavailable');
    return new Response(JSON.stringify({ status: serving ? 'ok' : 'starting', service: 'happyherd-server' }), { status: serving ? 200 : 503 });
};
const originalLoad = Module._load;
Module._load = function(request, ...args) {
    if (request === 'happyherd-server-self-host' || String(request).replaceAll('\\\\', '/').endsWith('/vendor/server/index.cjs')) {
        return { resolveServerArtifact: () => ({ command: process.execPath, prefixArgs: ['fixture-server'], cwd: home, bundled: false }) };
    }
    return originalLoad.call(this, request, ...args);
};
childProcess.spawn = (command, args, options) => {
    assert.equal(command, process.execPath);
    assert.equal(args[0], 'fixture-server');
    assert.equal(options.env.HOST, '127.0.0.1');
    assert.equal(options.env.PORT, '3005');
    assert.equal(options.env.DATA_DIR, path.join(home, 'server-data'));
    assert.ok(['migrate', 'serve'].includes(args[1]));
    record(args[1]);
    const child = Object.assign(new EventEmitter(), { killed: false });
    let timer;
    child.kill = () => {
        child.killed = true;
        clearInterval(timer);
        server.closeAllConnections();
        server.close();
        queueMicrotask(() => child.emit('exit', Number(process.env.FIXTURE_SERVER_EXIT ?? 0)));
        return true;
    };
    if (args[1] === 'migrate') queueMicrotask(() => child.emit('exit', 0));
    else {
        serving = true;
        timer = setInterval(() => {
            if (reportedReady && ['settings.json', 'agent.key', 'access.key', 'account-recovery.json'].every(file => fs.existsSync(path.join(home, file)))) {
                record('enrolled');
                child.kill();
            }
        }, 10);
    }
    return child;
};
syncBuiltinESMExports();
`;

/** Runs bare setup through the public launcher in a fresh home, with the fixture's server, Google and account boundaries. */
function setup(fixtureEnv: Record<string, string>) {
    const home = mkdtempSync(join(tmpdir(), 'terminal-launcher-'));
    const fixture = join(home, 'setup-preload.mjs');
    writeFileSync(fixture, preload);
    // A PATH without gwscli: the first run must name the Google sign-in and change nothing.
    const noTools = join(home, 'no-tools');
    mkdirSync(noTools);
    const env: NodeJS.ProcessEnv = {
        ...process.env, BELLOX_HOME_DIR: home, PATH: noTools, HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '*',
        NODE_OPTIONS: `--import=${pathToFileURL(fixture).href}`, ...fixtureEnv,
    };
    for (const name of ['HAPPYHERD_SERVER_URL', 'HAPPY_SERVER_URL', 'http_proxy', 'https_proxy', 'all_proxy']) delete env[name];
    const result = spawnSync(process.execPath, [join(projectPath(), 'bin', 'bellox.mjs'), 'setup'], {
        env, encoding: 'utf8', timeout: 30_000,
    });
    const events = readFileSync(join(home, 'trace.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const read = (file: string) => JSON.parse(readFileSync(join(home, file), 'utf8'));
    return { home, result, events, read, exists: (file: string) => existsSync(join(home, file)) };
}

const REPORT = "Google account: gwscli, Google's Workspace CLI, is not installed\nOldBlue: starts once the Hub is ready\n";
const SIGN_IN = '- Sign in to Google for the commands BellOx runs: bellox setup google-workspace.';

describe('public setup launcher', () => {
    const homes: string[] = [];
    afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });

    it.each([
        { label: 'stops cleanly', exit: '0', status: 2 },
        { label: 'fails as it stops', exit: '3', status: 3 },
    ])('runs bare setup through its own server, enrollment and the first-run report; the server $label', ({ exit, status }) => {
        const { home, result, events, read } = setup({ FIXTURE_SERVER_EXIT: exit });
        homes.push(home);
        expect(result.error).toBeUndefined();
        // A clean stop keeps setup's own status, 2 while the user must act; a failing server keeps its own.
        expect(result.status, result.stderr).toBe(status);
        expect(result.stdout).toContain('Starting the bundled local server');
        expect(result.stdout).toContain('Account ready on http://127.0.0.1:3005');
        expect(result.stdout).not.toContain('Choose an integration');
        expect(result.stdout).toContain(REPORT);
        expect(result.stdout).toContain(SIGN_IN);
        expect(result.stdout).not.toContain('Your BellOx Hub is ready');
        expect(events).toEqual(['health-unavailable', 'migrate', 'serve', 'health-ready', 'account-request', 'enrolled']);
        expect(read('settings.json')).toMatchObject({ serverUrl: 'http://127.0.0.1:3005', webappUrl: 'http://127.0.0.1:3005' });
        expect(read('agent.key')).toMatchObject({ token: 'fixture-launcher-token', secret: read('account-recovery.json').secret });
        expect(read('access.key')).toMatchObject({ token: 'fixture-launcher-token', encryption: { machineKey: expect.any(String) } });
        expect(read('account-recovery.json')).toMatchObject({ version: 1, serverUrl: 'http://127.0.0.1:3005' });
    }, 45_000);

    it('uses a server that is already running and exits 2 while the user must act', () => {
        const { home, result, events, read } = setup({ FIXTURE_SERVER_RUNNING: '1' });
        homes.push(home);
        expect(result.status, result.stderr).toBe(2);
        expect(result.stdout).not.toContain('Starting the bundled local server');
        expect(result.stdout).toContain('Account ready on http://127.0.0.1:3005');
        expect(result.stdout).toContain(REPORT);
        expect(result.stdout).toContain(SIGN_IN);
        expect(events).toEqual(['health-ready', 'account-request']);
        expect(read('access.key')).toMatchObject({ token: 'fixture-launcher-token' });
    }, 45_000);

    it('exits 1 without a first run when the running server refuses the account', () => {
        const { home, result, events, exists } = setup({ FIXTURE_SERVER_RUNNING: '1', FIXTURE_AUTH_FAILS: '1' });
        homes.push(home);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('Account authentication failed');
        expect(result.stdout).not.toContain('Account ready');
        expect(result.stdout).not.toContain('Next steps:');
        expect(events).toEqual(['health-ready', 'account-request']);
        expect(exists('agent.key')).toBe(false);
        expect(exists('access.key')).toBe(false);
    }, 45_000);
});

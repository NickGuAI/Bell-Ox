import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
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
let serving = false;
let reportedReady = false;
const originalWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...args) => {
    if (String(chunk).includes('Account ready on http://127.0.0.1:3005')) reportedReady = true;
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
        response.end(JSON.stringify({ success: true, token: 'fixture-launcher-token' }));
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
        queueMicrotask(() => child.emit('exit', 0));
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

describe('public legacy setup launcher', () => {
    it('runs explicit legacy setup through local-server readiness and account enrollment in a fresh home', () => {
        const home = mkdtempSync(join(tmpdir(), 'terminal-launcher-'));
        try {
            const fixture = join(home, 'setup-preload.mjs');
            writeFileSync(fixture, preload);
            const env: NodeJS.ProcessEnv = {
                ...process.env, BELLOX_HOME_DIR: home, HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '*',
                NODE_OPTIONS: `--import=${pathToFileURL(fixture).href}`,
            };
            for (const name of ['HAPPYHERD_SERVER_URL', 'HAPPY_SERVER_URL', 'http_proxy', 'https_proxy', 'all_proxy']) delete env[name];
            const result = spawnSync(process.execPath, [join(projectPath(), 'bin', 'bellox.mjs'), 'setup', '--legacy'], {
                env, encoding: 'utf8', timeout: 30_000,
            });
            expect(result.error).toBeUndefined();
            expect(result.status, result.stderr).toBe(0);
            expect(result.stdout).toContain('Starting the bundled local server');
            expect(result.stdout).toContain('Account ready on http://127.0.0.1:3005');
            expect(result.stdout).not.toContain('Choose an integration');
            const events = readFileSync(join(home, 'trace.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
            expect(events).toEqual(['health-unavailable', 'migrate', 'serve', 'health-ready', 'account-request', 'enrolled']);
            const read = (file: string) => JSON.parse(readFileSync(join(home, file), 'utf8'));
            expect(read('settings.json')).toMatchObject({ serverUrl: 'http://127.0.0.1:3005', webappUrl: 'http://127.0.0.1:3005' });
            expect(read('agent.key')).toMatchObject({ token: 'fixture-launcher-token', secret: read('account-recovery.json').secret });
            expect(read('access.key')).toMatchObject({ token: 'fixture-launcher-token', encryption: { machineKey: expect.any(String) } });
            expect(read('account-recovery.json')).toMatchObject({ version: 1, serverUrl: 'http://127.0.0.1:3005' });
        } finally { rmSync(home, { recursive: true, force: true }); }
    }, 45_000);
});

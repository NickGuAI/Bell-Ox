import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const guard = fileURLToPath(new URL('e2e-network-guard.cjs', import.meta.url));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'bellox-network-guard-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const log = join(root, 'network.jsonl');
  const run = (source, before = '') => spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import net from 'node:net';
    import dgram from 'node:dgram';
    import dns from 'node:dns';
    import http from 'node:http';
    import https from 'node:https';
    import { once } from 'node:events';
    import { createRequire } from 'node:module';
    ${before}
    createRequire(import.meta.url)(${JSON.stringify(guard)});
    ${source}
  `], { env: { ...process.env, BELLOX_NETWORK_LOG: log }, encoding: 'utf8', timeout: 15_000 });
  return { run, entries: () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) };
}

test('journey network guard permits real loopback TCP, HTTP, fetch and UDP traffic', t => {
  const { run, entries } = fixture(t);
  const result = run(`
    const server = http.createServer((_request, response) => response.end('fixture reply'));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = server.address().port;
    try {
      const response = await fetch('http://127.0.0.1:' + port);
      assert.equal(await response.text(), 'fixture reply');
      const responseText = await new Promise((resolve, reject) => {
        http.get({ host: 'localhost', port, family: 4 }, response => {
          let text = '';
          response.on('data', data => { text += data; });
          response.on('end', () => resolve(text));
        }).on('error', reject);
      });
      assert.equal(responseText, 'fixture reply');
      const socket = net.connect(port, '127.0.0.1');
      await once(socket, 'connect');
      socket.destroy();
      await once(socket, 'close');
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    const receiver = dgram.createSocket('udp4');
    const sender = dgram.createSocket('udp4');
    receiver.bind(0, '127.0.0.1');
    await once(receiver, 'listening');
    try {
      let received = once(receiver, 'message');
      sender.send('first', receiver.address().port, 'localhost');
      assert.equal((await received)[0].toString(), 'first');
      sender.connect(receiver.address().port, '127.0.0.1');
      await once(sender, 'connect');
      received = once(receiver, 'message');
      sender.send('second');
      assert.equal((await received)[0].toString(), 'second');
      received = once(receiver, 'message');
      sender.send(Buffer.from('third'), 1, 3);
      assert.equal((await received)[0].toString(), 'hir');
    } finally {
      receiver.close();
      sender.close();
    }
  `);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(entries(), []);
});

test('external IPs and names are logged and rejected before any socket or DNS attempt', t => {
  const { run, entries } = fixture(t);
  // Safe even if the guard regresses: originals cannot attempt a connection.
  const before = `
    const unreachable = () => { throw new Error('unguarded network method reached'); };
    net.Socket.prototype.connect = unreachable;
    dgram.Socket.prototype.connect = unreachable;
    dgram.Socket.prototype.send = unreachable;
    dns.lookup = unreachable;
  `;
  const attempts = [
    "net.connect(443, '203.0.113.1')",
    "net.connect('443.0', 'example.invalid')",
    "net.createConnection({ port: 443, host: 'example.invalid' })",
    "new net.Socket().connect({ port: 443, host: '2001:db8::1' })",
    "http.get('http://example.invalid/')",
    "https.get('https://203.0.113.1/')",
    "await fetch('http://example.invalid/')",
    "await fetch('https://203.0.113.1/')",
    "dgram.createSocket('udp4').send('fixture', 123, '203.0.113.1')",
    "dgram.createSocket('udp4').send(Buffer.from('fixture'), 0, 7, 123, 'example.invalid')",
    "dgram.createSocket('udp4').connect(123, 'example.invalid')",
  ];
  for (const attempt of attempts) {
    const result = run(`
      let caught;
      try { ${attempt}; } catch (error) { caught = error; }
      assert.equal(caught?.code || caught?.cause?.code, 'BELLOX_NETWORK_BLOCKED');
    `, before);
    assert.ifError(result.error);
    assert.equal(result.status, 0, `${attempt}\n${result.stderr}`);
  }
  assert.equal(entries().length, attempts.length, 'caught failures must still leave evidence');
  assert.deepEqual(new Set(entries().map(entry => entry.protocol)), new Set(['TCP', 'UDP']));
});

test('a localhost lookup cannot redirect TCP or UDP outside loopback', t => {
  const { run, entries } = fixture(t);
  const result = run(`
    const lookup = (host, options, callback) => callback(null,
      options.all ? [{ address: '203.0.113.1', family: 4 }] : host === '0.0.0.0' ? host : '203.0.113.1', 4);
    const socket = net.connect({ port: 443, host: 'localhost', lookup });
    assert.equal((await once(socket, 'error'))[0].code, 'BELLOX_NETWORK_BLOCKED');
    socket.destroy();
    const udp = dgram.createSocket({ type: 'udp4', lookup });
    try {
      const error = await new Promise(resolve => udp.send('fixture', 123, 'localhost', resolve));
      assert.equal(error.code, 'BELLOX_NETWORK_BLOCKED');
    } finally { udp.close(); }
  `);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(entries(), [
    { protocol: 'TCP', host: '203.0.113.1' },
    { protocol: 'UDP', host: '203.0.113.1' },
  ]);
});

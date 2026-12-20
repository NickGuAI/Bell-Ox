'use strict';

// Runtime test instrumentation, not an operating-system sandbox. All journey
// Node children inherit this preload; native programs must be test stand-ins.
// Log before throwing: a product that catches a transport error still fails the
// journey's final empty-log assertion.
const fs = require('node:fs');
const net = require('node:net');
const dgram = require('node:dgram');
const dns = require('node:dns');
const { syncBuiltinESMExports } = require('node:module');
const log = fs.openSync(process.env.BELLOX_NETWORK_LOG, 'a');

function loopback(host, allowName = true) {
  if (typeof host !== 'string') return false;
  if (allowName && host.toLowerCase() === 'localhost') return true;
  if (net.isIP(host) === 4) return host.startsWith('127.');
  if (net.isIP(host) !== 6) return false;
  try {
    const address = new URL(`http://[${host}]/`).hostname;
    return address === '[::1]' || /^\[::ffff:7f[0-9a-f]{2}:/.test(address);
  } catch {
    return false;
  }
}

function check(protocol, host, allowName = true) {
  if (loopback(host, allowName)) return;
  const message = `Blocked non-loopback ${protocol} connection to ${String(host)}`;
  fs.appendFileSync(log, `${JSON.stringify({ protocol, host: String(host) })}\n`);
  throw Object.assign(new Error(message), { code: 'BELLOX_NETWORK_BLOCKED' });
}

function checkedLookup(lookup, protocol) {
  return function (host, options, callback) {
    return lookup(host, options, (error, address, family) => {
      if (error) return callback(error);
      try {
        for (const entry of Array.isArray(address) ? address : [{ address }]) {
          check(protocol, entry.address, false);
        }
      } catch (blocked) {
        return callback(blocked);
      }
      callback(null, address, family);
    });
  };
}

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  // net.createConnection forwards Node's normalized [options, callback] pair.
  const values = Array.isArray(args[0]) ? args[0] : args;
  const first = values[0];
  let options;
  if (first !== null && typeof first === 'object') options = { ...first };
  else if (typeof first === 'string' && Number.isNaN(Number(first))) return connect.apply(this, args); // Unix socket.
  else options = { port: first, host: typeof values[1] === 'string' ? values[1] : undefined };
  if (options.path) return connect.apply(this, args);
  check('TCP', options.host || 'localhost');
  options.lookup = checkedLookup(options.lookup || dns.lookup, 'TCP');
  return connect.call(this, options, values.find(value => typeof value === 'function'));
};

const udpConnect = dgram.Socket.prototype.connect;
dgram.Socket.prototype.connect = function (port, address, ...rest) {
  check('UDP', typeof address === 'function' || address === undefined ? 'localhost' : address);
  return udpConnect.call(this, port, address, ...rest);
};

const send = dgram.Socket.prototype.send;
dgram.Socket.prototype.send = function (message, ...args) {
  const values = args.filter(value => typeof value !== 'function');
  // send(message, port, address) and send(message, offset, length, port, address).
  // Connected sends omit the destination; connect() already checked it.
  const address = values.length >= 4 ? values[3] : typeof values[1] === 'string' ? values[1] : undefined;
  check('UDP', address == null ? 'localhost' : address);
  return send.call(this, message, ...args);
};

// A custom UDP lookup must not redirect a permitted loopback destination.
// Non-loopback bind addresses remain valid; send/connect reject those first.
const createSocket = dgram.createSocket;
dgram.createSocket = function (options, callback) {
  const settings = typeof options === 'string' ? { type: options } : { ...options };
  const lookup = settings.lookup || dns.lookup;
  settings.lookup = function (host, options, callback) {
    return (loopback(host) ? checkedLookup(lookup, 'UDP') : lookup)(host, options, callback);
  };
  return createSocket.call(this, settings, callback);
};
syncBuiltinESMExports();

'use strict';

// Test instrumentation for Node filesystem calls, not an operating-system sandbox.
// Each child inherits this preload through NODE_OPTIONS. Native programs are not
// intercepted, so the clean-install test also checks its home and working tree.
const fs = require('node:fs');
const path = require('node:path');
const { syncBuiltinESMExports } = require('node:module');
const { fileURLToPath } = require('node:url');

const windows = process.platform === 'win32';
// Node 20's JS realpath mishandles extended-length drive roots. The native
// Windows implementation accepts them and still resolves junctions/symlinks.
const realpath = windows ? fs.realpathSync.native : fs.realpathSync;
const append = fs.appendFileSync;
const log = fs.openSync(process.env.BELLOX_WRITE_LOG, 'a');

function withoutWindowsNamespace(value) {
  if (!windows) return value;
  if (/^\\\\\?\\UNC\\/i.test(value)) return '\\\\' + value.slice(8);
  if (/^\\\\\?\\[a-z]:\\/i.test(value)) return value.slice(4);
  // Other device namespaces must not become relative filesystem paths.
  return value;
}

function lexical(value) {
  const resolved = path.resolve(withoutWindowsNamespace(value));
  return windows ? path.toNamespacedPath(resolved).toLowerCase() : resolved;
}

function canonical(value) {
  // Resolve ordinary and already-extended paths through the same native route,
  // including when walking back from a missing descendant beyond MAX_PATH.
  let current = path.resolve(withoutWindowsNamespace(value));
  const tail = [];
  for (;;) {
    try {
      const resolved = path.join(withoutWindowsNamespace(realpath(current)), ...tail);
      // npm's Windows rollback uses extended-length paths. Compare roots and
      // writes in the same namespace, retaining realpath's junction resolution.
      return lexical(resolved);
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      tail.unshift(path.basename(current));
      current = parent;
    }
  }
}

const configuredRoots = JSON.parse(process.env.BELLOX_WRITE_ROOTS);
const roots = configuredRoots.map(canonical);
const lexicalRoots = configuredRoots.map(lexical);
if (roots.length === 0) throw new Error('BELLOX_WRITE_ROOTS must name allowed directories');

function inside(value, allowed) {
  return allowed.some(root => value === root || value.startsWith(root + path.sep));
}

function deletedVolume(value) {
  if (!windows) return null;
  return /^([a-z]:)\\\$extend\\\$deleted\\[^\\]+(?:\\|$)/i.exec(withoutWindowsNamespace(value))?.[1].toLowerCase() ?? null;
}

function allowedDeletedPath(value, volume) {
  const original = lexical(value);
  let current = withoutWindowsNamespace(original);
  if (current.slice(0, 2) !== volume || !inside(original, lexicalRoots)) return false;
  // A POSIX deletion can move an open object to the volume's private deleted
  // directory during npm cleanup. Check its original path, but do not let this
  // exception admit a symbolic link or an ancestor that escapes the real roots.
  for (;;) {
    try {
      if (fs.lstatSync(current).isSymbolicLink()) return false;
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
    }
    const parent = path.dirname(current);
    if (parent === current) return false;
    const resolvedParent = canonical(parent);
    if (!deletedVolume(resolvedParent)) return inside(resolvedParent, roots);
    current = parent;
  }
}

function check(value) {
  if (typeof value === 'number' || value == null) return; // open() checked descriptors.
  if (value instanceof URL) value = fileURLToPath(value);
  if (Buffer.isBuffer(value)) value = value.toString();
  if (typeof value !== 'string') return; // Let Node validate unsupported inputs.
  const resolved = canonical(value);
  const volume = deletedVolume(resolved);
  if (volume ? allowedDeletedPath(value, volume) : inside(resolved, roots)) return;
  const message = `Filesystem write outside allowed roots: ${value}; resolved=${resolved}; allowed=${roots.join(', ')}`;
  append(log, `${message}\n`);
  throw Object.assign(new Error(message), { code: 'BELLOX_WRITE_OUTSIDE_HOME' });
}

function guarded(original, validate, promise = false) {
  const wrapper = promise
    ? async function (...args) { validate(args); return original.apply(this, args); }
    : function (...args) { validate(args); return original.apply(this, args); };
  // Retain native variants and util.promisify metadata without leaving a callable
  // function property as a route around the same check.
  for (const key of Reflect.ownKeys(original)) {
    if (['name', 'length', 'prototype', 'arguments', 'caller'].includes(key)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(original, key);
    if (typeof descriptor.value === 'function') descriptor.value = guarded(descriptor.value, validate, promise);
    Object.defineProperty(wrapper, key, descriptor);
  }
  return wrapper;
}

function wrap(names, validate) {
  for (const name of names) {
    for (const variant of [name, name + 'Sync']) {
      if (typeof fs[variant] === 'function') fs[variant] = guarded(fs[variant], validate);
    }
    if (typeof fs.promises[name] === 'function') fs.promises[name] = guarded(fs.promises[name], validate, true);
  }
}

wrap(['appendFile', 'chmod', 'chown', 'lchmod', 'lchown', 'lutimes', 'mkdir', 'mkdtemp',
  'rm', 'rmdir', 'truncate', 'unlink', 'utimes', 'writeFile', 'createWriteStream'], args => check(args[0]));
wrap(['copyFile', 'cp', 'symlink'], args => check(args[1]));
wrap(['rename', 'link'], args => { check(args[0]); check(args[1]); });
function checkOpen(value, flags = 'r') {
  const writes = typeof flags === 'number'
    ? Boolean(flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_APPEND))
    : /[wa+]/.test(flags);
  if (writes) check(value);
}
wrap(['open'], args => checkOpen(args[0], args[1]));
wrap(['createReadStream'], args => checkOpen(args[0], args[1]?.flags));
syncBuiltinESMExports();

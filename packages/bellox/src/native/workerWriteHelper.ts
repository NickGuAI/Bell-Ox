import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { NativeError } from './store.js';

// Shipped with the TypeScript module: never load executable code from a project,
// PATH, user Python configuration or a separately installed helper file.
const PROGRAM = String.raw`
import json, os, stat, sys, uuid

LIMIT = 2 * 1024 * 1024
class Refusal(Exception):
    def __init__(self, code='write-denied'):
        self.code = code

def emit(value):
    sys.stdout.buffer.write((json.dumps(value, ensure_ascii=False) + '\n').encode('utf-8'))
    sys.stdout.buffer.flush()

def message():
    raw = sys.stdin.buffer.readline(LIMIT + 1)
    if len(raw) > LIMIT or not raw.endswith(b'\n'):
        raise Refusal()
    return json.loads(raw.decode('utf-8'))

def safe_path(path):
    return (isinstance(path, str) and 0 < len(path) <= 512 and '\\' not in path
        and not any(ord(c) < 32 or 127 <= ord(c) <= 159 for c in path)
        and all(part and not part.startswith('.') for part in path.split('/')))

def parent(root, path):
    fd = os.open('/', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        parts = root.split('/')[1:] + path.split('/')
        leaf = parts.pop()
        for part in parts:
            if not part:
                continue
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = child
        return fd, leaf
    except BaseException:
        os.close(fd)
        raise

def contents(fd, leaf):
    try:
        file = os.open(leaf, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
    except FileNotFoundError:
        return None, 0o600
    try:
        before = os.fstat(file)
        if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or before.st_size > 65536 or before.st_uid != os.getuid():
            raise Refusal()
        chunks, size = [], 0
        while size <= 65536:
            chunk = os.read(file, 65537 - size)
            if not chunk:
                break
            chunks.append(chunk)
            size += len(chunk)
        after = os.fstat(file)
        if size != before.st_size or (before.st_size, before.st_mtime_ns, before.st_ctime_ns, before.st_nlink) != (after.st_size, after.st_mtime_ns, after.st_ctime_ns, after.st_nlink):
            raise Refusal()
        return b''.join(chunks).decode('utf-8'), stat.S_IMODE(before.st_mode) & 0o777
    finally:
        os.close(file)

def same_parent(root, path, fd):
    current, _ = parent(root, path)
    try:
        a, b = os.fstat(current), os.fstat(fd)
        if (a.st_dev, a.st_ino) != (b.st_dev, b.st_ino):
            raise Refusal()
    finally:
        os.close(current)

def main():
    if sys.platform not in ('darwin', 'linux') or not hasattr(os, 'O_NOFOLLOW') or not hasattr(os, 'O_DIRECTORY') or not all(fn in os.supports_dir_fd for fn in (os.open, os.rename, os.unlink)):
        raise Refusal('write-helper-unavailable')
    request = message()
    if not isinstance(request, dict) or set(request) - {'operation', 'root', 'paths', 'changes', 'before'}:
        raise Refusal()
    root, paths = request.get('root'), request.get('paths')
    if not isinstance(root, str) or not os.path.isabs(root) or os.path.normpath(root) != root or '\x00' in root:
        raise Refusal()
    if not isinstance(paths, list) or not 1 <= len(paths) <= 16 or not all(safe_path(p) for p in paths) or len(set(paths)) != len(paths):
        raise Refusal()
    if request.get('operation') == 'snapshot':
        snapshot = []
        for path in paths:
            fd, leaf = parent(root, path)
            try:
                snapshot.append({'path': path, 'text': contents(fd, leaf)[0]})
            finally:
                os.close(fd)
        if len(json.dumps(snapshot, ensure_ascii=False).encode('utf-8')) > 512 * 1024:
            raise Refusal()
        emit({'snapshot': snapshot})
        return
    if request.get('operation') != 'apply':
        raise Refusal()
    before, changes = request.get('before'), request.get('changes')
    if not isinstance(before, list) or len(before) != len(paths) or not all(isinstance(f, dict) and set(f) == {'path', 'text'} and f['path'] == p and (f['text'] is None or isinstance(f['text'], str)) for f, p in zip(before, paths)):
        raise Refusal()
    if not isinstance(changes, list) or len(changes) > 16 or not all(isinstance(c, dict) and set(c) == {'path', 'content'} and c['path'] in paths and isinstance(c['content'], str) and '\x00' not in c['content'] and len(c['content'].encode('utf-8')) <= 65536 for c in changes):
        raise Refusal()
    if len(set(c['path'] for c in changes)) != len(changes):
        raise Refusal()
    originals = {f['path']: f['text'] for f in before}
    opened = []
    try:
        for change in changes:
            fd, leaf = parent(root, change['path'])
            opened.append((fd, leaf, change))
        def validate():
            for fd, leaf, change in opened:
                same_parent(root, change['path'], fd)
                if contents(fd, leaf)[0] != originals[change['path']]:
                    raise Refusal('write-conflict')
        validate()
        emit({'ready': True})
        # The controller keeps its grant/PM locks and persists its journal before
        # sending this fixed acknowledgement. EOF means no writes are authorized.
        if message() != {'commit': True}:
            raise Refusal()
        validate()
        for fd, leaf, change in opened:
            temporary = '.bellox-' + uuid.uuid4().hex + '.tmp'
            created = False
            try:
                same_parent(root, change['path'], fd)
                text, mode = contents(fd, leaf)
                if text != originals[change['path']]:
                    raise Refusal('write-conflict')
                file = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode, dir_fd=fd)
                created = True
                with os.fdopen(file, 'wb') as output:
                    output.write(change['content'].encode('utf-8'))
                    output.flush()
                    os.fsync(output.fileno())
                same_parent(root, change['path'], fd)
                if contents(fd, leaf)[0] != originals[change['path']]:
                    raise Refusal('write-conflict')
                os.rename(temporary, leaf, src_dir_fd=fd, dst_dir_fd=fd)
                os.fsync(fd)
            finally:
                if created:
                    try:
                        os.unlink(temporary, dir_fd=fd)
                    except FileNotFoundError:
                        pass
        emit({'applied': True})
    finally:
        for fd, _, _ in opened:
            os.close(fd)

try:
    main()
except BaseException as error:
    emit({'error': error.code if isinstance(error, Refusal) else 'write-denied'})
    sys.exit(1)
`;

export async function requireWorkerWriteHelper(): Promise<void> {
  if (!['darwin', 'linux'].includes(process.platform)) throw new NativeError('write-helper-unavailable', 'Worker writes require macOS or Linux and /usr/bin/python3.');
  try { await access('/usr/bin/python3', constants.X_OK); }
  catch { throw new NativeError('write-helper-unavailable', 'Worker writes require an available /usr/bin/python3 interpreter. No fallback was attempted.'); }
}

/** Fixed filesystem protocol, never a user-selected executable or command. */
export async function runWorkerWriteHelper(request: { operation: 'snapshot' | 'apply'; root: string; paths: string[];
  before?: Array<{ path: string; text: string | null }>; changes?: Array<{ path: string; content: string }> },
  journal?: () => Promise<void>): Promise<unknown> {
  await requireWorkerWriteHelper();
  const input = JSON.stringify(request) + '\n';
  if (Buffer.byteLength(input) > 2 * 1024 * 1024) throw new NativeError('write-denied', 'Worker file input exceeds its bounded protocol.');
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/python3', ['-I', '-S', '-c', PROGRAM], {
      cwd: '/', shell: false, env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let settled = false, pending = '', bytes = 0, prepared = false, committed = false, result: unknown;
    const timer = setTimeout(() => fail('write-helper-failed'), 15000);
    function fail(code: string) {
      if (settled) return;
      settled = true; clearTimeout(timer); child.kill('SIGKILL'); child.stdin.destroy();
      child.stdout.destroy(); child.stderr.destroy();
      reject(new NativeError(code, code === 'write-conflict'
        ? 'A selected file changed. Keep the proposal journal and reconcile any partial application before retrying.'
        : 'The confined file helper did not confirm completion. Keep the worker and any proposal journal; do not automatically replay it.'));
    }
    function consume(line: string) {
      let value;
      try { value = JSON.parse(line); } catch { fail('write-helper-failed'); return; }
      if (!value || typeof value !== 'object' || Array.isArray(value)) { fail('write-helper-failed'); return; }
      if (value.error) { fail(['write-denied', 'write-conflict', 'write-helper-unavailable'].includes(value.error) ? value.error : 'write-helper-failed'); return; }
      if (value.ready === true && Object.keys(value).length === 1 && request.operation === 'apply' && journal && !prepared && !result) {
        prepared = true;
        void Promise.resolve().then(journal).then(() => { if (!settled) { committed = true; child.stdin.end('{"commit":true}\n'); } }, () => fail('write-journal-failed'));
      } else if (result === undefined && request.operation === 'snapshot' && Array.isArray(value.snapshot) && Object.keys(value).length === 1) {
        result = value.snapshot;
      } else if (result === undefined && committed && value.applied === true && Object.keys(value).length === 1) {
        result = true;
      } else fail('write-helper-failed');
    }
    child.on('error', () => fail('write-helper-unavailable'));
    child.stdin.on('error', () => fail('write-helper-failed'));
    child.stdout.on('error', () => fail('write-helper-failed'));
    child.stderr.on('error', () => fail('write-helper-failed'));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > 2 * 1024 * 1024) { fail('write-helper-failed'); return; }
      pending += chunk;
      let end;
      while (!settled && (end = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, end); pending = pending.slice(end + 1); consume(line);
      }
    });
    child.stderr.on('data', (chunk: Buffer) => { bytes += chunk.length; if (bytes > 2 * 1024 * 1024) fail('write-helper-failed'); });
    child.on('close', code => {
      if (settled) return;
      if (code !== 0 || pending || result === undefined) { fail('write-helper-failed'); return; }
      settled = true; clearTimeout(timer); resolve(result);
    });
    if (request.operation === 'snapshot') child.stdin.end(input); else child.stdin.write(input);
  });
}

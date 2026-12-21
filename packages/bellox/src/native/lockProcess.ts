/** Python's flock operates on the inherited open file description. The Node
 * process retains that description after this finite helper exits. Never unlock
 * it here, and never unlink the permanent guard inode. No third-party modules.
 */
export const lockProcess = String.raw`
import ctypes, fcntl, json, os, socket, stat, subprocess, sys

def emit(status, **fields):
    print(json.dumps(dict(status=status, **fields)), flush=True)

def private_file(info):
    return stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and info.st_nlink == 1 and not info.st_mode & 0o077

def boot_id():
    if sys.platform == 'linux':
        with open('/proc/sys/kernel/random/boot_id') as source:
            return source.read().strip()
    if sys.platform == 'darwin':
        return subprocess.check_output(['/usr/sbin/sysctl', '-n', 'kern.bootsessionuuid'],
            timeout=3, env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'}).decode().strip()
    raise RuntimeError('unsupported platform')

def birth(pid):
    # ESRCH is the only portable proof of absence. Permission failures stay unknown.
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return None
    if sys.platform == 'linux':
        try:
            with open('/proc/%d/stat' % pid) as source:
                raw = source.read()
        except FileNotFoundError:
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                return None
            raise RuntimeError('process identity unavailable')
        # comm can contain spaces and parentheses; fields after the last ')' start at 3.
        fields = raw[raw.rindex(')') + 2:].split()
        return fields[19]
    if sys.platform == 'darwin':
        # PROC_PIDTBSDINFO exposes start time down to microseconds. ps lstart
        # rounds to seconds and is insufficient to distinguish rapid PID reuse.
        class BsdInfo(ctypes.Structure):
            _fields_ = [(name, ctypes.c_uint32) for name in (
                'flags', 'status', 'xstatus', 'pid', 'ppid', 'uid', 'gid', 'ruid', 'rgid', 'svuid', 'svgid', 'rfu')]
            _fields_ += [('comm', ctypes.c_char * 16), ('name', ctypes.c_char * 32)]
            _fields_ += [(name, ctypes.c_uint32) for name in ('nfiles', 'pgid', 'pjobc', 'tdev', 'tpgid')]
            _fields_ += [('nice', ctypes.c_int32), ('start_sec', ctypes.c_uint64), ('start_usec', ctypes.c_uint64)]
        lib = ctypes.CDLL('/usr/lib/libproc.dylib', use_errno=True)
        lib.proc_pidinfo.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_uint64, ctypes.c_void_p, ctypes.c_int]
        lib.proc_pidinfo.restype = ctypes.c_int
        info = BsdInfo()
        size = lib.proc_pidinfo(pid, 3, 0, ctypes.byref(info), ctypes.sizeof(info))
        if size != ctypes.sizeof(info) or info.pid != pid:
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                return None
            raise RuntimeError('process identity unavailable')
        return '%d:%d' % (info.start_sec, info.start_usec)
    raise RuntimeError('unsupported platform')

def main():
    request = json.load(sys.stdin)
    path, pid = request['path'], request['pid']
    guard = os.fstat(3)
    named = os.lstat(path + '.guard')
    if not private_file(guard) or (guard.st_dev, guard.st_ino) != (named.st_dev, named.st_ino):
        emit('unsafe'); return
    try:
        fcntl.flock(3, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        emit('busy'); return
    # The guard is held through all inspection, replacement and the caller's action.
    host, boot = socket.gethostname(), boot_id()
    start = birth(pid)
    if not boot or not start or pid != os.getppid():
        emit('unavailable'); return
    previous = None
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        pass
    else:
        with os.fdopen(fd, 'rb') as source:
            info = os.fstat(source.fileno())
            if not private_file(info) or info.st_size > 4096:
                emit('unsafe'); return
            raw = source.read(4097)
        try:
            previous = json.loads(raw)
        except (ValueError, UnicodeError):
            emit('uncertain'); return
        if not isinstance(previous, dict):
            emit('uncertain'); return
        old_pid = previous.get('pid')
        if type(old_pid) is not int or old_pid <= 0:
            emit('uncertain'); return
        legacy = set(previous) in ({'pid'}, {'pid', 'startedAt'}, {'pid', 'at'})
        if legacy:
            # Older same-host files have no boot/birth identity. Reclaim only
            # ESRCH; a live (possibly reused) PID is always left alone.
            if birth(old_pid) is not None:
                emit('busy'); return
        else:
            if previous.get('version') != 1 or previous.get('kind') != 'bellox-native-lock':
                emit('uncertain'); return
            if previous.get('host') != host or previous.get('platform') != sys.platform:
                emit('uncertain'); return
            if not all(isinstance(previous.get(k), str) and previous[k] for k in ('boot', 'birth', 'token', 'startedAt')):
                emit('uncertain'); return
            if previous['boot'] == boot and birth(old_pid) == previous['birth']:
                emit('busy'); return
        # A different boot or a definitely absent/reused PID establishes parent
        # death only. The caller preserves operation receipts and uncertainty.
        current = os.lstat(path)
        if (current.st_dev, current.st_ino) != (info.st_dev, info.st_ino):
            emit('busy'); return
        # Preserve session interruption before deleting the only crash evidence.
        if request['protectInterrupted']:
            marker = path + '.interrupted'
            try:
                os.link(path, marker, follow_symlinks=False)
            except FileExistsError:
                emit('uncertain'); return
            directory = os.open(os.path.dirname(path), os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
        os.unlink(path)
    record = dict(version=1, kind='bellox-native-lock', host=host, platform=sys.platform,
        boot=boot, pid=pid, birth=start, token=request['token'], startedAt=request['startedAt'])
    temporary = path + '.' + request['token'] + '.tmp'
    try:
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, 'w') as out:
            json.dump(record, out)
            out.flush()
            os.fsync(out.fileno())
        try:
            os.link(temporary, path, follow_symlinks=False)
        except FileExistsError:
            emit('busy'); return
    finally:
        try:
            os.unlink(temporary)
        except FileNotFoundError:
            pass
    directory = os.open(os.path.dirname(path), os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)
    emit('acquired', record=record)

try:
    main()
except Exception:
    # Do not expose owner state or interpreter diagnostics in CLI errors.
    emit('unavailable')
`;

'use strict';
// Offline host boundary, derived from native/watchSchedule.test.ts's table
// fixture. Never run the account's real crontab. Product scheduling logic and
// its sanitized command environment are still exercised, without real jobs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const childProcess = require('node:child_process');
const { join, isAbsolute } = require('node:path');
const { syncBuiltinESMExports } = require('node:module');
const root = process.env.BELLOX_E2E_SCHEDULER;
assert.ok(root && isAbsolute(root));
assert.equal(process.env.BELLOX_E2E_NATIVE, '1');
const table = join(root, 'crontab');
if (process.argv[1] === __filename) {
  const args = process.argv.slice(2);
  assert.equal(args.length, 1);
  fs.appendFileSync(join(root, 'calls.jsonl'), JSON.stringify(args) + '\n');
  if (args[0] === '-l') {
    if (fs.existsSync(table)) process.stdout.write(fs.readFileSync(table, 'utf8'));
    else { process.stderr.write('crontab: no crontab for fixture\n'); process.exitCode = 1; }
  } else {
    assert.equal(args[0], '-');
    let input = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => { input += chunk; assert.ok(input.length <= 1024 * 1024); });
    process.stdin.on('end', () => fs.writeFileSync(table, input, { mode: 0o600 }));
  }
} else {
  const userInfo = os.userInfo;
  os.userInfo = function (...args) {
    const user = userInfo.apply(this, args);
    return { ...user, homedir: args[0]?.encoding === 'buffer' ? Buffer.from(process.env.HOME) : process.env.HOME };
  };
  const spawn = childProcess.spawn;
  childProcess.spawn = function (command, args, options) {
    if (command !== '/usr/bin/crontab') return spawn.call(this, command, args, options);
    assert.deepEqual(options.env, { HOME: process.env.HOME, PATH: '/usr/bin:/bin', LC_ALL: 'C' });
    assert.equal(options.shell, false);
    assert.equal(options.cwd, '/');
    // This fixture child inherits every guard even though the production cron
    // transport intentionally strips loader hooks from its native subprocess.
    return spawn.call(this, process.execPath, [__filename, ...args], { ...options, env: process.env });
  };
  syncBuiltinESMExports();
}

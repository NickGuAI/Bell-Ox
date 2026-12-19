// A stand-in for gwscli in tests. It never contacts Google.
// FAKE_GWSCLI_DIR holds scenario.json: { "<service> <tool>": reply or [reply, ...] },
// where a reply is { stdout?: string | object, stderr?: string, code?: number,
// confirm?: true, hang?: true }. The n-th call of a command gets the n-th reply
// (the last one repeats). Every call's arguments are appended to calls.jsonl.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setInterval } from 'node:timers';

const dir = process.env.FAKE_GWSCLI_DIR;
const args = process.argv.slice(2);
const command = args.slice(0, 2).join(' ');
const log = join(dir, 'calls.jsonl');
const earlier = existsSync(log)
  ? readFileSync(log, 'utf8').split('\n').filter(Boolean).filter((line) => JSON.parse(line).slice(0, 2).join(' ') === command).length
  : 0;
appendFileSync(log, `${JSON.stringify(args)}\n`);

const replies = [JSON.parse(readFileSync(join(dir, 'scenario.json'), 'utf8'))[command] ?? { stderr: `Error: unknown command "${args[1]}"`, code: 1 }].flat();
const reply = replies[Math.min(earlier, replies.length - 1)];

if (reply.hang) setInterval(() => {}, 1000);
else {
  let approved = true;
  if (reply.confirm) {
    // gwscli asks on stderr and reads the answer from stdin.
    process.stderr.write('Allow this action? [ALLOW_ONCE, DENY_ONCE]\n');
    let input = '';
    for await (const chunk of process.stdin) input += chunk;
    approved = input.includes('ALLOW_ONCE');
  }
  if (!approved) {
    process.stderr.write('Error: failed to read confirmation input from stdin: EOF\n');
    process.exitCode = 1;
  } else {
    if (reply.stdout !== undefined) process.stdout.write(typeof reply.stdout === 'string' ? reply.stdout : JSON.stringify(reply.stdout));
    if (reply.stderr) process.stderr.write(`${reply.stderr}\n`);
    process.exitCode = reply.code ?? 0;
  }
}

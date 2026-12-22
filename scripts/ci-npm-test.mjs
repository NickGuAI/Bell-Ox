// CI-only: on GitHub-hosted macOS, rerun `npm test` once when every failure is
// a lock guard finding its TCP port already taken by the shared runner.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

const PORT_BUSY = /Local lock guard 127\.0\.0\.1:\d+ is already in use/;
const TAP_RESULT = /^\s*(not )?ok \d+ - |^\s*# Subtest: /;

export function hostedMac(env) {
  return env.GITHUB_ACTIONS === 'true' && env.RUNNER_OS === 'macOS' && env.RUNNER_ENVIRONMENT === 'github-hosted';
}

const sum = (lines, pattern) => lines.reduce((total, line) => total + Number(pattern.exec(line)?.[1] ?? 0), 0);

// Splits a section into records that each start at a line matching `head`.
function records(lines, from, head, stop) {
  const found = [];
  for (let i = from; i < lines.length && !stop(lines[i]); i += 1) {
    if (head.test(lines[i])) found.push([]);
    found.at(-1)?.push(lines[i]);
  }
  return found.map((record) => record.join('\n'));
}

// True only when every failing test in node TAP, node spec and Vitest output
// is a lock guard whose TCP port was already in use, and nothing else failed.
export function onlyPortBusy(log) {
  const lines = stripVTControlCharacters(log.replace(/^\uFEFF/, '')).split(/\r?\n/)
    .map((line) => line.replace(/^\uFEFF?\d{4}-\d\d-\d\dT\S+Z ?/, ''));
  const failed = [];
  let parents = 0;
  let expected = 0;
  // node --test, TAP reporter.
  lines.forEach((line, i) => {
    if (!/^\s*not ok \d+ - /.test(line)) return;
    let end = i + 1;
    while (end < lines.length && !TAP_RESULT.test(lines[end])) end += 1;
    const block = lines.slice(i + 1, end).join('\n');
    if (/failureType: 'subtestsFailed'/.test(block)) parents += 1;
    else failed.push(block);
  });
  if (failed.length + parents < sum(lines, /^\s*# fail (\d+)/)) return false;
  // node --test, spec reporter.
  const spec = [];
  lines.forEach((line, i) => {
    if (line.trim() !== '✖ failing tests:') return;
    spec.push(...records(lines, i + 1, /^(test at |✖ )/, (next) => /^(npm (error|ERR!)|ℹ |##\[|> )/.test(next))
      .filter((record) => !/^test at [^\n]*$/.test(record)));
  });
  const specFail = sum(lines, /^ℹ fail (\d+)/);
  if (spec.length < specFail) return false;
  failed.push(...spec.filter((record) => !/\d+ subtests? failed/.test(record)));
  // Vitest.
  lines.forEach((line, i) => {
    const header = /⎯ Failed Tests (\d+) ⎯/.exec(line);
    if (!header) return;
    const vitest = records(lines, i + 1, /^\s*FAIL\s/, (next) => /^\s*(Test Files|Tests)\s/.test(next) || /⎯ Failed (Suites|Tests) \d+ ⎯/.test(next));
    if (vitest.length !== Number(header[1])) expected = Infinity;
    failed.push(...vitest);
  });
  const vitestFail = sum(lines, /^\s*Tests\s+(\d+) failed/);
  if (vitestFail > 0 && !lines.some((line) => /⎯ Failed Tests \d+ ⎯/.test(line))) return false;
  if (expected === Infinity || lines.some((line) => /⎯ (Failed Suites \d+|Unhandled Errors?) ⎯|^\s*Errors\s+\d+ errors?/.test(line))) return false;
  if (lines.some((line) => /^\s*# (cancelled|todo) [1-9]|^ℹ cancelled [1-9]/.test(line))) return false;
  return failed.length > 0 && failed.every((record) => PORT_BUSY.test(record));
}

function run() {
  return new Promise((resolve) => {
    const child = spawn('npm', ['test'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    for (const [from, to] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
      from.on('data', (chunk) => { log += chunk; to.write(chunk); });
    }
    child.on('close', (code, signal) => resolve({ code: signal ? 1 : code, log }));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const first = await run();
  if (first.code === 0) process.exit(0);
  if (!hostedMac(process.env) || !onlyPortBusy(first.log)) process.exit(first.code || 1);
  const saved = join(process.env.RUNNER_TEMP, 'npm-test-first-attempt.log');
  writeFileSync(saved, first.log);
  console.log(`::warning::npm test failed only on lock guard ports in use; first log kept at ${saved}. Retrying once.`);
  process.exit((await run()).code || 0);
}

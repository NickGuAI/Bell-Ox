import assert from 'node:assert/strict';
import { test } from 'node:test';
import { freemem, platform, totalmem } from 'node:os';
import {
  DEFAULT_RESOURCE_GUARD_LIMITS,
  decideResourceGuard as decideForPlatform,
  resolveResourceGuardLimits,
} from '../../dist/resourceGuard/index.js';

// General boundary cases model Linux; production calls must supply a platform.
const decideResourceGuard = (sample, options = {}) => decideForPlatform(sample, { platform: 'linux', ...options });

// Same receipt shape as the pinned daemon sampler; all figures are synthetic.
function reading(cpu = 25, used = 40, total = 100) {
  return {
    status: 'ok',
    sampledAt: '2026-01-01T00:00:00.000Z',
    cpu: { busyPercent: cpu, sampleWindowMs: 250 },
    loadAverage: { oneMinute: 1, fiveMinutes: 1, fifteenMinutes: 1 },
    memory: { usedBytes: used, totalBytes: total, availableBytes: total - used, swapUsedBytes: 0 },
  };
}

test('safe defaults and partial config overrides are independent', () => {
  assert.deepEqual(DEFAULT_RESOURCE_GUARD_LIMITS, { maxCpuBusyPercent: 85, maxMemoryUsedPercent: 90 });
  assert.ok(Object.isFrozen(DEFAULT_RESOURCE_GUARD_LIMITS));
  const limits = resolveResourceGuardLimits({ maxCpuBusyPercent: 70 });
  assert.deepEqual(limits, { maxCpuBusyPercent: 70, maxMemoryUsedPercent: 90 });
  limits.maxMemoryUsedPercent = 95;
  assert.equal(resolveResourceGuardLimits().maxMemoryUsedPercent, 90);
});

test('invalid config is rejected instead of disabling a limit', () => {
  for (const key of Object.keys(DEFAULT_RESOURCE_GUARD_LIMITS)) {
    for (const value of [0, -1, 101, NaN, Infinity, null, undefined, '90']) {
      assert.throws(() => resolveResourceGuardLimits({ [key]: value }), RangeError);
    }
  }
});

test('allows below or exactly at the limits, including an idle machine', () => {
  for (const sample of [reading(), reading(85, 90), reading(0, 0)]) {
    const result = decideResourceGuard(sample);
    assert.equal(result.allowed, true);
    assert.equal(result.reason, 'within-limits');
    assert.deepEqual(result.violations, []);
    assert.deepEqual(result.unavailableMetrics, []);
    assert.equal(result.sampledAt, sample.sampledAt);
  }
});

test('refuses each limit independently and reports all exceeded limits', () => {
  for (const [cpu, used, metrics] of [
    [85.01, 40, ['cpuBusyPercent']],
    [25, 90.01, ['memoryUsedPercent']],
    [95, 99, ['cpuBusyPercent', 'memoryUsedPercent']],
  ]) {
    const result = decideResourceGuard(reading(cpu, used));
    assert.equal(result.allowed, false);
    assert.equal(result.code, 'RESOURCE_LIMIT_EXCEEDED');
    assert.equal(result.retryable, true);
    assert.deepEqual(result.violations.map(v => v.metric), metrics);
    assert.equal(result.observed.cpuBusyPercent, cpu);
    assert.equal(result.observed.memoryUsedPercent, used);
    assert.match(result.message, /Session start refused: .* above limit/);
    assert.match(result.message, /CPU busy .*limit 85.00%.*memory used .*limit 90.00%/);
    assert.match(result.message, /Wait and retry, or use another machine/);
    assert.ok(!result.message.includes('\n'));
    assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  }
});

test('config overrides govern both metrics', () => {
  const sample = reading(80, 80);
  assert.equal(decideResourceGuard(sample).allowed, true);
  const result = decideResourceGuard(sample, { limits: { maxCpuBusyPercent: 75, maxMemoryUsedPercent: 70 } });
  assert.equal(result.allowed, false);
  assert.deepEqual(result.violations, [
    { metric: 'cpuBusyPercent', observedPercent: 80, limitPercent: 75 },
    { metric: 'memoryUsedPercent', observedPercent: 80, limitPercent: 70 },
  ]);
  assert.equal(decideResourceGuard(reading(95, 95), { limits: { maxCpuBusyPercent: 100, maxMemoryUsedPercent: 100 } }).allowed, true);
});

test('custom memory limits allow exact equality without percentage scaling error', () => {
  for (const maxMemoryUsedPercent of [7, 14, 28, 55.5, 90.1]) {
    const options = { limits: { maxMemoryUsedPercent } };
    assert.equal(decideResourceGuard(reading(0, maxMemoryUsedPercent), options).allowed, true);
    assert.equal(decideResourceGuard(reading(0, maxMemoryUsedPercent + 0.001), options).allowed, false);
  }
});

test('explicit override allows overload but preserves the warning and figures', () => {
  const sample = reading(99, 99);
  const result = decideResourceGuard(sample, { override: true });
  assert.equal(result.allowed, true);
  assert.equal(result.reason, 'override');
  assert.equal(result.violations.length, 2);
  assert.match(result.message, /overridden.*99.00%/);
  assert.equal(decideResourceGuard(sample, { override: false }).allowed, false);
  assert.equal(decideResourceGuard(sample, { override: 'true' }).allowed, false);
});

test('Windows receipt uses sampled CPU busy percent with no load average', () => {
  const sample = reading(95);
  sample.status = 'partial';
  sample.loadAverage = { oneMinute: null, fiveMinutes: null, fifteenMinutes: null };
  sample.memory.swapUsedBytes = null;
  const result = decideResourceGuard(sample, { platform: 'win32' });
  assert.equal(result.allowed, false);
  assert.deepEqual(result.unavailableMetrics, []);
  sample.cpu.busyPercent = 25;
  assert.equal(decideResourceGuard(sample, { platform: 'win32' }).reason, 'within-limits');
  sample.memory.usedBytes = 99;
  assert.equal(decideResourceGuard(sample, { platform: 'win32' }).allowed, false);
});

test('Linux load averages do not replace or override CPU busy percent', () => {
  const sample = reading();
  sample.loadAverage = { oneMinute: 500, fiveMinutes: 500, fifteenMinutes: 500 };
  assert.equal(decideResourceGuard(sample).allowed, true);
  sample.cpu.busyPercent = 99;
  sample.loadAverage.oneMinute = 0;
  assert.equal(decideResourceGuard(sample).allowed, false);
});

test('idle Mac cache usage cannot refuse admission, but CPU still can', () => {
  for (const used of [89.7, 90, 94.5, 99]) {
    const result = decideResourceGuard(reading(25, used), { platform: 'darwin' });
    assert.equal(result.allowed, true);
    assert.equal(result.reason, 'reading-unavailable');
    assert.equal(result.memoryCheck, 'macos-sampler-unusable');
    assert.ok(Math.abs(result.observed.memoryUsedPercent - used) < 1e-10);
    assert.deepEqual(result.unavailableMetrics, ['memoryUsedPercent']);
    assert.match(result.message, /macOS total-minus-free memory includes cache/);
    assert.match(result.message, /until the sampler is corrected/);
    const busy = decideResourceGuard(reading(95, used), { platform: 'darwin' });
    assert.equal(busy.allowed, false);
    assert.deepEqual(busy.violations.map(v => v.metric), ['cpuBusyPercent']);
  }
});

test('Linux and Windows continue enforcing the memory limit', () => {
  for (const platform of ['linux', 'win32']) {
    const result = decideResourceGuard(reading(25, 94.5), { platform });
    assert.equal(result.allowed, false);
    assert.equal(result.memoryCheck, 'enforced');
    assert.deepEqual(result.violations.map(v => v.metric), ['memoryUsedPercent']);
  }
});

test('CI host total/free reading obeys platform memory policy', { skip: !['darwin', 'linux', 'win32'].includes(platform()) }, () => {
  // Real host memory with an idle CPU fixture isolates this policy. This is
  // test input, not another production sampler.
  const total = totalmem();
  const used = total - Math.min(total, freemem());
  const result = decideResourceGuard(reading(0, used, total), { platform: platform() });
  assert.equal(result.allowed, platform() === 'darwin' || used / total <= 0.9);
  if (platform() === 'darwin') assert.equal(result.memoryCheck, 'macos-sampler-unusable');
});

test('a failed reading fails open with an explicit warning', () => {
  const failed = reading(null, null, null);
  failed.status = 'failed';
  for (const sample of [null, failed]) {
    const result = decideResourceGuard(sample);
    assert.equal(result.allowed, true);
    assert.equal(result.reason, 'reading-unavailable');
    assert.deepEqual(result.unavailableMetrics, ['cpuBusyPercent', 'memoryUsedPercent']);
    assert.match(result.message, /warning: unavailable metrics were not checked/);
  }
  assert.equal(decideResourceGuard(null, { override: true }).reason, 'override');
});

test('a partial reading still refuses any known overloaded metric', () => {
  for (const sample of [reading(null, 99), reading(99, null)]) {
    sample.status = 'partial';
    const result = decideResourceGuard(sample);
    assert.equal(result.allowed, false);
    assert.equal(result.violations.length, 1);
    assert.equal(result.unavailableMetrics.length, 1);
    assert.match(result.message, /warning/);
  }
  assert.equal(decideResourceGuard(reading(null)).reason, 'reading-unavailable');
});

test('invalid measurements are unavailable, never healthy zeros or false overloads', () => {
  for (const value of [NaN, Infinity, -1, 101]) {
    assert.equal(decideResourceGuard(reading(value)).observed.cpuBusyPercent, null);
  }
  for (const [used, total] of [[1, 0], [101, 100], [-1, 100], [1, -1], [NaN, 100], [1, Infinity], [null, 100], [1, null]]) {
    const result = decideResourceGuard(reading(25, used, total));
    assert.equal(result.allowed, true);
    assert.equal(result.observed.memoryUsedPercent, null);
    assert.equal(result.reason, 'reading-unavailable');
  }
});

test('decision is deterministic and does not mutate injected inputs', () => {
  const sample = reading(99, 99);
  const options = { limits: { maxCpuBusyPercent: 75 } };
  const before = JSON.stringify({ sample, options });
  assert.deepEqual(decideResourceGuard(sample, options), decideResourceGuard(sample, options));
  assert.equal(JSON.stringify({ sample, options }), before);
});

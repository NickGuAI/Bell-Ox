/** Structural subset of the existing daemon's host-resource receipt. No sampling here. */
export type ResourceReading = {
  status: 'ok' | 'partial' | 'failed';
  sampledAt: string;
  cpu: { busyPercent: number | null; sampleWindowMs: number };
  memory: { usedBytes: number | null; totalBytes: number | null };
};

export type ResourceGuardLimits = {
  maxCpuBusyPercent: number;
  maxMemoryUsedPercent: number;
};

export const DEFAULT_RESOURCE_GUARD_LIMITS: Readonly<ResourceGuardLimits> = Object.freeze({
  maxCpuBusyPercent: 85,
  maxMemoryUsedPercent: 90,
});

/** Configuration is explicit; invalid limits must not silently disable protection. */
export function resolveResourceGuardLimits(
  overrides: Partial<ResourceGuardLimits> = {},
): ResourceGuardLimits {
  const limits = { ...DEFAULT_RESOURCE_GUARD_LIMITS, ...overrides };
  for (const key of ['maxCpuBusyPercent', 'maxMemoryUsedPercent'] as const) {
    const value = limits[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 100) {
      throw new RangeError(`resourceGuard.${key} must be a finite percentage greater than 0 and at most 100`);
    }
  }
  return limits;
}

export type ResourceMetric = 'cpuBusyPercent' | 'memoryUsedPercent';
export type ResourceGuardPlatform = 'linux' | 'darwin' | 'win32';
export type ResourceViolation = {
  metric: ResourceMetric;
  observedPercent: number;
  limitPercent: number;
};

type DecisionDetails = {
  platform: ResourceGuardPlatform;
  memoryCheck: 'enforced' | 'unavailable' | 'macos-sampler-unusable';
  sampledAt: string | null;
  readingStatus: ResourceReading['status'];
  observed: Record<ResourceMetric, number | null>;
  limits: ResourceGuardLimits;
  violations: ResourceViolation[];
  unavailableMetrics: ResourceMetric[];
  message: string;
};

/** Serializable refusal: preserve the code and measurements across RPC/CLI boundaries. */
export type ResourceGuardRefusal = DecisionDetails & {
  allowed: false;
  code: 'RESOURCE_LIMIT_EXCEEDED';
  retryable: true;
};

export type ResourceGuardDecision = ResourceGuardRefusal | (DecisionDetails & {
  allowed: true;
  reason: 'within-limits' | 'reading-unavailable' | 'override';
});

function validPercent(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
}

function memoryUsedRatio(reading: ResourceReading | null): number | null {
  const used = reading?.memory.usedBytes;
  const total = reading?.memory.totalBytes;
  if (typeof used !== 'number' || typeof total !== 'number'
    || !Number.isFinite(used) || !Number.isFinite(total)
    || total <= 0 || used < 0 || used > total) return null;
  return used / total;
}

function percent(value: number | null): string {
  return value === null ? 'unavailable' : `${value.toFixed(2)}%`;
}

/**
 * Pure admission policy for a fresh receipt from sampleHostResourceUsage().
 * CPU busy percentage works on Linux, macOS and Windows; load average is unused.
 * A missing metric fails open, but never hides an available overloaded metric.
 */
export function decideResourceGuard(
  reading: ResourceReading | null,
  options: { platform: ResourceGuardPlatform; limits?: Partial<ResourceGuardLimits>; override?: boolean },
): ResourceGuardDecision {
  const limits = resolveResourceGuardLimits(options.limits);
  const cpu = reading?.cpu.busyPercent;
  const memoryRatio = memoryUsedRatio(reading);
  const observed = {
    cpuBusyPercent: validPercent(cpu) ? cpu : null,
    memoryUsedPercent: memoryRatio === null ? null : memoryRatio * 100,
  };
  const violations: ResourceViolation[] = [];
  const unavailableMetrics: ResourceMetric[] = [];
  const memoryCheck = options.platform === 'darwin'
    ? 'macos-sampler-unusable' as const
    : memoryRatio === null ? 'unavailable' as const : 'enforced' as const;
  for (const [metric, limitPercent] of [
    ['cpuBusyPercent', limits.maxCpuBusyPercent],
    ['memoryUsedPercent', limits.maxMemoryUsedPercent],
  ] as const) {
    const value = observed[metric];
    if (value === null || (metric === 'memoryUsedPercent' && memoryCheck === 'macos-sampler-unusable')) unavailableMetrics.push(metric);
    // Compare memory ratios before scaling: e.g. 7 / 100 * 100 is slightly > 7.
    else if (metric === 'memoryUsedPercent'
      ? memoryRatio !== null && memoryRatio > limitPercent / 100
      : value > limitPercent) violations.push({ metric, observedPercent: value, limitPercent });
  }
  const measurements = `CPU busy ${percent(observed.cpuBusyPercent)} (limit ${percent(limits.maxCpuBusyPercent)}); memory used ${percent(observed.memoryUsedPercent)} (limit ${percent(limits.maxMemoryUsedPercent)})`;
  const warning = memoryCheck === 'macos-sampler-unusable'
    ? '; warning: macOS total-minus-free memory includes cache and cannot refuse starts until the sampler is corrected'
    : unavailableMetrics.length ? '; warning: unavailable metrics were not checked' : '';
  const details = {
    platform: options.platform,
    memoryCheck,
    sampledAt: reading?.sampledAt ?? null,
    readingStatus: reading?.status ?? 'failed' as const,
    observed,
    limits,
    violations,
    unavailableMetrics,
  };
  if (options.override === true) {
    return { ...details, allowed: true, reason: 'override', message: `Resource guard overridden: ${measurements}${warning}.` };
  }
  if (violations.length) {
    const exceeded = violations.map(({ metric }) => metric === 'cpuBusyPercent' ? 'CPU' : 'memory').join(' and ');
    return {
      ...details,
      allowed: false,
      code: 'RESOURCE_LIMIT_EXCEEDED',
      retryable: true,
      message: `Session start refused: ${exceeded} above limit; ${measurements}${warning}. Wait and retry, or use another machine.`,
    };
  }
  return {
    ...details,
    allowed: true,
    reason: unavailableMetrics.length ? 'reading-unavailable' : 'within-limits',
    message: `Session start allowed: ${measurements}${warning}.`,
  };
}

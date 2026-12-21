import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { decideResourceGuard, type ResourceGuardDecision, type ResourceGuardLimits, type ResourceReading } from '../resourceGuard/index.js';
import { NativeError } from './store.js';

export class NativeResourceError extends NativeError {
  readonly retryable = true;
  constructor(readonly resourceGuard: ResourceGuardDecision) {
    super('RESOURCE_LIMIT_EXCEEDED', resourceGuard.message);
  }
}

async function limits(home: string): Promise<Partial<ResourceGuardLimits> | undefined> {
  let file;
  try { file = await open(join(home, 'settings.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new NativeError('resource-config', 'Cannot safely read resource guard settings.');
  }
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 256 * 1024 || (process.getuid && stat.uid !== process.getuid()) || (stat.mode & 0o022)) throw new Error();
    const buffer = Buffer.alloc(256 * 1024 + 1);
    let bytes = 0;
    while (bytes < buffer.length) {
      const read = await file.read(buffer, bytes, buffer.length - bytes);
      if (!read.bytesRead) break;
      bytes += read.bytesRead;
    }
    if (bytes === buffer.length) throw new Error();
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytes)));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    const configured = (value as { resourceGuard?: unknown }).resourceGuard;
    if (configured === undefined) return undefined;
    if (!configured || typeof configured !== 'object' || Array.isArray(configured)
      || Object.keys(configured).some(key => !['maxCpuBusyPercent', 'maxMemoryUsedPercent'].includes(key))) throw new Error();
    return configured as Partial<ResourceGuardLimits>;
  } catch { throw new NativeError('resource-config', 'Invalid resource guard settings; no native process was started.'); }
  finally { await file.close(); }
}

/** Call immediately BEFORE every native launch, including a resumed PM turn.
 * Uses the existing admission policy and native ESM host sampling, without a daemon or overrides.
 * An unavailable metric retains the existing warning/fail-open policy.
 */
export async function guardNativeLaunch(home: string, dependencies: {
  sample?: () => Promise<ResourceReading>;
  report?: (decision: ResourceGuardDecision) => void;
} = {}): Promise<ResourceGuardDecision> {
  if (process.platform !== 'linux' && process.platform !== 'darwin') {
    throw new NativeError('unsupported-platform', 'Native resource admission supports Linux and macOS.');
  }
  const configured = await limits(home);
  const sample = dependencies.sample ?? (async () => {
    const { sampleNativeResources } = await import('./resourceSampler.js');
    return sampleNativeResources();
  });
  const reading = await sample().catch(() => null);
  let decision: ResourceGuardDecision;
  try { decision = decideResourceGuard(reading, { platform: process.platform, limits: configured }); }
  catch { throw new NativeError('resource-config', 'Invalid resource guard limits; no native process was started.'); }
  dependencies.report?.(decision);
  if (!decision.allowed) throw new NativeResourceError(decision);
  if (decision.unavailableMetrics.length && !dependencies.report) process.stderr.write(`${decision.message}\n`);
  return decision;
}

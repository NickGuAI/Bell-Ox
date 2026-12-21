import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { cpus, freemem, totalmem } from 'node:os';
import { promisify } from 'node:util';
import type { ResourceReading } from '../resourceGuard/index.js';

// Native ESM has no daemon/alias loader. Use the same 250 ms CPU deltas and
// available-memory accounting as daemon/hostResourceUsage, with no daemon imports.
const snapshot = () => {
  const cores = cpus();
  if (!cores.length) throw new Error('CPU unavailable');
  return cores.reduce((all, core) => ({ idle: all.idle + core.times.idle,
    total: all.total + Object.values(core.times).reduce((sum, value) => sum + value, 0) }), { idle: 0, total: 0 });
};
export function macAvailableMemory(source: string): number | null {
  const pageSize = Number(/^Mach Virtual Memory Statistics: \(page size of (\d+) bytes\)/m.exec(source)?.[1]);
  if (!Number.isSafeInteger(pageSize) || pageSize <= 0) return null;
  let pages = 0;
  for (const name of ['free', 'inactive', 'speculative']) {
    const matches = [...source.matchAll(new RegExp(`^Pages ${name}:\\s+(\\d+)\\.\\s*$`, 'gm'))];
    const count = Number(matches[0]?.[1]);
    if (matches.length !== 1 || !Number.isSafeInteger(count) || count < 0) return null;
    pages += count;
  }
  return Number.isSafeInteger(pages * pageSize) ? pages * pageSize : null;
}
export async function sampleNativeResources(): Promise<ResourceReading> {
  let busyPercent: number | null = null;
  try {
    const start = snapshot();
    await new Promise(resolve => setTimeout(resolve, 250));
    const end = snapshot();
    const total = end.total - start.total;
    const idle = end.idle - start.idle;
    if (total > 0 && idle >= 0) busyPercent = Math.round(Math.max(0, Math.min(100, (total - idle) / total * 100)) * 100) / 100;
  } catch { /* Explicit unavailable metric; policy owns admission. */ }
  let total: number | null = null;
  let available: number | null = null;
  try {
    total = totalmem();
    if (process.platform === 'darwin') {
      const { stdout } = await promisify(execFile)('/usr/bin/vm_stat', [], { encoding: 'utf8', timeout: 1000, maxBuffer: 64 * 1024 });
      available = macAvailableMemory(stdout);
      if (available !== null && available > total) available = null;
    } else {
      available = freemem();
      try {
        const source = await readFile('/proc/meminfo', 'utf8');
        const field = (name: string) => new RegExp(`^${name}:\\s+(\\d+)\\s+kB$`, 'm').exec(source)?.[1];
        const size = field('MemTotal'); const free = field('MemAvailable');
        if (size !== undefined) total = Number(size) * 1024;
        if (free !== undefined) available = Number(free) * 1024;
      } catch { /* Same portable fallback as the existing Linux sampler. */ }
    }
  } catch { available = null; }
  if (total !== null && (!Number.isFinite(total) || total <= 0)) total = null;
  if (available !== null && (!Number.isFinite(available) || available < 0)) available = null;
  const used = total === null || available === null ? null : Math.max(0, total - Math.min(total, available));
  return { status: busyPercent !== null && used !== null ? 'ok' : busyPercent === null && used === null ? 'failed' : 'partial',
    sampledAt: new Date().toISOString(), cpu: { busyPercent, sampleWindowMs: 250 }, memory: { totalBytes: total, usedBytes: used } };
}

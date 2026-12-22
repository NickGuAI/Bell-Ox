/** Compare and replace role memory under the same locks used by Hub activity. */
import { listNativeProjectManagers } from '../native/roleCommands.js';
import { nativeMemoryRoleId } from '../native/roleMemory.js';
import { withSessionLock } from '../native/store.js';
import { writeNativeFile } from '../native/nativeMemoryFiles.js';
import { rolePaths } from './roles.js';
import { LAYERS, memoryOptIn, noSecretsInMemory, snapshot, topicError, type MemorySnapshot } from './topics.js';

export interface MemoryWriteIO {
  beforeReplace?: () => Promise<void>;
  writeMemory?: (path: string, text: string, phase: 'write' | 'rollback') => Promise<void>;
}

export async function replaceMemory(home: string, before: MemorySnapshot[], after: MemorySnapshot[], io: MemoryWriteIO = {}): Promise<void> {
  if (before.length !== after.length || new Set(before.map(memory => memory.id)).size !== before.length
    || before.some((memory, i) => memory.id !== after[i]?.id)) throw topicError('memory-plan-invalid', 'Memory replacement owners do not match.');
  for (const memory of after) for (const layer of LAYERS) noSecretsInMemory(memory[layer]);
  const owners = new Map<string, string>();
  for (const role of await listNativeProjectManagers(home)) owners.set(nativeMemoryRoleId(role.projectId!), role.projectId!);
  const opt = await memoryOptIn(home, true);
  for (const label of opt?.labels ?? []) if (label.startsWith('pm/')) owners.set(nativeMemoryRoleId(label.slice(3)), label.slice(3));
  const locks = [...new Set(before.map(memory => {
    if (memory.id === 'oldblue') return undefined;
    if (/^pm-[a-f0-9]{64}$/.test(memory.id)) {
      const project = owners.get(memory.id);
      if (!project) throw topicError('memory-owner-unknown', 'The saved project for this memory role is unavailable. No memory was replaced.');
      return project;
    }
    return memory.id;
  }))].sort((a, b) => a === undefined ? 1 : b === undefined ? -1 : a.localeCompare(b));
  const write = io.writeMemory ?? ((path: string, text: string) => writeNativeFile(path, text));
  const apply = async () => {
    for (const memory of before) {
      const current = await snapshot(home, memory.id);
      if (LAYERS.some(layer => current[layer] !== memory[layer])) throw topicError('memory-changed', 'Memory changed during maintenance. No replacement was made.');
    }
    await io.beforeReplace?.();
    const written: { path: string; before: string }[] = [];
    try {
      for (let i = 0; i < before.length; i++) for (const layer of LAYERS) {
        if (before[i]![layer] === after[i]![layer]) continue;
        const path = rolePaths(home, before[i]!.id)[layer];
        // Include the currently attempted path: a writer may rename successfully
        // and then lose its response. Rollback restores that file as well.
        written.push({ path, before: before[i]![layer] });
        await write(path, after[i]![layer], 'write');
      }
    } catch {
      let failed = false;
      for (const file of written.reverse()) {
        try { await write(file.path, file.before, 'rollback'); } catch { failed = true; }
      }
      if (failed) throw topicError('memory-rollback-failed', 'Memory replacement and rollback could not be completed. Keep the held run and inspect both layers before recovery.');
      throw topicError('memory-write-failed', 'Memory replacement failed. Both original layers were restored.');
    }
  };
  const locked = (index: number): Promise<void> => index >= locks.length ? apply()
    : withSessionLock(home, locks[index], () => locked(index + 1));
  await locked(0);
}

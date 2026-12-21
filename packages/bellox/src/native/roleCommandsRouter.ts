import { handleNativeRoleCommand, isNativeRoleCommand } from './roleCommands.js';

/** Full argv. Undefined means the caller still owns this command. No runtime
 * configuration, auth, daemon or argument logger is imported for data-only work.
 * The public launcher can call this before loading the legacy CLI bundle. */
export async function handleStandaloneCommand(args: readonly string[]): Promise<number | undefined> {
  if (isNativeRoleCommand(args)) return handleNativeRoleCommand(args);
  if (args[0] === 'hub' && args[1] === 'watch') {
    const { handleNativeWatch } = await import('./watch.js');
    return handleNativeWatch(args);
  }
  if (args[0] === 'worker') {
    const { handleWorkerCommand } = await import('./workerCommand.js');
    return handleWorkerCommand(args);
  }
  if (args[0] === 'cowork' && args[1] === 'serve') {
    if (args.length !== 2) {
      console.error('Use bellox cowork serve.');
      return 2;
    }
    const { serveCowork } = await import('./coworkPlugin.js');
    await serveCowork();
    return 0;
  }
  if (args[0] === 'artifact') {
    const { handleArtifactCommand } = await import('../artifacts/index.js');
    return handleArtifactCommand(args.slice(1));
  }
  if (['drive', 'hub', 'access', 'integration', 'tracker'].includes(args[0] ?? '')) {
    try {
      const options = args.slice(1);
      if (args[0] === 'access') {
        const { handleAccessCommand } = await import('../commands/access.js');
        return await handleAccessCommand(options);
      }
      if (args[0] === 'hub') {
        const { handleHubCommand } = await import('../commands/hub.js');
        return await handleHubCommand(options);
      }
      if (args[0] === 'drive') {
        const { handleDriveCommand } = await import('../commands/drive.js');
        await handleDriveCommand(options);
      } else {
        const { handleIntegrationCommand, handleTrackerCommand } = await import('../commands/setup.js');
        await (args[0] === 'integration' ? handleIntegrationCommand : handleTrackerCommand)(options);
      }
      return Number(process.exitCode ?? 0);
    } catch (error) {
      const { default: chalk } = await import('chalk');
      console.error(chalk.red('Error:'), error instanceof Error ? error.message : 'Unknown error');
      return 1;
    }
  }
  if (args[0] === 'credentials') {
    const { handleCredentialsCommand } = await import('../credentials/command.js');
    return handleCredentialsCommand(args.slice(1));
  }
  if (args[0] === 'archive') {
    const { handleArchiveCommand } = await import('../archive/command.js');
    return handleArchiveCommand(args.slice(1));
  }
  if (args[0] === 'backup') {
    const { handleBackupCommand } = await import('../backup/command.js');
    return handleBackupCommand(args.slice(1));
  }
  if (args[0] === 'memory') {
    try {
      const { handleMemoryCommand } = await import('../commands/memory.js');
      return await handleMemoryCommand(args.slice(1));
    } catch (cause) {
      const { MemoryJobError } = await import('../memory/jobs.js');
      const { NativeError } = await import('./store.js');
      const { RoleMemoryError } = await import('../memory/roles.js');
      const known = cause instanceof MemoryJobError || cause instanceof NativeError || cause instanceof RoleMemoryError;
      const code = known ? cause.code : 'failed';
      const message = known ? cause.message : 'The memory command failed. Saved memory was kept.';
      // Argument-parser errors may contain user input. These go only to the
      // invoking terminal, never through the general CLI logger.
      if (args.includes('--json')) console.log(JSON.stringify({ error: message, code }));
      else console.error(message);
      return code === 'bad-arguments' || code === 'usage' || code === 'invalid-role' ? 2 : 1;
    }
  }
  return undefined;
}

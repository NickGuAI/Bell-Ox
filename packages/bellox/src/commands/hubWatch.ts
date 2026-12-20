import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { z } from 'zod';

import { configuration } from '@/configuration';
import { createGwscli, type Gwscli } from '@/google/gwscli';
import { createWorkspace } from '@/google/workspace';
import { packageRoot } from '@/memory/jobs';
import { ensureHubWatchAutomation, findHubOldBlue, inspectHubSession, sendHubMessage } from './hubWatchRuntime';

export const HUB_WATCH_HELP = `bellox hub watch - Relay allowed Hub comments to OldBlue and project managers

Usage:
  bellox hub watch [--json]
      Ensure one automation that checks the Hub every minute.
  bellox hub watch --once [--json]
      Process new comments and pending session answers once.

Requires a saved Hub and its allowed-authors list. Projects-tab comments use
the account's existing OldBlue; project tabs use their saved manager routes.
Uses Python 3.9 or later and the existing comment watcher on Linux/macOS.
If the Hub is absent or its copy is incomplete, nothing runs until it is ready.
Only allowed authors reach agents. Answers go back to the same comment thread.
The watcher asks each manager for a marked answer and posts it itself; the
manager must not also post a reply. Incomplete answers remain pending.
`;

const hubSchema = z.object({ id: z.string().min(1), account: z.string().min(1), filled: z.boolean() });
const accessSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), value: z.object({ authors: z.array(z.string().min(1)), hub: hubSchema.optional() }) }),
  z.object({ ok: z.literal(false), error: z.object({ kind: z.string().min(1), message: z.string().min(1), hint: z.string().min(1) }) }),
]);
const managerSchema = z.object({
  projectName: z.string().min(1),
  id: z.string().min(1), sessionId: z.string().min(1), hubTabId: z.string().min(1),
  hubAccount: z.string().min(1), hubDocumentId: z.string().min(1),
});
export interface HubWatchReaders {
  readHub(home: string): Promise<unknown>;
  readAllowedAuthors(home: string, gwscli: Gwscli): Promise<unknown>;
  readProjectManagers(home: string): Promise<unknown>;
}

class HubWatchAccessError extends Error {
  constructor(readonly kind: string, message: string, readonly hint: string) {
    super(message);
    this.name = 'HubWatchAccessError';
  }
}

// Load the owner's reader directly. A missing module/export must never fall
// back to a CLI command, where an unknown command could start the default agent.
export async function readHubAllowedAuthors(home: string, gwscli: Gwscli,
  load: () => Promise<unknown> = () => import(pathToFileURL(join(packageRoot(), 'dist', 'google', 'access.js')).href),
): Promise<unknown> {
  let module: { readAllowedAuthors?: HubWatchReaders['readAllowedAuthors'] } | undefined;
  try { module = await load() as typeof module; }
  catch { /* Report an actionable error without exposing loader paths. */ }
  if (typeof module?.readAllowedAuthors !== 'function') {
    throw new HubWatchAccessError('access-reader-unavailable', 'The Hub allowed-author reader is unavailable.',
      'Install a BellOx build that includes the shared access reader, then retry.');
  }
  return module.readAllowedAuthors(home, gwscli);
}

// No second reader of google/hub.json or pm/*.json lives here.
export const hubWatchReaders: HubWatchReaders = {
  readHub: async (home) => {
    const hub = await import(pathToFileURL(join(packageRoot(), 'dist', 'google', 'hub.js')).href) as {
      readHub(home: string): Promise<unknown>;
    };
    return hub.readHub(home);
  },
  readAllowedAuthors: readHubAllowedAuthors,
  readProjectManagers: async (home) => {
    // The PM module is separately built and shipped by its owner. Loading it
    // here keeps watch help usable before that parallel feature is installed.
    const records = await import(pathToFileURL(join(packageRoot(), 'dist', 'pm', 'records.js')).href) as {
      readProjectManagers(home: string): Promise<unknown>;
    };
    return records.readProjectManagers(home);
  },
};

export interface HubWatchDependencies {
  readers: HubWatchReaders;
  google(account: string): Gwscli;
  send: typeof sendHubMessage;
  inspect: typeof inspectHubSession;
  oldblue?: typeof findHubOldBlue;
  schedule: typeof ensureHubWatchAutomation;
}

const dependencies: HubWatchDependencies = {
  readers: hubWatchReaders,
  google: (account) => createGwscli({ account, timeoutMs: 15_000 }),
  send: sendHubMessage, inspect: inspectHubSession, oldblue: findHubOldBlue, schedule: ensureHubWatchAutomation,
};

export function hubWatchMethods(home: string, deps: HubWatchDependencies = dependencies) {
  let google: Gwscli | undefined;
  let hubId: string | undefined;
  return async (method: string, params: unknown): Promise<unknown> => {
    if (method === 'snapshot' || method === 'schedule') {
      google = undefined;
      hubId = undefined;
      const savedHub = await deps.readers.readHub(home);
      if (savedHub === undefined) return { hub: null, reason: 'not-created' };
      const hub = hubSchema.parse(savedHub);
      if (!hub.filled) return { hub: null, reason: 'incomplete' };
      const selectedGoogle = deps.google(hub.account);
      let access;
      try { access = accessSchema.safeParse(await deps.readers.readAllowedAuthors(home, selectedGoogle)); }
      catch (error) {
        if (error instanceof HubWatchAccessError) throw error;
        throw new HubWatchAccessError('access-read-failed', 'The Hub allowed-author lookup failed.',
          'Check the Hub and Google setup, then retry.');
      }
      if (!access.success) {
        throw new HubWatchAccessError('invalid-access-result', 'The Hub allowed-author reader returned an invalid result.',
          'Install matching BellOx Hub and access modules, then retry.');
      }
      if (!access.data.ok) {
        const { kind, message, hint } = access.data.error;
        if (kind === 'no-hub') return { hub: null, reason: 'unavailable' };
        throw new HubWatchAccessError(kind, message, hint);
      }
      const accessHub = access.data.value.hub;
      if (accessHub && (!accessHub.filled || accessHub.id !== hub.id || accessHub.account.toLowerCase() !== hub.account.toLowerCase())) {
        throw new HubWatchAccessError('hub-changed', 'The Hub changed during allowed-author lookup.',
          'Retry so the author list and comments come from the same Hub.');
      }
      if (method === 'schedule') return deps.schedule(home);
      const allowedAuthors = access.data.value.authors;
      const projectManagers = z.array(managerSchema).parse(await deps.readers.readProjectManagers(home))
        .filter(pm => pm.hubDocumentId === hub.id && pm.hubAccount.toLowerCase() === hub.account.toLowerCase());
      if (new Set(projectManagers.map((pm) => pm.hubTabId)).size !== projectManagers.length) {
        throw new Error('Two project managers claim the same Hub tab. Fix the PM records before watching.');
      }
      const result = await selectedGoogle.call('docs', 'read_doc', { documentId: hub.id, commentsIncluded: true });
      if (!result.ok) throw new Error(`${result.error.message} ${result.error.hint}`);
      const document = z.object({ content: z.record(z.string(), z.unknown()) }).parse(result.value).content;
      google = selectedGoogle;
      hubId = hub.id;
      return { hub, allowedAuthors, projectManagers, document };
    }
    if (!google || !hubId) throw new Error('Read the Hub before relaying a comment.');
    if (method === 'oldblue') {
      if (!deps.oldblue) throw new Error('The OldBlue reader is unavailable.');
      return z.object({ sessionId: z.string().trim().min(1) }).parse(await deps.oldblue());
    }
    if (method === 'send') return deps.send(z.object({ sessionId: z.string(), messageId: z.string(), text: z.string() }).parse(params));
    if (method === 'inspect') return deps.inspect(z.object({ sessionId: z.string() }).parse(params).sessionId);
    if (method === 'reply') {
      const input = z.object({ documentId: z.literal(hubId), commentId: z.string(), content: z.string() }).parse(params);
      const result = await createWorkspace(google).docs.reply(input.documentId, input.commentId, input.content);
      if (!result.ok) throw new Error(`${result.error.message} ${result.error.hint}`);
      return result.value;
    }
    throw new Error('Unknown Hub watcher operation.');
  };
}

/** Python keeps the existing watcher lock/state; Node uses the shared owners. */
export function runHubWatchDriver(home: string, once: boolean, call = hubWatchMethods(home)): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.BELLOX_PYTHON || 'python3', ['-B', join(packageRoot(), 'hub', 'scripts', 'watch_runtime.py'),
      '--state-dir', join(home, 'hub', 'watch'), ...(once ? [] : ['--schedule'])], { stdio: ['pipe', 'pipe', 'pipe'] });
    let result: unknown;
    let failure: Error | undefined;
    let chain = Promise.resolve();
    const timer = setTimeout(() => {
      failure = new Error('Hub watcher did not finish in time.');
      // Keep Python's lock until an in-flight send/post/create has finished.
      // Killing it first would let another pass repeat that uncertain write.
      void chain.finally(() => child.kill('SIGTERM'));
    }, 60_000);
    child.stdin.on('error', () => {}); // Python may expire while an operation is finishing.
    child.stderr.resume(); // A child traceback can contain comment text; do not surface it.
    const lines = createInterface({ input: child.stdout });
    lines.on('line', (line) => {
      chain = chain.then(async () => {
        const value = JSON.parse(line) as { id?: number; method?: string; params?: unknown; result?: unknown; error?: string };
        if (value.method) {
          if (failure) { child.kill('SIGTERM'); return; }
          let response;
          try { response = { id: value.id, result: await call(value.method, value.params) }; }
          catch (error) {
            // Preserve the shared reader's structured diagnosis for the CLI
            // and automation history; other callback failures remain redacted.
            if (error instanceof HubWatchAccessError) failure ??= error;
            response = { id: value.id, error: `Hub ${value.method} operation failed; check setup and retry.` };
          }
          if (!child.stdin.destroyed) child.stdin.write(`${JSON.stringify(response)}\n`);
        } else if (value.error) failure ??= new Error(value.error);
        else result = value.result;
      }).catch(() => { failure = new Error('The Hub watcher returned invalid output.'); child.kill('SIGTERM'); });
    });
    child.on('error', () => { clearTimeout(timer); reject(new Error('Hub watch needs Python 3.9 or later as python3 (or BELLOX_PYTHON).')); });
    child.on('close', (code) => {
      clearTimeout(timer);
      void chain.then(() => failure || code !== 0 || result === undefined
        ? reject(failure ?? new Error('Hub watcher failed; pending work is kept for the next run.')) : resolve(result));
    });
  });
}

export async function handleHubWatchCommand(args: string[], home = configuration.happyHomeDir, run = runHubWatchDriver): Promise<number> {
  const json = args.includes('--json');
  try {
    if (args.includes('--help') || args.includes('-h')) { console.log(HUB_WATCH_HELP); return 0; }
    const { values } = parseArgs({ args, options: { once: { type: 'boolean' }, json: { type: 'boolean' } } });
    const result = await run(home, values.once === true);
    console.log(JSON.stringify(result, null, json ? undefined : 2));
    const { ignored, errors, skipped, message: notice } = (result as {
      ignored?: unknown[]; errors?: unknown[]; skipped?: unknown; message?: unknown;
    } | null) ?? {};
    // Exec automations retain stderr in their history and discard stdout.
    // Audit identifiers/reasons only, never comment or answer text.
    if (ignored?.length || errors?.length) console.error(JSON.stringify({ ignored, errors }));
    if (skipped === 'no-hub' && typeof notice === 'string') console.error(notice);
    return Array.isArray(errors) && errors.length > 0 ? 1 : 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Hub watcher failed.';
    const detail = error instanceof HubWatchAccessError ? { kind: error.kind, hint: error.hint } : {};
    const notice = detail.hint ? `${message} ${detail.hint}` : message;
    console.log(json ? JSON.stringify({ error: message, ...detail }) : notice);
    console.error(notice);
    return 1;
  }
}

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { installedNativeProviders, selectNativeProvider, type NativeProvider } from './claudeProvider.js';
import { NativeError, readSession } from './store.js';

export interface SetupPrompts {
  ask: (text: string) => Promise<string>;
  notice: (text: string) => void;
}

interface GuidedSetupDependencies extends Partial<SetupPrompts> {
  providers?: () => NativeProvider[];
  run?: (command: string, args: string[], interactive: boolean) => Promise<boolean>;
}

/** Open readline only for a question; provider sign-in owns stdin between questions. */
export async function askSetup(text: string): Promise<string> {
  const input = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return await new Promise<string>((resolve, reject) => {
      const cancelled = () => reject(new NativeError('setup-cancelled', 'Setup paused. Saved resources were kept. Run oxbell setup to continue.'));
      input.once('SIGINT', cancelled);
      input.once('close', cancelled);
      input.question(text).then(resolve, reject);
    });
  } finally { input.close(); }
}

/** Status probes discard all account output. Sign-in stays in the provider's terminal. */
function runProviderCommand(command: string, args: string[], interactive: boolean): Promise<boolean> {
  return new Promise(resolve => {
    const child = spawn(command, args, { shell: false, stdio: interactive ? 'inherit' : 'ignore' });
    const timer = setTimeout(() => { child.kill(); }, interactive ? 10 * 60_000 : 15_000);
    const done = (ok: boolean) => { clearTimeout(timer); resolve(ok); };
    child.once('error', () => done(false));
    child.once('close', code => done(code === 0));
  });
}

const providerName = (provider: NativeProvider) => provider === 'codex' ? 'Codex' : 'Claude Code';
const packageName = (provider: NativeProvider) => provider === 'codex' ? '@openai/codex' : '@anthropic-ai/claude-code';
const loginArgs = (provider: NativeProvider) => provider === 'codex' ? ['login'] : ['auth', 'login'];
const statusArgs = (provider: NativeProvider) => provider === 'codex' ? ['login', 'status'] : ['auth', 'status'];

/** Called only by interactive setup, before Google can create any resources. */
export async function prepareGuidedSetup(input: { home: string; provider?: NativeProvider }, dependencies: GuidedSetupDependencies = {}): Promise<NativeProvider> {
  const ask = dependencies.ask ?? askSetup;
  const notice = dependencies.notice ?? console.log;
  const providers = dependencies.providers ?? installedNativeProviders;
  const run = dependencies.run ?? runProviderCommand;
  const saved = await readSession(input.home);
  // Preserve the session owner's mismatch and damaged-record checks before installation or login.
  let provider = selectNativeProvider(input.provider, saved);
  notice('OxBell setup: engine → Google and Hub → optional UWA archive');
  notice('[1/3] Set up your engine');
  if (saved) notice(`Keeping your saved ${providerName(provider)} engine and conversation.`);
  else if (!input.provider) {
    const available = providers();
    const preferred = available[0] ?? 'codex';
    const defaultChoice = preferred === 'codex' ? '1' : '2';
    while (true) {
      const choice = (await ask(`Choose an engine: 1) Codex${available.includes('codex') ? ' (installed)' : ''}, 2) Claude Code${available.includes('claude') ? ' (installed)' : ''}, 0) stop [${defaultChoice}]: `)).trim().toLowerCase() || defaultChoice;
      if (choice === '0') throw new NativeError('setup-cancelled', 'Setup paused before Google or Hub changes. Run oxbell setup to continue.');
      if (choice === '1' || choice === 'codex') { provider = 'codex'; break; }
      if (choice === '2' || choice === 'claude') { provider = 'claude'; break; }
      notice('Choose 1, 2 or 0.');
    }
  }
  const name = providerName(provider);
  const install = ['install', '--global', packageName(provider)];
  while (!providers().includes(provider)) {
    notice(`${name} is not available on PATH. Install command: npm ${install.join(' ')}`);
    const choice = (await ask('Install it now [i], check again after your own install [r], or stop [s]? [s]: ')).trim().toLowerCase();
    if (choice === 'r') continue;
    if (choice === 'i') {
      if (!await run('npm', install, true)) notice(`${name} installation did not finish. Check the installer message and npm permissions, then retry here.`);
      else if (!providers().includes(provider)) notice('Installation finished, but the engine is still missing from PATH. Add its executable directory to PATH and rerun oxbell setup, or check again here.');
      continue;
    }
    if (!choice || choice === 's') throw new NativeError('provider-unavailable', `${name} installation skipped. Google, Hub and UWA steps were not run. Install with npm ${install.join(' ')}, then run oxbell setup.`);
    notice('Choose i, r or s.');
  }
  notice(`[done] ${name} is installed.`);
  let authenticated = await run(provider, statusArgs(provider), false);
  while (!authenticated) {
    notice(`${name} sign-in is not confirmed. Sign-in command: ${provider} ${loginArgs(provider).join(' ')}`);
    const choice = (await ask('Sign in now [l], check again [r], or stop [s]? [s]: ')).trim().toLowerCase();
    if (choice === 'l') {
      notice(`Complete ${name} sign-in in the browser or terminal. Setup will continue here.`);
      if (!await run(provider, loginArgs(provider), true)) notice(`${name} sign-in did not finish. You can retry here.`);
    } else if (!choice || choice === 's') {
      throw new NativeError('not-signed-in', `${name} sign-in skipped. Google, Hub and UWA steps were not run. Run ${provider} ${loginArgs(provider).join(' ')}, then oxbell setup.`);
    } else if (choice !== 'r') {
      notice('Choose l, r or s.');
      continue;
    }
    authenticated = await run(provider, statusArgs(provider), false);
  }
  notice(`[done] ${name} sign-in confirmed; existing credentials stay with ${name}.`);
  return provider;
}

export async function finishGuidedSetup(home: string, prompts: Partial<SetupPrompts> = {}): Promise<void> {
  const io = { ask: prompts.ask ?? askSetup, notice: prompts.notice ?? console.log };
  io.notice('[3/3] Optional UWA searchable archive');
  const { configureArchiveFromSetup } = await import('./archiveSetup.js');
  await configureArchiveFromSetup(home, io);
}

/** Cron uses python3 on its saved PATH; preserve a user's disabled memory jobs. */
export async function prepareGuidedMemory(dependencies: Pick<GuidedSetupDependencies, 'ask' | 'notice' | 'run'> = {}): Promise<void> {
  const ask = dependencies.ask ?? askSetup;
  const notice = dependencies.notice ?? console.log;
  const run = dependencies.run ?? runProviderCommand;
  const { MIN_PYTHON } = await import('../memory/jobs.js');
  const version = MIN_PYTHON.join('.');
  const args = ['-c', `import sys; sys.exit(0 if sys.version_info >= (${MIN_PYTHON.join(', ')}) else 1)`];
  while (!await run('python3', args, false)) {
    notice(`The memory jobs need Python ${version} or later as python3 on PATH. Install it with your operating system's package manager or https://www.python.org/downloads/, then return here.`);
    const choice = (await ask('Check Python again [r], or stop and continue setup later [s]? [s]: ')).trim().toLowerCase();
    if (choice === 'r') continue;
    if (!choice || choice === 's') throw new NativeError('python-missing', `Memory jobs are scheduled but need Python ${version} or later before they can run. Your Hub and saved resources were kept. Install python3, then run oxbell setup.`);
    notice('Choose r or s.');
  }
  notice(`[done] Python ${version}+ is ready for the memory jobs.`);
}

import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { parseArgs } from 'node:util';
import { belloxHome } from '../artifacts/record.js';
import { checkText } from '../backup/snapshot.js';
import { CredentialError, createCredentialStore, validateCredentialName } from '../credentials/store.js';
import { createGwscli, type Gwscli } from '../google/gwscli.js';
import { fileStore, type FolderStore } from '../google/managedFolder.js';
import { ArchiveError, createArchive, type AnswerEvidence, type ArchiveComment, type ArchiveDiscussion, type ArchiveThread, validateArchiveLabel } from './index.js';
import { createPublicLookup, PublicLookupError, type PublicDiscussion } from './public.js';
import { createPublicQueryGuard, PublicQueryError } from './public-guard.js';

export const ARCHIVE_HELP = `bellox archive - questions and verified answers in your private GitHub archive

Usage:
  bellox archive search [--label pm/PROJECT|global] <terms> [--json]
  bellox archive list --label pm/PROJECT|global [--json]
  bellox archive show <discussion> [--json]
  bellox archive ask --file <path|-> [--json]
  bellox archive page --file <path|-> [--json]
  bellox archive answer <discussion> --file <path|-> [--json]
  bellox archive accept <discussion> <comment-id> --file <path|-> [--json]
  bellox archive public <terms> [--json]
  bellox archive enable --project PROJECT [--json]
  bellox archive preauthorize --project PROJECT --topic NAME --file OWNER_PROJECTION.json [--json]
  bellox archive requests --project PROJECT [--json]
  bellox archive authorize --project PROJECT --request TICKET --file OWNER_PROJECTION.json [--json]
  bellox archive revoke --project PROJECT [--topic NAME] [--json]

Quote multiword search terms. A discussion is its number or its exact GitHub
discussion URL in the configured archive. --file reads one JSON object, at most
128 KiB; use - for standard input. ask requires title, question, constraints,
evidenceRequired. answer requires conclusion, evidence (a nonempty string array),
check, applicability, limits. accept requires verified: true, verifier, check;
acceptance is read back before success. No verification is inferred.
page requires title, body and labels, and the owner's memory.repository and
memory.labels opt-in. It starts no provider and returns verified page readback.

Settings live in archive.json in the BellOx home (BELLOX_HOME_DIR or ~/.bellox):
owner, repository, category, credentialName, googleAccount. Credentials must
already exist in BellOx's encrypted Google credential store with its local key.
public is a separate read-only search, configured with public.credentialName and
public.privateTerms; its credential name must differ from the private one.
It refuses sensitive or uncertain queries before credential or network access.
No repository override, ambient GitHub token or token literal is accepted.
Native enable/preauthorize/requests/authorize/revoke use the existing project and Google selection,
with owner-approved fields only. enable permits holding explicit [UWA] requests;
authorize binds a held ticket and pins internal identities before work resumes.
preauthorize fixes one named topic for new authenticated owner Workspace posts;
[UWA:topic] selects only that fixed query/question, never arbitrary outbound text.
They do not require editing receipts or using the standalone write commands.
See docs/UWA.md. All commands accept --help without opening settings.`;

const MESSAGES = {
  usage: 'Invalid archive arguments. Run: bellox archive --help',
  'setup-required': 'Archive setup is required. Configure archive.json and provision the selected named credential in the encrypted Google store, with its local credentials.key. See docs/UWA.md.',
  'invalid-config': 'Archive settings are invalid. Use only the documented archive.json fields and separate public credential settings.',
  input: 'Cannot read archive input. Supply one valid JSON object of at most 128 KiB with only the required fields.',
  'memory-opt-in-required': 'Topic page writes require the owner archive.json memory.repository and memory.labels opt-in.',
  'memory-label-not-allowed': 'The owner has not allowed the requested memory labels.',
  'memory-secret': 'Topic page input contains possible secrets or invalid text. Nothing was sent.',
  failed: 'The archive operation failed.',
} as const;
export class CommandError extends Error {
  constructor(readonly code: keyof typeof MESSAGES) { super(MESSAGES[code]); }
}
const usage = () => new CommandError('usage');
type Credentials = Pick<ReturnType<typeof createCredentialStore>, 'withValues'>;
export interface ArchiveConfig {
  owner?: string; repository?: string; category?: string; credentialName?: string; googleAccount?: string;
  public?: { credentialName?: string; privateTerms: string[] };
  memory?: { repository: string; labels: string[] };
}
export interface ArchiveCommandIO {
  home?: string;
  env?: NodeJS.ProcessEnv;
  print?: (text: string) => void;
  error?: (text: string) => void;
  stdin?: Readable;
  /** Trusted dependency seams; none are CLI or config options. */
  credentials?: Credentials;
  gwscli?: Gwscli;
  folderStore?: FolderStore;
  fetch?: typeof globalThis.fetch;
}

function object(value: unknown, fields: readonly string[], code: 'input' | 'invalid-config'): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some((key) => !fields.includes(key))) {
    throw new CommandError(code);
  }
  return value as Record<string, unknown>;
}

/** Bound reads before parsing, including files that grow after opening. Never echo paths or contents. */
async function jsonFile(path: string, max: number, code: 'input' | 'invalid-config', missing?: 'setup-required'): Promise<unknown> {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NONBLOCK));
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > max) throw new CommandError(code);
    const buffer = Buffer.alloc(max + 1);
    let size = 0;
    for (;;) {
      const read = await file.read(buffer, size, buffer.length - size, null);
      size += read.bytesRead;
      if (size > max) throw new CommandError(code);
      if (read.bytesRead === 0) break;
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size)));
  } catch (error) {
    if (missing && (error as NodeJS.ErrnoException)?.code === 'ENOENT') throw new CommandError(missing);
    throw new CommandError(code);
  } finally { await file?.close(); }
}

export async function readArchiveConfig(home: string): Promise<ArchiveConfig> {
  const value = object(await jsonFile(join(home, 'archive.json'), 32768, 'invalid-config', 'setup-required'),
    ['owner', 'repository', 'category', 'credentialName', 'googleAccount', 'public', 'memory'], 'invalid-config');
  const patterns = {
    owner: /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/,
    repository: /^[A-Za-z0-9_.-]{1,100}$/,
    category: /^[\p{L}\p{N} _&-]{1,100}$/u,
    credentialName: /^[A-Za-z][A-Za-z0-9_.-]{0,127}$/,
    googleAccount: /^[^\s@\p{C}]{1,128}@[^\s@\p{C}]{1,125}$/u,
  };
  for (const key of Object.keys(patterns) as (keyof typeof patterns)[]) {
    const item = value[key];
    if (item !== undefined && (typeof item !== 'string' || (item !== '' && !patterns[key].test(item)))) throw new CommandError('invalid-config');
  }
  if (value.public !== undefined) {
    const pub = object(value.public, ['credentialName', 'privateTerms'], 'invalid-config');
    if (pub.credentialName !== undefined && (typeof pub.credentialName !== 'string' ||
      (pub.credentialName !== '' && !patterns.credentialName.test(pub.credentialName)))) throw new CommandError('invalid-config');
    try { createPublicQueryGuard(pub.privateTerms as string[]); } catch { throw new CommandError('invalid-config'); }
    if (pub.credentialName && typeof value.credentialName === 'string' &&
      (pub.credentialName as string).toLowerCase() === value.credentialName.toLowerCase()) throw new CommandError('invalid-config');
  }
  if (value.memory !== undefined) validateMemoryConfig(value.memory, `${value.owner}/${value.repository}`);
  return value as ArchiveConfig;
}

/** Validate the owner's opt-in without reading credentials or making any service call. */
export function validateMemoryConfig(value: unknown, repository: string): NonNullable<ArchiveConfig['memory']> {
  const item = object(value, ['repository', 'labels'], 'invalid-config');
  if (typeof item.repository !== 'string' || item.repository.toLowerCase() !== repository.toLowerCase() ||
    !Array.isArray(item.labels) || item.labels.length < 1 || item.labels.length > 100) throw new CommandError('invalid-config');
  let labels: string[];
  try { labels = item.labels.map(validateArchiveLabel); } catch { throw new CommandError('invalid-config'); }
  if (new Set(labels).size !== labels.length) throw new CommandError('invalid-config');
  return { repository: item.repository, labels };
}

/** Lazy credential construction for the separately authorized memory flow. */
export async function configuredArchive(home: string, io: ArchiveCommandIO = {}, expectedMemory?: NonNullable<ArchiveConfig['memory']>): Promise<ReturnType<typeof createArchive>> {
  const settings = await readArchiveConfig(home);
  if (expectedMemory && (!settings.memory || settings.memory.repository.toLowerCase() !== expectedMemory.repository.toLowerCase() ||
    JSON.stringify([...settings.memory.labels].sort()) !== JSON.stringify([...expectedMemory.labels].sort()))) throw new CommandError('invalid-config');
  if (!settings.owner || !settings.repository || !settings.category || !settings.credentialName || !settings.googleAccount) throw new CommandError('setup-required');
  let store = io.credentials;
  const credentials: Credentials = { async withValues(mapping, use) {
    if ([...mapping.values()].some((name) => name !== settings.credentialName)) throw new CredentialError('invalid-env');
    if (!store) {
      const keyPath = join(home, 'credentials.key');
      try { await lstat(keyPath); } catch { throw new CommandError('setup-required'); }
      const gwscli = io.gwscli ?? createGwscli({ account: settings.googleAccount, env: io.env });
      if (gwscli.account?.toLowerCase() !== settings.googleAccount!.toLowerCase()) throw new CredentialError('google-failed');
      store = createCredentialStore({ gwscli, folderStore: io.folderStore ?? fileStore(join(home, 'google', 'drive-folder.json')), keyPath });
    }
    return store.withValues(mapping, use);
  } };
  return createArchive({ owner: settings.owner, repository: settings.repository, category: settings.category,
    credentialName: settings.credentialName, credentials, fetch: io.fetch });
}

async function payload(path: string, stdin: Readable): Promise<Record<string, unknown>> {
  let value: unknown;
  if (path === '-') {
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of stdin) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += bytes.length;
        if (size > 131072) throw new CommandError('input');
        chunks.push(bytes);
      }
      value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    } catch { throw new CommandError('input'); }
  } else value = await jsonFile(path, 131072, 'input');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CommandError('input');
  return value as Record<string, unknown>;
}

function fields(value: Record<string, unknown>, lengths: Record<string, number>, extra: string[] = []) {
  object(value, [...Object.keys(lengths), ...extra], 'input');
  for (const [key, max] of Object.entries(lengths)) {
    const item = value[key];
    if (typeof item !== 'string' || !item.trim() || item.includes('\0') || item.length > max) throw new CommandError('input');
  }
}

function parse(args: readonly string[]) {
  try {
    const parsed = parseArgs({ args: [...args], allowPositionals: true, tokens: true, options: {
      label: { type: 'string' }, json: { type: 'boolean' }, file: { type: 'string' }, help: { type: 'boolean', short: 'h' },
    } });
    const names = parsed.tokens.filter((token) => token.kind === 'option').map((token) => token.name);
    if (new Set(names).size !== names.length || parsed.tokens.some((token) => token.kind === 'option-terminator')) throw usage();
    return parsed;
  } catch { throw usage(); }
}

function reference(value: string): number | string {
  if (/^[0-9]+$/.test(value)) {
    const number = Number(value);
    if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(number) || number > 2147483647) throw usage();
    return number;
  }
  const match = /^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}\/discussions\/([1-9]\d*)$/.exec(value);
  if (!match) throw usage();
  reference(match[1]!);
  return value;
}

function commentText(comment: ArchiveComment): string {
  return `${comment.isAnswer ? 'Accepted answer' : 'Proposed answer'}: ${comment.id}\n${comment.url}\n${comment.body}`;
}
function discussionText(item: ArchiveDiscussion | PublicDiscussion): string {
  const status = 'reusable' in item ? `\nReusable: ${item.reusable ? 'yes (accepted structured evidence)' : 'no'}` : '';
  return `#${item.number} ${item.title}\n${item.url}${status}\n${item.body}`;
}
function threadText(item: ArchiveThread): string {
  return [discussionText(item), ...item.comments.map(commentText)].join('\n\n');
}

/** Parse locally, load only nonsecret settings, then select one credential and one scoped client. */
export async function handleArchiveCommand(args: readonly string[], io: ArchiveCommandIO = {}): Promise<number> {
  if (['enable', 'preauthorize', 'requests', 'authorize', 'revoke'].includes(args[0] ?? '')) {
    const { handleArchiveAuthorization } = await import('../native/archiveAuthorization.js');
    return handleArchiveAuthorization(args, { home: io.home ?? belloxHome(io.env), google: io.gwscli, fetch: io.fetch, print: io.print, error: io.error });
  }
  const print = io.print ?? ((text: string) => console.log(text));
  const error = io.error ?? ((text: string) => console.error(text));
  const json = args.includes('--json');
  let missingCredential = false;
  try {
    const { values, positionals } = parse(args);
    const [action, term, commentId] = positionals;
    const actions = ['search', 'list', 'show', 'ask', 'page', 'answer', 'accept', 'public'];
    if (!action || action === 'help' || values.help) {
      if (positionals.length > 1 || (action && action !== 'help' && !actions.includes(action)) || values.file !== undefined || values.label !== undefined) throw usage();
      print(json ? JSON.stringify({ help: ARCHIVE_HELP }) : ARCHIVE_HELP);
      return 0;
    }
    const writes = ['ask', 'page', 'answer', 'accept'].includes(action);
    const count = ['ask', 'page', 'list'].includes(action) ? 1 : action === 'accept' ? 3 : 2;
    if (!actions.includes(action) || positionals.length !== count ||
      (writes ? !values.file?.trim() : values.file !== undefined) || positionals.some((part) => !part.trim())) throw usage();
    if ((values.label !== undefined && !['search', 'list'].includes(action)) || (action === 'list' && values.label === undefined)) throw usage();
    if (values.label !== undefined) { try { validateArchiveLabel(values.label); } catch { throw usage(); } }
    const ref = ['show', 'answer', 'accept'].includes(action) ? reference(term!) : undefined;
    if (action === 'accept' && !/^[A-Za-z0-9_=-]{1,256}$/.test(commentId!)) throw usage();

    const home = io.home ?? belloxHome(io.env);
    // Page input may itself be seat memory. Authorize before opening the file.
    const pageSettings = action === 'page' ? await readArchiveConfig(home) : undefined;
    if (pageSettings && !pageSettings.memory) throw new CommandError('memory-opt-in-required');

    let input: Record<string, unknown> | undefined;
    if (writes) {
      input = await payload(values.file!, io.stdin ?? process.stdin);
      if (action === 'ask') fields(input, { title: 256, question: 16000, constraints: 16000, evidenceRequired: 16000 });
      else if (action === 'page') {
        fields(input, { title: 256, body: 16000 }, ['labels']);
        if (!Array.isArray(input.labels) || input.labels.length !== 1) throw new CommandError('input');
        try { input.labels.forEach(validateArchiveLabel); } catch { throw new CommandError('input'); }
        if (input.labels.some(label => !pageSettings!.memory!.labels.includes(label))) throw new CommandError('memory-label-not-allowed');
        try { checkText(Buffer.from(JSON.stringify(input))); } catch { throw new CommandError('memory-secret'); }
      }
      else if (action === 'answer') {
        fields(input, { conclusion: 16000, check: 8000, applicability: 4000, limits: 4000 }, ['evidence']);
        if (!Array.isArray(input.evidence) || input.evidence.length < 1 || input.evidence.length > 20 ||
          input.evidence.some((item) => typeof item !== 'string' || !item.trim() || item.includes('\0') || item.length > 2000)) throw new CommandError('input');
      } else {
        fields(input, { verifier: 256, check: 8000 }, ['verified']);
        if (input.verified !== true) throw new CommandError('input');
      }
    }

    if (action === 'page') {
      const archive = await configuredArchive(home, io, pageSettings!.memory);
      await archive.identity();
      const created = await archive.createPage(input as unknown as Parameters<typeof archive.createPage>[0]);
      const shown = await archive.show(created.number);
      if (shown.closed || shown.body !== input!.body || shown.title !== input!.title
        || JSON.stringify(shown.labels?.filter(label => /^(?:pm\/|global$)/.test(label))) !== JSON.stringify(input!.labels)) throw new ArchiveError('response');
      const { recordOwnedPage } = await import('../memory/topics.js');
      await recordOwnedPage(home, pageSettings!.memory!.repository, shown);
      const receipt = { number: shown.number, url: shown.url, title: shown.title, body: shown.body, labels: shown.labels };
      print(json ? JSON.stringify(receipt) : discussionText(shown));
      return 0;
    }
    const settings = await readArchiveConfig(home);
    const publicSearch = action === 'public';
    // Public refusal happens even before constructing the Google adapter or opening its key.
    if (publicSearch && settings.public) createPublicQueryGuard(settings.public.privateTerms)(term);
    const name = publicSearch ? settings.public?.credentialName : settings.credentialName;
    if (!name || !settings.googleAccount || (!publicSearch && (!settings.owner || !settings.repository || !settings.category))) {
      throw new CommandError('setup-required');
    }
    validateCredentialName(name);
    let store = io.credentials;
    const credentials: Credentials = {
      async withValues(mapping, use) {
        try {
          if ([...mapping.values()].some((requested) => requested !== name)) throw new CredentialError('invalid-env');
          if (!store) {
            const keyPath = join(home, 'credentials.key');
            try { await lstat(keyPath); }
            catch (failure) {
              if ((failure as NodeJS.ErrnoException)?.code === 'ENOENT') { missingCredential = true; throw new CommandError('setup-required'); }
              throw failure;
            }
            const gwscli = io.gwscli ?? createGwscli({ account: settings.googleAccount, env: io.env });
            if (gwscli.account?.toLowerCase() !== settings.googleAccount!.toLowerCase()) throw new CredentialError('google-failed');
            store = createCredentialStore({ gwscli,
              folderStore: io.folderStore ?? fileStore(join(home, 'google', 'drive-folder.json')), keyPath });
          }
          return await store.withValues(mapping, use);
        } catch (failure) {
          if (failure instanceof CredentialError && (failure.code === 'not-found' || failure.code === 'missing-key')) missingCredential = true;
          throw failure;
        }
      },
    };

    let result: unknown;
    let text: string;
    if (publicSearch) {
      const lookup = createPublicLookup({ privateTerms: settings.public!.privateTerms, fetch: io.fetch,
        publicCredential: { withToken: (use) => credentials.withValues(new Map([['BELLOX_PUBLIC_ARCHIVE_TOKEN', name]]),
          (env) => use(env.BELLOX_PUBLIC_ARCHIVE_TOKEN ?? '')) } });
      const found = await lookup.search(term);
      result = found;
      text = [found.items.map(discussionText).join('\n\n') || 'No public discussions found.',
        `Complete: ${found.complete ? 'yes' : 'no; results are partial, so absence is not confirmed'}`].join('\n');
    } else {
      const archive = createArchive({ owner: settings.owner!, repository: settings.repository!, category: settings.category!,
        credentialName: name, credentials, fetch: io.fetch });
      if (action === 'search' || action === 'list') {
        const found = action === 'list' ? await archive.list(values.label!) : await archive.search(term!, { label: values.label });
        result = found;
        text = [found.items.map((item) => [discussionText(item), ...(item.answer ? [commentText(item.answer)] : [])].join('\n\n')).join('\n\n') || 'No archive discussions found.',
          `Complete: ${found.complete ? 'yes' : 'no; results are partial, so absence is not confirmed'}`].join('\n');
      } else if (action === 'ask') {
        const asked = await archive.ask(input as unknown as Parameters<typeof archive.ask>[0]);
        result = asked; text = discussionText(asked);
      } else if (action === 'answer') {
        const proposed = await archive.answer(ref!, input as unknown as AnswerEvidence);
        result = proposed; text = commentText(proposed);
      } else if (action === 'accept') {
        const accepted = await archive.accept(ref!, commentId!, input as unknown as Parameters<typeof archive.accept>[2]);
        result = accepted; text = threadText(accepted);
      } else {
        const shown = await archive.show(ref!);
        result = shown; text = threadText(shown);
      }
    }
    print(json ? JSON.stringify(result) : text);
    return 0;
  } catch (failure) {
    const safe = missingCredential ? new CommandError('setup-required')
      : failure instanceof CommandError || failure instanceof ArchiveError || failure instanceof PublicLookupError || failure instanceof PublicQueryError
        ? failure : new CommandError('failed');
    if (json) print(JSON.stringify({ error: safe.message, code: safe.code,
      ...(safe instanceof ArchiveError && safe.pageNumber ? { number: safe.pageNumber } : {}) }));
    else error(`Error: ${safe.message}`);
    return safe.code === 'usage' ? 2 : 1;
  }
}

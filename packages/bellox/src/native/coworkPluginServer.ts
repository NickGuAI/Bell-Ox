import { opendir } from 'node:fs/promises';
import { join } from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { belloxHome } from '../artifacts/record.js';
import { NativeError, readSession, validateProjectId } from './store.js';
import { sendIndependent, sendOldBlue } from './sessions.js';
import { CoworkFrameLimit } from './coworkPluginTransport.js';

export const MAX_COWORK_PROMPT_BYTES = 16 * 1024;
export const MAX_COWORK_REPLY_BYTES = 48 * 1024;
const MAX_ROSTER_ENTRIES = 4096;
const projectSchema = { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$', maxLength: 128 };
const sendProperties = {
  prompt: { type: 'string', minLength: 1, maxLength: MAX_COWORK_PROMPT_BYTES },
  consent: { type: 'boolean', const: true, description: 'True only for a message the user explicitly asked to send.' },
};
const sendAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };
export const COWORK_TOOLS = [
  { name: 'bellox_list_pms', description: 'Read the current local PM roster and OldBlue readiness. Does not create sessions.',
    inputSchema: { type: 'object' as const, properties: { after: projectSchema, limit: { type: 'integer', minimum: 1, maximum: 50 } }, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
  { name: 'bellox_send_oldblue', description: 'Send an explicitly requested message to the original saved OldBlue conversation. Never automatically retry an uncertain send.',
    inputSchema: { type: 'object' as const, properties: sendProperties, required: ['prompt', 'consent'], additionalProperties: false }, annotations: sendAnnotations },
  { name: 'bellox_send_pm', description: 'Send an explicitly requested message to an existing PM in its original saved conversation. Never creates a session or automatically retries.',
    inputSchema: { type: 'object' as const, properties: { ...sendProperties, projectId: projectSchema }, required: ['projectId', 'prompt', 'consent'], additionalProperties: false }, annotations: sendAnnotations },
];

export interface CoworkSenders {
  oldblue: (input: { home: string; prompt: string }) => Promise<{ text: string }>;
  pm: (input: { home: string; projectId: string; prompt: string }) => Promise<{ text: string }>;
}

const result = (value: unknown, isError = false): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(value) }], ...(isError ? { isError: true } : {}),
});
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new NativeError('usage', 'Expected tool arguments.');
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new NativeError('usage', 'Unexpected argument.');
}
function project(value: unknown): string {
  if (typeof value !== 'string') throw new NativeError('usage', 'Expected project ID.');
  validateProjectId(value);
  return value;
}

async function roster(home: string, args: Record<string, unknown>) {
  keys(args, ['after', 'limit']);
  const after = args.after === undefined ? undefined : project(args.after);
  const limit = args.limit ?? 50;
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 50) throw new NativeError('usage', 'Invalid roster limit.');
  // readSession also refuses a symbolic-link native directory before enumeration.
  const oldblue = await readSession(home);
  let directory;
  try { directory = await opendir(join(home, 'native')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const ids: string[] = [];
  if (directory) {
    let count = 0;
    for await (const entry of directory) {
      if (++count > MAX_ROSTER_ENTRIES) throw new NativeError('roster-too-large', 'Roster directory exceeds its bounded scan.');
      if (!entry.name.startsWith('pm-') || !entry.name.endsWith('.json')) continue;
      const id = project(entry.name.slice(3, -5));
      if (after === undefined || id > after) ids.push(id);
    }
  }
  ids.sort();
  const selected = ids.slice(0, limit);
  const pms = [];
  for (const projectId of selected) {
    const saved = await readSession(home, projectId);
    if (saved) pms.push({ projectId, name: `PM: ${projectId}` });
  }
  return { oldblue: { name: 'OldBlue', ready: Boolean(oldblue) }, pms,
    ...(ids.length > limit ? { nextAfter: selected[selected.length - 1] } : {}) };
}

/** All paths, IDs and provider selection come from session records, never MCP input. */
export function createCoworkToolHandler(home: string, senders: CoworkSenders = { oldblue: sendOldBlue, pm: sendIndependent }) {
  let busy = false;
  return async (name: string, input: unknown, signal?: AbortSignal): Promise<CallToolResult> => {
    if (busy) return result({ code: 'busy', message: 'A request is still running. No new turn was started.' }, true);
    if (signal?.aborted) return result({ code: 'cancelled', message: 'Request cancelled before dispatch.' }, true);
    busy = true;
    try {
      const args = object(input ?? {});
      if (name === 'bellox_list_pms') return result(await roster(home, args));
      if (name !== 'bellox_send_oldblue' && name !== 'bellox_send_pm') throw new NativeError('usage', 'Unknown tool.');
      keys(args, name === 'bellox_send_pm' ? ['prompt', 'consent', 'projectId'] : ['prompt', 'consent']);
      if (args.consent !== true) return result({ code: 'consent-required', message: 'Send only a message explicitly requested by the user, with host approval.' }, true);
      if (typeof args.prompt !== 'string' || !args.prompt.trim() || args.prompt.includes('\0')
        || Buffer.byteLength(args.prompt) > MAX_COWORK_PROMPT_BYTES) throw new NativeError('usage', 'Invalid or oversized message.');
      const projectId = name === 'bellox_send_pm' ? project(args.projectId) : undefined;
      // No fallback to setup or a fresh conversation, even if a session disappears.
      if (!await readSession(home, projectId)) throw new NativeError('setup-required', 'Saved session missing.');
      if (signal?.aborted) return result({ code: 'cancelled', message: 'Request cancelled before dispatch.' }, true);
      const reply = projectId === undefined
        ? await senders.oldblue({ home, prompt: args.prompt })
        : await senders.pm({ home, projectId, prompt: args.prompt });
      if (typeof reply.text !== 'string') throw new Error('Invalid reply');
      const bytes = Buffer.from(reply.text);
      const truncated = bytes.length > MAX_COWORK_REPLY_BYTES;
      const text = truncated ? bytes.subarray(0, MAX_COWORK_REPLY_BYTES).toString('utf8') : reply.text;
      return result({ name: projectId === undefined ? 'OldBlue' : `PM: ${projectId}`, ...(projectId === undefined ? {} : { projectId }), text, truncated });
    } catch (error) {
      // Never forward provider stderr, account details, paths or raw record errors.
      const code = error instanceof NativeError && ['usage', 'busy', 'setup-required', 'invalid-record', 'unsafe-path', 'workspace-mismatch', 'thread-mismatch', 'roster-too-large'].includes(error.code)
        ? error.code : 'request-failed';
      return result({ code, message: 'Request did not complete. Check the saved session before retrying; a provider may already have received the message.' }, true);
    } finally { busy = false; }
  };
}

export async function runCoworkServer(): Promise<void> {
  const server = new Server({ name: 'bellox', version: '1.0.0' }, { capabilities: { tools: {} } });
  const call = createCoworkToolHandler(belloxHome());
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: COWORK_TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, (request, extra) => call(request.params.name, request.params.arguments, extra.signal));
  const input = new CoworkFrameLimit();
  const transport = new StdioServerTransport(input, process.stdout);
  await server.connect(transport);
  // EOF/invalid framing closes the bridge. Accepted native turns retain their own
  // lock and finite provider timeout; cancellation never releases a live turn lock.
  await new Promise<void>((resolve, reject) => {
    let closed = false;
    const close = (failed = false) => {
      if (closed) return;
      closed = true;
      process.stdin.unpipe(input);
      process.stdin.pause();
      process.stdin.off('error', fail);
      void server.close().then(() => {
        input.destroy();
        if (failed) reject(new Error('Cowork MCP transport closed after invalid input.'));
        else resolve();
      }, () => reject(new Error('Cowork MCP transport could not close.')));
    };
    const fail = () => close(true);
    input.once('error', fail);
    input.once('end', () => close());
    process.stdin.once('error', fail);
    process.stdin.pipe(input);
  });
}

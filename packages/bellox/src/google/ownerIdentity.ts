import { join } from 'node:path';
import { z } from 'zod';
import { createGwscli, type Gwscli } from './gwscli.js';
import { readHub, type SavedHub } from './hub.js';
import { withNativeLock } from '../native/lock.js';
import { missingNativeFile, nativeDirectory, readNativeFile, writeNativeFile } from '../native/nativeMemoryFiles.js';
import { NativeError } from '../native/store.js';
import { array, record, string, tabs } from '../native/deliveryGoogle.js';

/** Proven only by the direct response to our authenticated Google write. */
export interface OwnerIdentity { account: string; user: string }
const text = z.string().min(1);
const base = z.object({ version: z.literal(1), account: text, hubId: text });
const binding = z.discriminatedUnion('status', [
  base.extend({ status: z.literal('pending') }),
  base.extend({ status: z.literal('bound'), user: z.string().regex(/^users\/[0-9]+$/), commentId: text, postId: text.optional() }),
]);
const pathFor = (home: string) => join(home, 'google', 'owner-identity.json');
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const uncertain = () => new NativeError('owner-identity-uncertain', 'The owner identity write is unconfirmed. Keep its private receipt and inspect the README setup comment before recovery. BellOx will not repeat the write or infer identity from comments.');

async function readBinding(home: string, hub: SavedHub) {
  let bytes: Buffer;
  try { bytes = await readNativeFile(pathFor(home), 8192, true); }
  catch (error) { if (missingNativeFile(error)) return undefined; throw new NativeError('owner-identity-invalid', 'The private owner identity receipt cannot be read safely. It was kept unchanged.'); }
  let parsed;
  try { parsed = binding.parse(JSON.parse(bytes.toString('utf8'))); }
  catch { throw new NativeError('owner-identity-invalid', 'The private owner identity receipt is damaged. It was kept unchanged.'); }
  if (parsed.hubId !== hub.id || !same(parsed.account, hub.account)) throw new NativeError('owner-identity-mismatch', 'The owner identity receipt belongs to another Hub or account. It was kept unchanged.');
  return parsed;
}

export async function readOwnerIdentity(home: string, hub: SavedHub): Promise<OwnerIdentity | undefined> {
  const saved = await readBinding(home, hub);
  if (!saved) return undefined;
  if (saved.status === 'pending') throw uncertain();
  return { account: saved.account, user: saved.user };
}

/** Explicit setup/retrofit only. Watch never creates or repairs this proof. */
export async function bindOwnerIdentity(home: string, injected?: Gwscli): Promise<{ bound: true; reused: boolean }> {
  await nativeDirectory(join(home, 'google'), true, true);
  return withNativeLock(join(home, 'google', 'owner-identity.lock'), {}, async () => {
    const hub = await readHub(home);
    if (!hub?.filled) throw new NativeError('setup-required', 'Complete Google Hub setup before binding its owner.');
    const google = injected ?? createGwscli({ account: hub.account });
    if (!google.account || !same(google.account, hub.account)) throw new NativeError('owner-mismatch', 'The selected Google account differs from the Hub account.');
    const { allowedAuthors } = await import('./access.js');
    const check = async () => {
      const currentHub = await readHub(home);
      if (!currentHub?.filled || currentHub.id !== hub.id || !same(currentHub.account, hub.account)) throw new NativeError('owner-mismatch', 'The Hub changed while binding its owner.');
      const profile = await google.call('people', 'get_user_profile');
      if (!profile.ok || !same(string(record(profile.value).emailAddress), hub.account)) throw new NativeError('owner-mismatch', 'Google did not confirm the selected owner account.');
      const result = await google.call('docs', 'read_doc', { documentId: hub.id });
      if (!result.ok) throw new NativeError('owner-identity-unavailable', 'Could not read the Hub before binding its owner.');
      const doc = record(record(result.value).content);
      const access = allowedAuthors(doc, record(profile.value).name);
      if (!access.ok || access.value.source !== 'readme' || !access.value.authors.includes(access.value.owner)) throw new NativeError('owner-removed', 'The owner must still be listed under Who may trigger agents on the README. No identity binding can restore removed access.');
      return doc;
    };
    const saved = await readBinding(home, hub);
    if (saved?.status === 'pending') throw uncertain();
    const doc = await check();
    if (saved) return { bound: true, reused: true };
    const readmes = [...tabs(doc.tabs)].filter(tab => string(record(tab.tabProperties).title).trim() === 'README');
    const readme = readmes.length === 1 ? readmes[0] : undefined;
    const tabId = string(record(readme?.tabProperties).tabId);
    const blocks = array(record(record(readme?.documentTab).body).content);
    const element = blocks.flatMap(block => array(record(block.paragraph).elements))
      .find(item => Number.isSafeInteger(item.startIndex) && Number(item.startIndex) >= 1 && string(record(item.textRun).content).trim());
    const revision = string(doc.revisionId);
    if (!tabId || !element || !revision) throw new NativeError('owner-identity-unavailable', 'The README has no verified text anchor or document revision for the setup comment.');
    // Intent is durable before any write. A lost response cannot be recovered
    // from user-editable comment reads, and must never trigger another write.
    const pending = { version: 1 as const, account: hub.account, hubId: hub.id, status: 'pending' as const };
    await writeNativeFile(pathFor(home), JSON.stringify(pending));
    const result = await google.call('docs', 'update_doc', { documentId: hub.id,
      writeControl: JSON.stringify({ requiredRevisionId: revision }),
      requests: [JSON.stringify({ insertComment: {
        content: 'BellOx-agent: Your Hub is connected. Comment on Projects to start work. The README list controls who may give agents work.',
        range: { tabId, startIndex: element.startIndex, endIndex: Number(element.startIndex) + 1 },
      } })],
    });
    if (!result.ok) throw uncertain();
    const replies = array(record(result.value).replies);
    const apiReplies = replies.flatMap(reply => array(reply.api_replies));
    if (replies.length !== 1 || (replies[0]?.errors !== undefined
      && (!Array.isArray(replies[0].errors) || replies[0].errors.length !== 0)) || apiReplies.length !== 1) throw uncertain();
    const thread = record(record(apiReplies[0]?.insertComment).commentThread);
    const post = record(thread.headPost), who = record(post.author);
    const user = string(who.user);
    if (!/^users\/[0-9]+$/.test(user) || who.anonymous === true || who.me === false
      || (who.emailAddress !== undefined && !same(string(who.emailAddress), hub.account))
      || !string(thread.commentId)) throw uncertain();
    // Recheck the account and active README membership after the write too.
    // Only this direct response supplies user; check() never reads comments.
    await check();
    await writeNativeFile(pathFor(home), JSON.stringify({ ...pending, status: 'bound', user,
      commentId: thread.commentId, ...(string(post.postId) ? { postId: post.postId } : {}) }));
    return { bound: true, reused: false };
  });
}

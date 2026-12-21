import { publicText } from './deliveryGoogle.js';
import { NativeError } from './store.js';

/** Archive text is never a source of mentions, cross-repository references or credentials. */
export function assertArchiveProjection(value: unknown, privateTerms: readonly string[] = []): void {
  const strings: string[] = [];
  function visit(item: unknown) {
    if (typeof item === 'string') strings.push(item);
    else if (Array.isArray(item)) item.forEach(visit);
    else if (item && typeof item === 'object') Object.values(item).forEach(visit);
  }
  visit(value);
  for (const raw of strings) {
    const text = raw.normalize('NFKC');
    if (!publicText(text) || /github_pat_[A-Za-z0-9_]+|@|&#(?:0*64|x0*40);?|&commat;|%40|#\d+|github\.com\/[^/\s]+\/[^/\s]+\/(?:issues|pull|discussions)\//i.test(text)
      || Array.from(text).some(char => { const code = char.charCodeAt(0); return (code < 32 && ![9, 10, 13].includes(code)) || code === 127; })
      || privateTerms.some(term => term.length > 0 && text.includes(term))) {
      throw new NativeError('archive-private-output', 'Archive fields contain private material, mentions or notification references. Nothing from those fields was published.');
    }
  }
}

/** Only the controller supplies citation links and labels in the Workspace reply. */
export function assertArchiveReply(reply: string): void {
  assertArchiveProjection(reply);
  if (/[<>[\]`*]/u.test(reply) || /(?:[a-z][a-z0-9+.-]*:|www\.|\b[\p{L}\p{N}-]+\.[a-z]{2,}\b|verified\s+archive|accepted\s+answer\s*:)/iu.test(reply.normalize('NFKC'))) {
    throw new NativeError('archive-private-output', 'The archive review reply must be plain text; the controller supplies the verified citations.');
  }
}

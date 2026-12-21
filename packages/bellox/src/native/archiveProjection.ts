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
  const text = reply.normalize('NFKC');
  // Colons, dotted identifiers, comparisons and array notation are ordinary
  // technical prose. Refuse link syntax/active markup, not those characters.
  const link = /(?:[a-z][a-z0-9+.-]*:\/\/|\b(?:mailto|javascript|vbscript|file|tel|sms):(?=\S)|\bdata:[^\s]*,|\bwww\.|(?:^|[\s(])\/\/[^\s/]+)/iu;
  const markup = /(?:!?\[[^\]\n]*\](?:\(|\s*\[)|^\s{0,3}\[[^\]\n]+\]:|<\/?(?:a|img|script|iframe|object|embed|style|svg|math|form|input|button|link|meta|base|audio|video|source)\b[^>\n]*>|```|~~~)/imu;
  const labels = text.replace(/<[^>\n]+>/g, '').replace(/[*_`~\\]/g, '');
  if (link.test(text) || markup.test(text) || /verified\s+archive|accepted\s+answer\s*:/iu.test(labels)) {
    throw new NativeError('archive-private-output', 'The archive review reply must be plain text; the controller supplies the verified citations.');
  }
}

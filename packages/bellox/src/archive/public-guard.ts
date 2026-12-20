const MESSAGES = {
  'invalid-config': 'Use a bounded list of nonempty private terms for public lookup.',
  'refused': 'Public lookup refused sensitive or uncertain query text.',
} as const;

export class PublicQueryError extends Error {
  constructor(readonly code: keyof typeof MESSAGES) { super(MESSAGES[code]); this.name = 'PublicQueryError'; }
}

// This is deliberately independent of publication hygiene and its fixture exemptions.
const LABELS = /\b(?:ids?|identifiers?|uuids?|guids?|sessions?|documents?|[a-z]*(?:credentials?|passwords?|passphrases?|secrets?|tokens?)|passwd|bearer|authorization|cookies?)\b/;
// Unknown label prefixes are unsafe too; ordinary words ending in these suffixes are also refused.
const COMPOUND_IDS = /\b[a-z]*(?:ids?|identifiers?|uuids?|guids?)\b/;
const KEY_LABEL = /\b(?:api|access|private|client|secret|signing|master|session|service|account|ssh|encryption) *keys?\b/;
const ACCESS_KEY_ID = /^(?:AKIA|ASIA)[A-Z0-9]{16}$/i;
const OPERATORS = /\b(?:and|or|not)\b/;
const compact = (value: string): string => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Fail closed locally; the returned string is the only query permitted to leave the caller. */
export function createPublicQueryGuard(privateTerms: readonly string[]): (query: unknown) => string {
  const terms: string[] = [];
  try {
    if (!Array.isArray(privateTerms)) throw new PublicQueryError('invalid-config');
    const length = privateTerms.length;
    if (!Number.isSafeInteger(length) || length < 0 || length > 128) throw new PublicQueryError('invalid-config');
    let total = 0;
    for (let index = 0; index < length; index++) {
      const term = privateTerms[index];
      if (typeof term !== 'string' || term.length > 256 || /[\p{C}\p{Zl}\p{Zp}]/u.test(term)) throw new PublicQueryError('invalid-config');
      total += term.length;
      const normalized = compact(term);
      if (!normalized || total > 8192) throw new PublicQueryError('invalid-config');
      terms.push(normalized);
    }
  } catch { throw new PublicQueryError('invalid-config'); }

  return (query: unknown): string => {
    // Only literal ASCII words, short numbers and ordinary spaces are supported.
    // Reject punctuation, non-ASCII forms and controls instead of decoding or stripping them.
    if (typeof query !== 'string' || query.length > 256 || !/^[A-Za-z0-9 ]+$/.test(query)) throw new PublicQueryError('refused');
    const normalized = query.trim().replace(/ +/g, ' ').toLowerCase();
    if (!normalized || LABELS.test(normalized) || COMPOUND_IDS.test(normalized) || KEY_LABEL.test(normalized) || OPERATORS.test(normalized)) throw new PublicQueryError('refused');
    for (const word of query.trim().split(/ +/)) {
      // Mixed alphanumeric, long, hexadecimal and irregularly capitalized words may be IDs or encoded secrets.
      if (word.length > 24 || ACCESS_KEY_ID.test(word) || (/\d/.test(word) && !/^\d{1,4}$/.test(word)) || /^[a-f\d]{8,}$/i.test(word) ||
        (/[a-z]/.test(word) && /[A-Z]/.test(word) && !/^[A-Z][a-z]+$/.test(word)) || /[bcdfghjklmnpqrstvwxz]{6}/i.test(word)) {
        throw new PublicQueryError('refused');
      }
    }
    const key = compact(normalized);
    if (terms.some((term) => key.includes(term))) throw new PublicQueryError('refused');
    return normalized;
  };
}

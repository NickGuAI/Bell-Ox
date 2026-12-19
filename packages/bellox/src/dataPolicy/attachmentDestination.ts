/** Server-selected storage is a separate destination from the chosen sync server. */
export function attachmentDestination(
  destination: string,
  serverUrl: string,
  allowedOrigins = process.env.BELLOX_ATTACHMENT_ORIGINS ?? '',
): { url: string; isServer: boolean } {
  const parse = (value: string): URL => {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('Attachment destination must be an HTTP(S) URL without user information');
    }
    return url;
  };
  const url = parse(destination);
  const isServer = url.origin === parse(serverUrl).origin;
  const allowed = allowedOrigins.split(',').filter(value => value.trim()).map(value => {
    const origin = parse(value.trim());
    if (origin.pathname !== '/' || origin.search || origin.hash) {
      throw new Error('BELLOX_ATTACHMENT_ORIGINS must contain comma-separated HTTP(S) origins');
    }
    return origin.origin;
  });
  if (!isServer && !allowed.includes(url.origin)) {
    // Do not include a signed URL or its query parameters in error/log text.
    throw new Error('External attachment storage is disabled. Explicitly select its origin with BELLOX_ATTACHMENT_ORIGINS.');
  }
  return { url: url.href, isServer };
}

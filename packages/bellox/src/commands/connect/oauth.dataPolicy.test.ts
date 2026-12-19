import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ createServer: vi.fn(), openBrowser: vi.fn(), exec: vi.fn() }));
vi.mock('http', () => ({ createServer: mocks.createServer }));
vi.mock('@/utils/browser', () => ({ openBrowser: mocks.openBrowser }));
vi.mock('child_process', () => ({ exec: mocks.exec }));

const providers = [
  { name: 'Claude', load: async () => (await import('./authenticateClaude')).authenticateClaude,
    authorize: 'https://claude.ai/oauth/authorize', token: 'https://console.anthropic.com/v1/oauth/token',
    redirect: 'http://localhost:54545/callback', contentType: 'application/json' },
  { name: 'Codex', load: async () => (await import('./authenticateCodex')).authenticateCodex,
    authorize: 'https://auth.openai.com/oauth/authorize', token: 'https://auth.openai.com/oauth/token',
    redirect: 'http://localhost:1455/auth/callback', contentType: 'application/x-www-form-urlencoded' },
  { name: 'Gemini', load: async () => (await import('./authenticateGemini')).authenticateGemini,
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token',
    redirect: 'http://localhost:54545/oauth2callback', contentType: 'application/x-www-form-urlencoded' },
];

type Callback = (request: { url: string }, response: {
  writeHead: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn>;
}) => Promise<void>;

describe('explicit provider OAuth data destinations', () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const listen = vi.fn((_port: number, _host: string, ready: () => void) => ready());
  let callback: Callback | undefined;
  const tokens = {
    access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', token_type: 'Bearer',
    expires_in: 3600, scope: 'synthetic-scope',
    id_token: `synthetic.${Buffer.from(JSON.stringify({ chatgpt_account_id: 'synthetic-account' })).toString('base64url')}.signature`,
  };

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.stubGlobal('fetch', fetch);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    callback = undefined;
    fetch.mockResolvedValue({ ok: true, json: async () => tokens } as Response);
    mocks.createServer.mockImplementation((handler?: Callback) => {
      if (handler) callback = handler;
      return { listen, once: vi.fn(), close: vi.fn((done?: () => void) => done?.()) };
    });
    mocks.openBrowser.mockResolvedValue(true);
    mocks.exec.mockImplementation((_command: string, done: (error: null, stdout: string) => void) => done(null, ''));
  });

  afterEach(() => {
    // The existing helpers leave a five-minute timeout after success.
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('imports all helpers without servers, browser launches, subprocesses or fetches', async () => {
    for (const provider of providers) await provider.load();
    expect(mocks.createServer).not.toHaveBeenCalled();
    expect(mocks.openBrowser).not.toHaveBeenCalled();
    expect(mocks.exec).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(providers)('$name exchanges only the explicit callback code at its provider endpoint', async (provider) => {
    const authenticate = await provider.load();
    const pending = authenticate();
    await vi.advanceTimersByTimeAsync(100);
    expect(fetch).not.toHaveBeenCalled();
    expect(listen.mock.calls.map(([, host]) => host)).toEqual(['127.0.0.1', '127.0.0.1']);
    let browserUrl: string;
    if (provider.name === 'Gemini') {
      expect(mocks.openBrowser).not.toHaveBeenCalled();
      expect(mocks.exec).toHaveBeenCalledOnce();
      const command = mocks.exec.mock.calls[0][0] as string;
      const launcher = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
      expect(command.startsWith(`${launcher} "`)).toBe(true);
      browserUrl = command.slice(launcher.length + 2, -1);
    } else {
      expect(mocks.exec).not.toHaveBeenCalled();
      expect(mocks.openBrowser).toHaveBeenCalledOnce();
      browserUrl = mocks.openBrowser.mock.calls[0][0] as string;
    }
    const authorize = new URL(browserUrl);
    expect(`${authorize.origin}${authorize.pathname}`).toBe(provider.authorize);
    expect(authorize.searchParams.get('redirect_uri')).toBe(provider.redirect);
    expect(authorize.searchParams.get('response_type')).toBe('code');
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authorize.searchParams.get('code_challenge')).toBeTruthy();
    expect(authorize.searchParams.get('scope')).toBeTruthy();
    const state = authorize.searchParams.get('state');
    expect(state).toBeTruthy();
    const callbackUrl = new URL(provider.redirect);
    callbackUrl.searchParams.set('code', 'synthetic-code');
    callbackUrl.searchParams.set('state', state!);
    expect(callback).toBeDefined();
    const response = { writeHead: vi.fn(), end: vi.fn() };
    await callback!({ url: `${callbackUrl.pathname}${callbackUrl.search}` }, response);
    const result = await pending;
    expect(fetch).toHaveBeenCalledOnce();
    const [destination, request] = fetch.mock.calls[0];
    expect(destination).toBe(provider.token);
    expect(request?.method).toBe('POST');
    expect(request?.headers).toEqual({ 'Content-Type': provider.contentType });
    const body = typeof request?.body === 'string'
      ? JSON.parse(request.body) : Object.fromEntries(request!.body as URLSearchParams);
    const expected: Record<string, unknown> = {
      grant_type: 'authorization_code', code: 'synthetic-code', redirect_uri: provider.redirect,
      client_id: authorize.searchParams.get('client_id'), code_verifier: expect.any(String),
    };
    if (provider.name === 'Claude') expected.state = state;
    if (provider.name === 'Gemini') expected.client_secret = expect.any(String);
    expect(body).toEqual(expected);
    expect(body.client_id).toBeTruthy();
    expect(body.code_verifier).toBeTruthy();
    expect(result).toMatchObject(provider.name === 'Claude'
      ? { raw: tokens, token: tokens.access_token, expires: expect.any(Number) }
      : provider.name === 'Codex' ? { access_token: tokens.access_token, account_id: 'synthetic-account' } : tokens);
    expect(response.end).toHaveBeenCalledOnce();
  });
});

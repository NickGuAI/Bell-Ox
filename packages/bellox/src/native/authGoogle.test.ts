import { describe, expect, it, vi } from 'vitest';
import { BELLOX_COMMANDS, fail, type GoogleResult, type Profile } from '../google/gwscli.js';
import { authorizeGoogle } from './authGoogle.js';

const signedIn: GoogleResult<Profile> = { ok: true, value: { emailAddress: 'owner@example.com' } };
function fixture(results: GoogleResult<Profile>[]) {
  const profile = vi.fn(async () => results.shift() ?? signedIn);
  const run = vi.fn(async () => true);
  const notice = vi.fn();
  return { profile, run, notice, locate: () => '/tools/gwscli' };
}

describe('native Google authorization', () => {
  it('pins the existing account during grant renewal without an explicit account argument', async () => {
    const deps = fixture([signedIn, { ok: true, value: { emailAddress: 'different@example.com' } }]);
    expect(await authorizeGoogle({ force: true }, deps)).toMatchObject({ ok: false, error: { kind: 'wrong-account' } });
    expect(deps.run).toHaveBeenCalledOnce();
  });

  it('installs a missing CLI, completes all command grants, and reads the resulting account', async () => {
    const deps = fixture([fail('not-installed', 'missing'), signedIn]);
    expect(await authorizeGoogle({}, deps)).toEqual(signedIn);
    expect(deps.run.mock.calls).toEqual([
      ['npm', ['install', '--global', '@googleworkspace/gwscli']],
      ['/tools/gwscli', ['auth', 'login', ...BELLOX_COMMANDS]],
    ]);
    expect(deps.profile).toHaveBeenCalledTimes(2);
  });

  it('reuses an installed sign-in without installing or prompting', async () => {
    const deps = fixture([signedIn]);
    expect(await authorizeGoogle({ account: 'OWNER@example.com' }, deps)).toEqual(signedIn);
    expect(deps.run).not.toHaveBeenCalled();
    expect(deps.notice).not.toHaveBeenCalled();
  });

  it('signs in when installed but signed out, and can renew grants for the same account', async () => {
    for (const current of [fail('not-signed-in', 'expired'), signedIn]) {
      const deps = fixture([current, signedIn]);
      expect(await authorizeGoogle({ account: 'owner@example.com', force: true }, deps)).toEqual(signedIn);
      expect(deps.run).toHaveBeenCalledExactlyOnceWith('/tools/gwscli', ['auth', 'login', ...BELLOX_COMMANDS]);
    }
  });

  it('refuses an existing wrong account before starting any sign-in', async () => {
    const deps = fixture([signedIn]);
    expect(await authorizeGoogle({ account: 'other@example.com', force: true }, deps)).toMatchObject({ ok: false, error: { kind: 'wrong-account' } });
    expect(deps.run).not.toHaveBeenCalled();
  });

  it('refuses a different account selected in the browser', async () => {
    const deps = fixture([fail('not-signed-in', 'missing'), signedIn]);
    expect(await authorizeGoogle({ account: 'other@example.com' }, deps)).toMatchObject({ ok: false, error: { kind: 'wrong-account' } });
    expect(deps.run).toHaveBeenCalledOnce();
  });

  it('does not turn network/permission failures into installation or login', async () => {
    const deps = fixture([fail('no-access', 'denied')]);
    expect(await authorizeGoogle({}, deps)).toMatchObject({ ok: false, error: { kind: 'no-access' } });
    expect(deps.run).not.toHaveBeenCalled();
  });

  it('stops at failed installation or cancelled consent', async () => {
    for (const kind of ['not-installed', 'not-signed-in'] as const) {
      const deps = fixture([fail(kind, 'missing')]);
      deps.run.mockResolvedValue(false);
      expect(await authorizeGoogle({}, deps)).toMatchObject({ ok: false, error: { kind } });
      expect(deps.profile).toHaveBeenCalledOnce();
      expect(deps.run).toHaveBeenCalledOnce();
    }
  });

  it('does not proceed when installation did not expose an executable', async () => {
    const deps = fixture([fail('not-installed', 'missing')]);
    expect(await authorizeGoogle({}, { ...deps, locate: () => undefined })).toMatchObject({ ok: false, error: { kind: 'not-installed' } });
    expect(deps.run).toHaveBeenCalledOnce();
  });
});

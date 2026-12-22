import { describe, expect, it, vi } from 'vitest';
import { ensureNativeWatch, handleNativeWatch } from './watch.js';
import { scheduleNativeWatch } from './watchSchedule.js';
import { deliverNativeComments } from './delivery.js';
import { readAllowedAuthors } from '../google/access.js';
import { withDeliveryStore } from './deliveryStore.js';
import { NativeError } from './store.js';

vi.mock('../google/hub.js', () => ({ readHub: vi.fn(async () => ({ id: 'hub', account: 'owner@example.test', filled: true })) }));
vi.mock('../google/access.js', () => ({ readAllowedAuthors: vi.fn(async () => ({ ok: true, value: { hub: { id: 'hub', account: 'owner@example.test' }, authors: ['Owner'], owner: 'Owner', source: 'readme' } })) }));
vi.mock('./store.js', async importOriginal => ({ ...await importOriginal<typeof import('./store.js')>(), readSession: vi.fn(async () => ({ threadId: 'oldblue' })) }));
vi.mock('./deliveryStore.js', () => ({ withDeliveryStore: vi.fn(async (_home, action) => action({})) }));
vi.mock('./delivery.js', () => ({ deliverNativeComments: vi.fn() }));
vi.mock('./watchSchedule.js', () => ({ scheduleNativeWatch: vi.fn(async () => ({ scheduled: true, reused: true, scheduler: 'cron', schedule: '* * * * *' })) }));

describe('production setup watch hook', () => {
  it('returns after installing one schedule without dispatching any comments', async () => {
    await expect(ensureNativeWatch('/fixture/home')).resolves.toBeUndefined();
    expect(scheduleNativeWatch).toHaveBeenCalledWith('/fixture/home');
    expect(deliverNativeComments).not.toHaveBeenCalled();
  });
  it('refuses to schedule against a changed Hub', async () => {
    vi.mocked(readAllowedAuthors).mockResolvedValueOnce({ ok: false, error: { kind: 'no-hub', message: 'missing', hint: 'setup' } });
    const before = vi.mocked(scheduleNativeWatch).mock.calls.length;
    await expect(ensureNativeWatch('/fixture/home')).rejects.toMatchObject({ code: 'access-failed' });
    expect(scheduleNativeWatch).toHaveBeenCalledTimes(before);
  });

  it('schedules while delivery is busy without opening, releasing or changing its lock', async () => {
    vi.mocked(withDeliveryStore).mockRejectedValue(new NativeError('watch-busy', 'Delivery is running.'));
    const before = vi.mocked(scheduleNativeWatch).mock.calls.length;
    await expect(ensureNativeWatch('/fixture/home')).resolves.toBeUndefined();
    expect(scheduleNativeWatch).toHaveBeenCalledTimes(before + 1);
    expect(withDeliveryStore).not.toHaveBeenCalled();
    expect(deliverNativeComments).not.toHaveBeenCalled();
  });

  it('shows actionable scheduling failure for the retry command', async () => {
    const print = vi.fn();
    const schedule = vi.fn<typeof scheduleNativeWatch>().mockRejectedValue(new NativeError('scheduler-unavailable', 'System crontab is unavailable.'));
    expect(await handleNativeWatch(['hub', 'watch', '--json'], { home: '/fixture/home', print, schedule })).toBe(1);
    expect(JSON.parse(print.mock.calls[0][0])).toMatchObject({ code: 'scheduler-unavailable', error: expect.stringContaining('/usr/bin/crontab') });
    expect(print.mock.calls[0][0]).toContain('oxbell hub watch');
    expect(print.mock.calls[0][0]).not.toContain('uncertain actions');
  });
});

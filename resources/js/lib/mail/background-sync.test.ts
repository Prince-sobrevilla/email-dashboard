import type { Preferences } from '@/types';
import type { MailAccount, MailNotification } from '@/types/mail';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POLL_VISIBLE_MS, toAlert, useBackgroundSync } from './background-sync';
import { createMailboxStore } from './demo-store';

vi.mock('@inertiajs/react', () => ({ router: { on: () => () => undefined } }));

const account = (id: string, unread = 0): MailAccount => ({
    id,
    provider: 'gmail',
    email: `owner${id}@example.test`,
    name: `Owner ${id}`,
    nickname: `Acct${id}`,
    color: 'violet',
    icon: 'briefcase',
    avatarUrl: null,
    status: 'connected',
    statusMessage: null,
    unreadCount: unread,
    lastSyncedAt: null,
    isDefault: id === '1',
    signature: '',
});

const note = (id: number, accountId = '1', o: Partial<MailNotification> = {}): MailNotification => ({
    id,
    accountId,
    threadId: `${accountId}:t${id}`,
    sender: 'Synthetic Sender',
    subject: `Synthetic ${id}`,
    silent: false,
    read: false,
    at: '2026-12-03T10:00:00Z',
    ...o,
});

const prefs = { notifications: { newMail: true, sound: false, desktop: false } } as Preferences;

let status: {
    accounts: { id: string; version: string; unread: number }[];
    notifications: MailNotification[];
    latestId: number;
    quiet: boolean;
    available: boolean;
    sync?: Preferences['sync'];
};
let polls = 0;

function poll(accounts = status.accounts) {
    return {
        ...status,
        unseen: 0,
        accounts: accounts.map((a) => ({ health: 'up_to_date', lastSyncedAt: '2026-12-03T10:00:00Z', error: null, muted: false, ...a })),
    };
}

function mount(hooks = { changed: vi.fn(), notice: vi.fn(), openThread: vi.fn() }) {
    const store = createMailboxStore({
        accounts: [account('1', 2), account('2')],
        labels: [],
        threads: [],
        view: { accountId: null, folder: 'inbox', category: 'primary', labelId: null, query: '' },
        openThreadId: null,
        loading: false,
        remote: {
            status: 'ready',
            error: null,
            nextPageToken: null,
            loadingMore: false,
            partial: false,
            estimate: 0,
            counts: {},
            reader: { status: 'idle', error: null, images: false, thread: null },
            pending: [],
            notice: null,
        },
    });
    const hook = renderHook(() => useBackgroundSync(store, hooks, 7, prefs, true));
    return { store, hooks, hook };
}

async function tick() {
    await act(async () => {
        await vi.advanceTimersByTimeAsync(POLL_VISIBLE_MS);
    });
}

beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
    document.title = 'Inbox - Email';
    polls = 0;
    status = {
        accounts: [
            { id: '1', version: 'v1', unread: 2 },
            { id: '2', version: 'w1', unread: 0 },
        ],
        notifications: [],
        latestId: 5,
        quiet: false,
        available: true,
    };
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
            expect(url).toMatch(/^\/mail\/sync-status\?after=\d+$/); // only the local backend, never Gmail
            polls++;
            return new Response(JSON.stringify(poll()), { status: 200 });
        }),
    );
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('toAlert', () => {
    it('keeps only new, audible, unread notifications from unmuted accounts, oldest first', () => {
        const items = [note(9), note(8, '2'), note(7, '1', { silent: true }), note(6, '1', { read: true }), note(4)];
        expect(toAlert(items, 5, new Set(['2'])).map((n) => n.id)).toEqual([9]);
    });
});

describe('useBackgroundSync', () => {
    it('respects a paused preference from another tab and refreshes cached views when resumed', async () => {
        const { hooks } = mount();
        await tick();
        status = { ...status, sync: { enabled: false, seconds: 60 }, accounts: [{ id: '1', version: 'v2', unread: 4 }, status.accounts[1]] };
        await tick();
        expect(hooks.changed).not.toHaveBeenCalled();
        status = { ...status, sync: { enabled: true, seconds: 60 } };
        await tick();
        expect(hooks.changed).toHaveBeenCalledTimes(1);
        expect(hooks.changed).toHaveBeenCalledWith(['1']); // only the account whose cursor moved while paused
    });
    it('reloads nothing when the server switch turns on in an open tab and no account changed', async () => {
        status = { ...status, available: false };
        const { hooks } = mount();
        await tick();
        status = { ...status, available: true };
        await tick();
        await tick();
        expect(hooks.changed).not.toHaveBeenCalled();
    });
    it('does not reload provider views from status changes when the server switch is off', async () => {
        const { hooks, store } = mount();
        await tick();
        status = { ...status, available: false, accounts: [{ id: '1', version: 'v2', unread: 4 }, status.accounts[1]] };
        await tick();
        expect(store.getState().accounts[0].unreadCount).toBe(4);
        expect(hooks.changed).not.toHaveBeenCalled();
    });
    it('keeps one poll in flight when the tab becomes visible repeatedly', async () => {
        let complete!: (response: Response) => void;
        const fetch = vi.fn(
            () =>
                new Promise<Response>((resolve) => {
                    complete = resolve;
                }),
        );
        vi.stubGlobal('fetch', fetch);
        const { hook } = mount();
        await act(async () => {
            document.dispatchEvent(new Event('visibilitychange'));
            document.dispatchEvent(new Event('visibilitychange'));
            await vi.advanceTimersByTimeAsync(POLL_VISIBLE_MS * 2);
        });
        expect(fetch).toHaveBeenCalledTimes(1);
        await act(async () => {
            complete(new Response(JSON.stringify(poll()), { status: 200 }));
        });
        await tick();
        expect(fetch).toHaveBeenCalledTimes(2);
        hook.unmount();
    });

    it('does not alert for mail that existed before the tab opened, then alerts once for new mail', async () => {
        const { hooks } = mount();
        await tick();
        expect(hooks.notice).not.toHaveBeenCalled();
        expect(window.localStorage.getItem('mail.notified.7')).toBe('5');

        status = { ...status, notifications: [note(6)], latestId: 6, accounts: [{ id: '1', version: 'v2', unread: 3 }, status.accounts[1]] };
        await tick();
        expect(hooks.notice).toHaveBeenCalledTimes(1);
        expect(hooks.notice.mock.calls[0][0]).toContain('Acct1');
        expect(hooks.changed).toHaveBeenCalledWith(['1']);

        await tick(); // same answer again
        expect(hooks.notice).toHaveBeenCalledTimes(1);
        expect(hooks.changed).toHaveBeenCalledTimes(1);
    });

    it('a second tab or a reload never repeats an alert', async () => {
        const first = mount();
        await tick();
        status = { ...status, notifications: [note(6)], latestId: 6 };
        await tick();
        expect(first.hooks.notice).toHaveBeenCalledTimes(1);

        const second = mount();
        await tick();
        expect(second.hooks.notice).not.toHaveBeenCalled();
    });

    it('claims alerts through the browser lock shared by tabs', async () => {
        const request = vi.fn(async (_key: string, callback: () => void) => callback());
        Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
        try {
            const first = mount();
            const second = mount();
            await tick();
            status = { ...status, notifications: [note(6)], latestId: 6 };
            await tick();
            expect(request).toHaveBeenCalledWith('mail.notified.7', expect.any(Function));
            expect(first.hooks.notice.mock.calls.length + second.hooks.notice.mock.calls.length).toBe(1);
        } finally {
            Reflect.deleteProperty(navigator, 'locks');
        }
    });

    it('stays quiet during quiet hours', async () => {
        const { hooks } = mount();
        await tick();
        status = { ...status, notifications: [note(6)], latestId: 6, quiet: true };
        await tick();
        expect(hooks.notice).not.toHaveBeenCalled();
    });

    it('updates unread badges and the tab title from the poll', async () => {
        const { store } = mount();
        await tick();
        status = {
            ...status,
            accounts: [
                { id: '1', version: 'v1', unread: 4 },
                { id: '2', version: 'w1', unread: 3 },
            ],
        };
        await tick();
        expect(store.getState().accounts.map((a) => a.unreadCount)).toEqual([4, 3]);
        expect(document.title).toBe('(7) Inbox - Email');
    });

    it('polls the local backend only, and less often while hidden', async () => {
        mount();
        await tick();
        const visible = polls;
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
        await tick();
        await tick();
        await tick();
        expect(polls - visible).toBeLessThanOrEqual(1);
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    });
});

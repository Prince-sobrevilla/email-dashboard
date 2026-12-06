import type { Preferences } from '@/types';
import type { BackgroundStatus, MailNotification } from '@/types/mail';
import { router } from '@inertiajs/react';
import { useEffect, useRef } from 'react';
import type { MailboxStore } from './demo-store';
import { getJson, sendJson } from './server-mailbox';

/**
 * Real-time UI for background sync (docs/BACKGROUND_SYNC.md, docs/NOTIFICATIONS.md). Each tab polls this app's own
 * database (never Gmail): every 3 s while visible (so Gmail push reaches the screen in seconds), every 60 s while hidden. An account whose cursor moved is
 * reloaded from the server cache; new mail raises an in-app notice and, if allowed, a desktop alert and a sound.
 */
export const POLL_VISIBLE_MS = 3_000;
export const POLL_HIDDEN_MS = 60_000;

interface StatusResponse extends BackgroundStatus {
    notifications: MailNotification[];
    sync?: Preferences['sync'];
}

export interface BackgroundHooks {
    /** Accounts whose mail changed: reload their cached lists and counters. */
    changed(accountIds: string[]): void;
    /** In-app notice for new mail. */
    notice(text: string): void;
    openThread(threadId: string): void;
}

/** Highest notification ID already alerted, shared by all tabs of this user so a refresh or a second tab never repeats one. */
const watermarkKey = (userId: unknown) => `mail.notified.${userId}`;

function readWatermark(userId: unknown): number | null {
    try {
        const v = window.localStorage.getItem(watermarkKey(userId));
        return v === null ? null : Number(v) || 0;
    } catch {
        return null;
    }
}

function writeWatermark(userId: unknown, id: number) {
    try {
        window.localStorage.setItem(watermarkKey(userId), String(id));
    } catch {
        /* Browser storage may be unavailable: alerts then follow this tab only. */
    }
}

/** A short two-note chime from the Web Audio API (no audio file, nothing downloaded). */
export function playChime() {
    try {
        const ctx = new AudioContext();
        [880, 1320].forEach((hz, i) => {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.frequency.value = hz;
            gain.gain.setValueAtTime(0.08, ctx.currentTime + i * 0.12);
            gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.12 + 0.18);
            osc.connect(gain).connect(ctx.destination);
            osc.start(ctx.currentTime + i * 0.12);
            osc.stop(ctx.currentTime + i * 0.12 + 0.2);
        });
        setTimeout(() => void ctx.close(), 600);
    } catch {
        /* Audio unavailable or blocked until the user interacts with the page. */
    }
}

export function describe(n: MailNotification, accountName: string): { title: string; body: string } {
    return {
        title: `New mail · ${accountName}`,
        body: [n.sender, n.subject].filter(Boolean).join(' — ') || 'You have a new message.',
    };
}

/** What to alert for a poll's notifications (pure, for tests): new since the watermark, not silent, not muted. */
export function toAlert(items: MailNotification[], watermark: number, muted: Set<string>): MailNotification[] {
    return items.filter((n) => n.id > watermark && !n.silent && !n.read && !muted.has(n.accountId)).sort((a, b) => a.id - b.id);
}

export function useBackgroundSync(
    store: MailboxStore,
    hooks: BackgroundHooks,
    userId: unknown,
    preferences: Preferences | undefined,
    enabled: boolean,
) {
    // Read at alert time: saving settings changes them without restarting the poll.
    const prefs = useRef(preferences);
    prefs.current = preferences;
    useEffect(() => {
        if (!enabled || typeof window === 'undefined') return;
        let stopped = false;
        let inFlight = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let versions: Map<string, string> | null = null;
        let after = readWatermark(userId);

        const apply = (data: StatusResponse) => {
            const byId = new Map(data.accounts.map((a) => [a.id, a]));
            store.update((s) => ({
                ...s,
                accounts: s.accounts.map((a) => {
                    const b = byId.get(a.id);
                    return b && (b.unread !== a.unreadCount || b.lastSyncedAt !== a.lastSyncedAt)
                        ? { ...a, unreadCount: b.unread, lastSyncedAt: b.lastSyncedAt ?? a.lastSyncedAt }
                        : a;
                }),
                remote: s.remote
                    ? {
                          ...s.remote,
                          background: {
                              accounts: data.accounts,
                              unseen: data.unseen,
                              latestId: data.latestId,
                              quiet: data.quiet,
                              available: data.available,
                          },
                          counts: Object.fromEntries(
                              Object.entries(s.remote.counts).map(([id, c]) => [id, byId.has(id) ? { ...c, inbox: byId.get(id)!.unread } : c]),
                          ),
                      }
                    : s.remote,
            }));

            // The first poll only learns the versions: the page already shows what the server had.
            const allowed = data.available && data.sync?.enabled !== false && prefs.current?.sync?.enabled !== false;
            const changed = versions && allowed ? data.accounts.filter((a) => versions!.get(a.id) !== a.version).map((a) => a.id) : [];
            // While paused, keep the versions last shown: on resume only accounts whose cursor moved meanwhile reload,
            // never every account (each reload can cost several Gmail requests for its counters).
            if (!versions || allowed) versions = new Map(data.accounts.map((a) => [a.id, a.version]));
            if (changed.length) hooks.changed(changed);
        };

        const alert = (data: StatusResponse) => {
            const stored = readWatermark(userId);
            if (stored === null || after === null) {
                // First visit: everything up to now counts as seen, so nothing old pops up.
                after = data.latestId;
                writeWatermark(userId, data.latestId);
                return;
            }
            const watermark = Math.max(stored, after);
            const fresh = toAlert(data.notifications, watermark, new Set(data.accounts.filter((a) => a.muted).map((a) => a.id)));
            after = Math.max(watermark, data.latestId);
            writeWatermark(userId, after);
            const preferences = prefs.current;
            if (!fresh.length || !preferences?.notifications.newMail || data.quiet) return;

            const accounts = store.getState().accounts;
            const name = (id: string) => accounts.find((a) => a.id === id)?.nickname ?? 'Account';
            const latest = fresh[fresh.length - 1];
            const text = fresh.length === 1 ? describe(latest, name(latest.accountId)) : { title: `${fresh.length} new messages`, body: '' };
            hooks.notice([text.title, text.body].filter(Boolean).join(': '));
            if (document.visibilityState === 'visible') void markNotificationsRead().catch(() => undefined);
            if (preferences.notifications.sound) playChime();
            if (
                preferences.notifications.desktop &&
                document.visibilityState !== 'visible' &&
                'Notification' in window &&
                Notification.permission === 'granted'
            ) {
                for (const n of fresh.slice(-3)) {
                    const d = describe(n, name(n.accountId));
                    // The tag collapses the same notification shown by two tabs into one.
                    const shown = new Notification(d.title, { body: d.body, tag: `mail-${n.id}`, silent: true });
                    shown.onclick = () => {
                        window.focus();
                        if (n.threadId) hooks.openThread(n.threadId);
                        shown.close();
                    };
                }
            }
        };

        const tick = async () => {
            if (stopped || inFlight) return;
            clearTimeout(timer);
            inFlight = true;
            try {
                const data = await getJson<StatusResponse>(`/mail/sync-status?after=${after ?? 0}`);
                if (stopped) return;
                apply(data);
                // localStorage alone cannot claim a notification atomically across separate browser tabs.
                if (navigator.locks) {
                    await navigator.locks.request(watermarkKey(userId), () => {
                        if (!stopped) alert(data);
                    });
                } else {
                    alert(data);
                }
            } catch {
                /* Offline or signed out: try again on the next tick. */
            } finally {
                inFlight = false;
            }
            if (!stopped) timer = setTimeout(tick, document.visibilityState === 'visible' ? POLL_VISIBLE_MS : POLL_HIDDEN_MS);
        };
        const onVisible = () => {
            if (document.visibilityState !== 'visible') return;
            clearTimeout(timer);
            void tick();
        };
        void tick();
        document.addEventListener('visibilitychange', onVisible);
        return () => {
            stopped = true;
            clearTimeout(timer);
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, [store, hooks, userId, enabled]);

    // Combined unread in the tab title; reapplied after Inertia sets a page's own title.
    useEffect(() => {
        if (!enabled) return;
        const set = () => {
            const total = store.getState().accounts.reduce((n, a) => n + (a.status === 'disconnected' ? 0 : a.unreadCount), 0);
            const base = document.title.replace(/^\(\d+\+?\) /, '');
            const next = total > 0 ? `(${total > 999 ? '999+' : total}) ${base}` : base;
            if (document.title !== next) document.title = next;
        };
        set();
        const unsubscribe = store.subscribe(set);
        const off = router.on?.('navigate', () => setTimeout(set, 0));
        return () => {
            unsubscribe();
            off?.();
        };
    }, [store, enabled]);
}

/** Sync Now / Retry failed accounts: queued on the server, so they finish even if this tab closes. */
export async function requestSync(failedOnly = false): Promise<number> {
    const { data } = await sendJson<{ queued: number }>('POST', '/mail/sync', failedOnly ? { failed: true } : {});
    return data.queued;
}

export async function markNotificationsRead(): Promise<void> {
    await sendJson('POST', '/mail/notifications/read');
}

import type { MailThread } from '@/types/mail';

export interface AccountPage {
    threads: MailThread[];
    nextPageToken: string | null;
    estimate: number;
    partial: boolean;
    sync?: string;
    before?: number;
    stale?: boolean;
    error?: string;
    reason?: string;
}

export interface AccountHealth {
    id: string;
    status: 'pending' | 'ready' | 'failed';
    error?: string;
    reason?: string;
    syncing?: boolean;
    stale?: boolean;
}

interface Stream {
    id: string;
    buffer: MailThread[];
    cursor: string | null;
    done: boolean;
    seen: Set<string>;
    health: AccountHealth;
    estimate: number;
    before?: number;
}

/** Two accounts at a time, in input order; reused for reads and grouped writes. */
export async function accountPool<T>(items: T[], work: (item: T) => Promise<void>) {
    let index = 0;
    await Promise.all(
        Array.from({ length: Math.min(2, items.length) }, async () => {
            while (index < items.length) await work(items[index++]);
        }),
    );
}

/**
 * A lazy k-way merge. Never consume a head until every healthy stream has a head or is exhausted.
 * Buffers and cursors belong to this view, never to a selected account or the currently open reader.
 */
export class UnifiedPagination {
    readonly before = Math.floor(Date.now() / 1000);
    readonly streams: Stream[];
    private running: Promise<MailThread[]> | null = null;

    constructor(ids: string[]) {
        this.streams = [...new Set(ids)].sort().map((id) => ({
            id,
            buffer: [],
            cursor: null,
            done: false,
            seen: new Set(),
            health: { id, status: 'pending' },
            estimate: 0,
        }));
    }

    get health() {
        return this.streams.map((s) => ({ ...s.health }));
    }
    get hasMore() {
        return this.streams.some((s) => s.health.status !== 'failed' && (!s.done || s.buffer.length > 0));
    }
    get estimate() {
        return this.streams.reduce((n, s) => n + s.estimate, 0);
    }

    retry(id: string) {
        const s = this.streams.find((s) => s.id === id);
        if (s?.health.status === 'failed') {
            s.health = { id, status: 'pending' };
            // Restart just this provider stream. Seen identities suppress overlap after an expired token.
            s.cursor = null;
            s.done = false;
        }
    }

    next(fetchPage: (id: string, cursor: string | null, before: number) => Promise<AccountPage>, progress: () => void, signal: AbortSignal) {
        if (this.running) return this.running;
        this.running = this.merge(fetchPage, progress, signal).finally(() => {
            this.running = null;
        });
        return this.running;
    }

    private async merge(
        fetchPage: (id: string, cursor: string | null, before: number) => Promise<AccountPage>,
        progress: () => void,
        signal: AbortSignal,
    ) {
        const rows: MailThread[] = [];
        // A duplicate-only provider page must not turn into an unbounded historical scan in one click.
        let rounds = 0;
        while (rows.length < 50 && !signal.aborted) {
            const empty = this.streams.filter((s) => !s.done && !s.buffer.length && s.health.status !== 'failed');
            if (empty.length && ++rounds > 20) break;
            await accountPool(empty, async (s) => {
                if (signal.aborted) return;
                try {
                    const page = await fetchPage(s.id, s.cursor, s.before ?? this.before);
                    if (signal.aborted) return;
                    // Keep the cursor on this page until all its metadata can be loaded on explicit retry.
                    if (page.partial) throw new Error('Some message headers could not be loaded. Retry this account.');
                    if (page.nextPageToken && page.nextPageToken === s.cursor)
                        throw new Error('Gmail repeated a pagination cursor. Refresh this view.');
                    s.buffer = page.threads
                        .filter((t) => {
                            if (t.accountId !== s.id || s.seen.has(t.id)) return false;
                            s.seen.add(t.id);
                            return true;
                        })
                        .sort((a, b) => Date.parse(b.lastMessageAt) - Date.parse(a.lastMessageAt));
                    s.cursor = page.nextPageToken;
                    s.before = page.before ?? s.before;
                    s.done = !s.cursor;
                    s.estimate = page.estimate;
                    s.health = {
                        id: s.id,
                        status: 'ready',
                        syncing: page.sync === 'busy',
                        stale: page.stale,
                        error: page.error,
                        reason: page.reason,
                    };
                } catch (e) {
                    if (!signal.aborted)
                        s.health = { id: s.id, status: 'failed', error: (e as Error).message, reason: (e as { reason?: string }).reason };
                }
                progress();
            });
            if (signal.aborted) break;
            if (this.streams.some((s) => !s.done && !s.buffer.length && s.health.status !== 'failed')) continue;
            // Equal timestamps: account ID, then stable provider order within that account.
            const heads = this.streams
                .filter((s) => s.buffer.length && s.health.status !== 'failed')
                .sort((a, b) => Date.parse(b.buffer[0].lastMessageAt) - Date.parse(a.buffer[0].lastMessageAt) || a.id.localeCompare(b.id));
            if (!heads.length) break;
            rows.push(heads[0].buffer.shift()!);
        }
        return rows;
    }
}

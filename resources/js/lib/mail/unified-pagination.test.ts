import type { MailThread } from '@/types/mail';
import { describe, expect, it } from 'vitest';
import { UnifiedPagination } from './unified-pagination';

const row = (id: string, n: number, time = 2000000000000 - n * 1000): MailThread => ({
    id: `${id}:t${n}`,
    accountId: id,
    lastMessageAt: new Date(time).toISOString(),
    subject: 'Synthetic',
    snippet: '',
    participants: 'Synthetic sender',
    unread: true,
    starred: false,
    folders: ['inbox'],
    category: 'primary',
    hasAttachments: false,
    labelIds: [],
    messages: [],
});
const page = (threads: MailThread[], nextPageToken: string | null = null) => ({ threads, nextPageToken, estimate: 1000, partial: false });

describe('unified provider pagination', () => {
    it('continues a persisted page using its original cutoff rather than the new tab clock', async () => {
        const merge = new UnifiedPagination(['a']);
        const cutoffs: number[] = [];
        await merge.next(
            async (id, cursor, before) => {
                cutoffs.push(before);
                return {
                    ...page(
                        Array.from({ length: 20 }, (_, i) => row(id, (cursor ? 20 : 0) + i)),
                        cursor ? null : 'next',
                    ),
                    before: 1700000000,
                };
            },
            () => {},
            new AbortController().signal,
        );
        expect(cutoffs).toHaveLength(2);
        expect(cutoffs[1]).toBe(1700000000);
    });
    it('reports overlapping synchronization and authorization failures independently', async () => {
        const merge = new UnifiedPagination(['a', 'b']);
        const rows = await merge.next(
            async (id) => {
                if (id === 'b') throw Object.assign(new Error('Reconnect required'), { reason: 'reauth_required' });
                return { ...page([row(id, 1)]), sync: 'busy' };
            },
            () => {},
            new AbortController().signal,
        );
        expect(rows).toHaveLength(1);
        expect(merge.health[0].syncing).toBe(true);
        expect(merge.health[1].reason).toBe('reauth_required');
    });
    it('refills a dominant account before taking older heads; retains unused rows across pages', async () => {
        const merge = new UnifiedPagination(['2', '1']);
        const calls: string[] = [];
        const fetch = async (id: string, cursor: string | null) => {
            calls.push(`${id}:${cursor}`);
            const start = Number(cursor ?? 0);
            const size = id === '1' ? 120 : 21;
            return page(
                Array.from({ length: Math.min(20, size - start) }, (_, i) =>
                    row(id, start + i, 2000000000000 - (start + i + (id === '2' ? 100 : 0)) * 1000),
                ),
                start + 20 < size ? String(start + 20) : null,
            );
        };
        const all: MailThread[] = [];
        while (merge.hasMore) all.push(...(await merge.next(fetch, () => {}, new AbortController().signal)));
        expect(all).toHaveLength(141);
        expect(new Set(all.map((r) => r.id)).size).toBe(141);
        expect(all.slice(0, 50).every((r) => r.accountId === '1')).toBe(true);
        expect(all.map((r) => r.lastMessageAt)).toEqual(
            all
                .map((r) => r.lastMessageAt)
                .sort()
                .reverse(),
        );
        expect(calls.filter((c) => c === '2:null')).toHaveLength(1);
    });

    it('keeps equal timestamps and copies in separate accounts deterministic across page boundaries', async () => {
        const merge = new UnifiedPagination(['b', 'a']);
        const fetch = async (id: string, cursor: string | null) =>
            page(
                Array.from({ length: 20 }, (_, i) => row(id, Number(cursor ?? 0) + i, 2000000000000)),
                cursor ? null : '20',
            );
        const first = await merge.next(fetch, () => {}, new AbortController().signal);
        const second = await merge.next(fetch, () => {}, new AbortController().signal);
        expect([...first, ...second]).toHaveLength(80);
        expect(first.slice(0, 40).every((r) => r.accountId === 'a')).toBe(true);
        expect(first[40].id).toBe('b:t0');
    });

    it('does not advance failed metadata pages; retries only the failed account without duplicating good rows', async () => {
        const merge = new UnifiedPagination(['a', 'b']);
        let failed = true;
        const calls: string[] = [];
        const fetch = async (id: string) => {
            calls.push(id);
            return { ...page([row(id, 1)]), partial: id === 'b' && failed };
        };
        expect((await merge.next(fetch, () => {}, new AbortController().signal)).map((r) => r.id)).toEqual(['a:t1']);
        expect(merge.health[1].status).toBe('failed');
        failed = false;
        merge.retry('b');
        expect((await merge.next(fetch, () => {}, new AbortController().signal)).map((r) => r.id)).toEqual(['b:t1']);
        expect(calls).toEqual(['a', 'b', 'b']);
    });

    it('suppresses overlapping provider rows and bounds duplicate-only scans', async () => {
        const merge = new UnifiedPagination(['a']);
        let calls = 0;
        const rows = await merge.next(
            async () => page([row('a', 1)], String(++calls)),
            () => {},
            new AbortController().signal,
        );
        expect(rows).toHaveLength(1);
        expect(calls).toBe(20);
        expect(merge.hasMore).toBe(true);
    });

    it('deduplicates simultaneous pagination requests and drops aborted work', async () => {
        const merge = new UnifiedPagination(['a']);
        const abort = new AbortController();
        let calls = 0;
        const fetch = async () => {
            calls++;
            await Promise.resolve();
            return page([row('a', 1)]);
        };
        const one = merge.next(fetch, () => {}, abort.signal);
        const two = merge.next(fetch, () => {}, abort.signal);
        expect(one).toBe(two);
        abort.abort();
        expect(await one).toEqual([]);
        expect(calls).toBe(1);
    });

    for (const count of [1, 10, 25, 50, 100])
        it(`bounds fetching and concurrency with ${count} accounts containing 1000 messages each`, async () => {
            const merge = new UnifiedPagination(Array.from({ length: count }, (_, i) => String(i + 1)));
            let active = 0,
                peak = 0,
                calls = 0;
            const fetch = async (id: string, cursor: string | null) => {
                active++;
                peak = Math.max(peak, active);
                calls++;
                await Promise.resolve();
                const start = Number(cursor ?? 0);
                active--;
                return page(
                    Array.from({ length: 20 }, (_, n) => row(id, start + n, 2000000000000 - ((start + n) * count + Number(id)) * 1000)),
                    start + 20 < 1000 ? String(start + 20) : null,
                );
            };
            const start = performance.now();
            const first = await merge.next(fetch, () => {}, new AbortController().signal);
            const next = await merge.next(fetch, () => {}, new AbortController().signal);
            expect(first).toHaveLength(50);
            expect(next).toHaveLength(50);
            expect(peak).toBeLessThanOrEqual(2);
            expect(calls * 20).toBeLessThanOrEqual(Math.max(120, count * 20));
            expect(new Set([...first, ...next].map((r) => r.id)).size).toBe(100);
            console.info(
                JSON.stringify({
                    synthetic: true,
                    accounts: count,
                    twoPagesMs: Math.round((performance.now() - start) * 100) / 100,
                    providerPages: calls,
                    metadataRows: calls * 20,
                    peakAccountRequests: peak,
                }),
            );
        });
});

/**
 * MailboxController backed by the Laravel app and, through it, Gmail.
 * Accounts are real Gmail connections; connecting, reconnecting and permission upgrades leave for Google's consent page.
 * Lists load page by page (50 rows) for the selected account only; conversations load when opened.
 * Every request is tied to the view that asked for it, so a slow answer for another account or folder is
 * dropped instead of overwriting what is on screen. Mailbox changes (Phase 06) are applied on screen at once and
 * rolled back for any conversation Gmail refused; drafts and sends go to the account that holds them.
 */
import type { Preferences } from '@/types';
import type {
    AccountColor,
    Attachment,
    BulkActionWithLabel,
    ComposeDraft,
    MailAccount,
    MailboxController,
    MailboxState,
    MailCounts,
    MailThread,
    MailView,
    RemoteMailState,
    SendResult,
} from '@/types/mail';
import { router, usePage } from '@inertiajs/react';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { useBackgroundSync } from './background-sync';
import { createController, createMailboxStore, type MailboxStore } from './demo-store';
import { accountPool, UnifiedPagination } from './unified-pagination';

export const NOT_CONNECTED_YET = 'Not available yet.';
export const READ_ONLY = 'This account has read-only Gmail access. Upgrade its permissions to send and organize mail. Nothing was changed.';

/** A list shown again within this time is not re-requested; older ones are shown at once and revalidated. */
const LIST_TTL_MS = 30_000;
const THREAD_TTL_MS = 60_000;
const LABEL_TTL_MS = 60_000;
const LABEL_COLORS: AccountColor[] = ['violet', 'sage', 'clay', 'amber', 'sky', 'teal', 'rose', 'slate'];

const visit = { preserveScroll: true, preserveState: true, only: ['mailbox'] };

export class MailRequestError extends Error {
    constructor(
        message: string,
        public reason?: string,
        public status = 0,
    ) {
        super(message);
    }
}

export async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
    let response: Response;
    try {
        response = await fetch(url, {
            headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
            credentials: 'same-origin',
            signal,
        });
    } catch (e) {
        if ((e as Error).name === 'AbortError') throw e;
        throw new MailRequestError('You appear to be offline. Check your connection and try again.', 'network');
    }
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
        if (response.status === 401 || response.status === 419)
            throw new MailRequestError('Your session ended. Sign in again.', 'session', response.status);
        throw new MailRequestError(body.message ?? 'Something went wrong. Please try again.', body.reason, response.status);
    }
    return body as T;
}

/** The CSRF token Laravel puts in the XSRF-TOKEN cookie (what Inertia's own requests send). */
function xsrfToken(): string {
    const match = document.cookie.match(/(?:^|;\s*)XSRF-TOKEN=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : '';
}

export async function sendJson<T>(
    method: 'POST' | 'DELETE' | 'PATCH',
    url: string,
    body?: unknown | FormData,
    signal?: AbortSignal,
): Promise<{ data: T; status: number }> {
    let response: Response;
    const form = body instanceof FormData;
    try {
        response = await fetch(url, {
            method,
            headers: {
                Accept: 'application/json',
                'X-Requested-With': 'XMLHttpRequest',
                'X-XSRF-TOKEN': xsrfToken(),
                ...(form || body === undefined ? {} : { 'Content-Type': 'application/json' }),
            },
            credentials: 'same-origin',
            signal,
            body: form ? (body as FormData) : body === undefined ? undefined : JSON.stringify(body),
        });
    } catch {
        throw new MailRequestError('You appear to be offline. Check your connection and try again.', 'network');
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        if (response.status === 401 || response.status === 419)
            throw new MailRequestError('Your session ended. Sign in again.', 'session', response.status);
        const first = data.errors ? (Object.values(data.errors as Record<string, string[]>)[0]?.[0] ?? null) : null;
        throw new MailRequestError(first ?? data.message ?? 'Something went wrong. Please try again.', data.reason, response.status);
    }
    return { data: data as T, status: response.status };
}

interface ActionResponse {
    results: { id: string; ok: boolean; error?: string; unread?: boolean; starred?: boolean; folders?: MailThread['folders']; labelIds?: string[] }[];
    succeeded: number;
    failed: number;
}

const DONE: Record<BulkActionWithLabel, string> = {
    read: 'Marked as read',
    unread: 'Marked as unread',
    star: 'Starred',
    unstar: 'Star removed',
    archive: 'Archived',
    unarchive: 'Moved to inbox',
    trash: 'Moved to Trash',
    restore: 'Restored from Trash',
    spam: 'Reported as spam',
    notSpam: 'Moved out of spam',
    label: 'Label applied',
    unlabel: 'Label removed',
};

/** What a change does to a row, applied at once on screen; Gmail's answer then replaces it. */
export function patchThread(t: MailThread, action: BulkActionWithLabel, labelId?: string): MailThread {
    const without = (...f: MailThread['folders']) => t.folders.filter((x) => !f.includes(x));
    const withF = (add: MailThread['folders'][number], ...remove: MailThread['folders']) => [...new Set([...without(...remove), add])];
    switch (action) {
        case 'read':
        case 'unread':
            return { ...t, unread: action === 'unread' };
        case 'star':
        case 'unstar':
            return { ...t, starred: action === 'star' };
        case 'archive':
            return { ...t, folders: without('inbox') };
        case 'unarchive':
            return { ...t, folders: withF('inbox') };
        case 'trash':
            return { ...t, folders: withF('trash') };
        case 'restore':
            return { ...t, folders: without('trash') };
        case 'spam':
            return { ...t, folders: withF('spam', 'inbox') };
        case 'notSpam':
            return { ...t, folders: withF('inbox', 'spam') };
        case 'label':
            return { ...t, labelIds: [...new Set([...t.labelIds, labelId!])] };
        case 'unlabel':
            return { ...t, labelIds: t.labelIds.filter((l) => l !== labelId) };
    }
}

/** A changed row that no longer belongs in the list on screen (archived from Inbox, restored from Trash…). */
export function leavesView(t: MailThread, view: MailView): boolean {
    if (view.query.trim()) return t.folders.includes('trash') || t.folders.includes('spam');
    if (view.labelId) return !t.labelIds.includes(view.labelId) || t.folders.includes('trash');
    switch (view.folder) {
        case 'inbox':
            return !t.folders.includes('inbox') || t.folders.includes('trash') || t.folders.includes('spam');
        case 'starred':
            return !t.starred || t.folders.includes('trash');
        case 'spam':
            return !t.folders.includes('spam');
        case 'trash':
            return !t.folders.includes('trash');
        case 'all':
        case 'sent':
            return t.folders.includes('trash') || t.folders.includes('spam');
        default:
            return false;
    }
}

const randomId = (prefix: string) => prefix + Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');

/** Composer fields as the server expects them; the sender is the account in the URL, never a field. */
const composePayload = (d: ComposeDraft) => ({
    clientKey: d.id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64),
    mode: d.mode,
    to: d.to,
    cc: d.cc,
    bcc: d.bcc,
    subject: d.subject,
    html: d.bodyHtml,
    plainText: d.plainText,
    attachments: d.attachments.map((a) => a.id),
    source: d.source ?? null,
});

interface ListResponse {
    threads: MailThread[];
    nextPageToken: string | null;
    estimate: number;
    partial: boolean;
    lastSyncedAt?: string;
}

interface LabelsResponse {
    labels: { id: string; accountId: string; name: string; unread: number | null }[];
    counts: MailCounts;
}

const initialRemote = (): RemoteMailState => ({
    status: 'idle',
    error: null,
    nextPageToken: null,
    loadingMore: false,
    partial: false,
    estimate: 0,
    counts: {},
    reader: { status: 'idle', error: null, images: false, thread: null },
    pending: [],
    notice: null,
});

/** Everything that decides which Gmail list is on screen. */
export function viewKey(v: MailView): string {
    const q = v.query.trim();
    const scope = v.accountId === null ? (v.accountIds ? [...v.accountIds].sort() : null) : null;
    if (q) return JSON.stringify([v.accountId, 'q', q, scope]);
    if (v.labelId) return JSON.stringify([v.accountId, 'label', v.labelId]);
    return JSON.stringify([v.accountId, v.folder, v.folder === 'inbox' ? v.category : null, scope]);
}

/** "12:18f3…" → account 12, Gmail thread 18f3… */
export const splitThreadId = (id: string): [string, string] => {
    const at = id.indexOf(':');
    return [id.slice(0, at), id.slice(at + 1)];
};

function emptyState(accounts: MailAccount[]): MailboxState {
    const first =
        accounts.find((a) => a.isDefault && a.status !== 'disconnected') ?? accounts.find((a) => a.status !== 'disconnected') ?? accounts[0];
    return {
        accounts,
        labels: [],
        threads: [],
        view: { accountId: first?.id ?? null, folder: 'inbox', category: 'primary', labelId: null, query: '' },
        openThreadId: null,
        loading: false,
        remote: initialRemote(),
    };
}

export interface ServerController extends MailboxController {
    /** Loads whatever the current view needs (list and labels), reusing fresh cached results. */
    load(): void;
    /** Background sync changed these accounts: reload their lists and counters from the server cache (no Gmail call). */
    changed(accountIds: string[]): void;
    /** A short in-app notice (new mail). */
    announce(text: string): void;
}

const accountKey = (accounts: MailAccount[]) =>
    accounts
        .map((a) => `${a.id}:${a.status}`)
        .sort()
        .join(',');

export function createServerController(store: MailboxStore): ServerController {
    // Local logic keeps view changes and account preferences instant; Gmail is the source of truth for mail.
    const local = createController(store, store.getState(), 0);
    const lists = new Map<string, ListResponse & { at: number }>();
    const threads = new Map<string, { thread: MailThread; at: number; images: boolean }>();
    const labelsAt = new Map<string, number>();
    const labelLoads = new Map<string, Promise<void>>();
    const unified = new Map<string, UnifiedPagination>();
    const unifiedLoads = new Map<string, AbortController>();
    let accountVersion = accountKey(store.getState().accounts);
    let listAbort: AbortController | null = null;
    let listSeq = 0;
    let threadAbort: AbortController | null = null;
    let threadSeq = 0;

    const remote = () => store.getState().remote ?? initialRemote();
    const setRemote = (patch: Partial<RemoteMailState>) => store.update((s) => ({ ...s, remote: { ...(s.remote ?? initialRemote()), ...patch } }));
    const setReader = (patch: Partial<RemoteMailState['reader']>) => setRemote({ reader: { ...remote().reader, ...patch } });
    const resync = () => router.reload({ only: ['mailbox'] });
    const unavailable = () => {
        throw new Error(NOT_CONNECTED_YET);
    };
    const accountOf = (accountId: string) => store.getState().accounts.find((a) => a.id === accountId);
    let noticeTimer: ReturnType<typeof setTimeout> | undefined;
    const notify = (kind: 'success' | 'error', text: string) => {
        clearTimeout(noticeTimer);
        setRemote({ notice: { kind, text } });
        noticeTimer = setTimeout(() => setRemote({ notice: null }), kind === 'error' ? 10_000 : 4_000);
    };
    /** Cached lists of an account are stale after a change; the one on screen is kept as it now is. */
    const forgetLists = (accountId: string) => {
        for (const key of [...lists.keys()]) if (JSON.parse(key)[0] === accountId || JSON.parse(key)[0] === null) lists.delete(key);
        unified.clear();
    };

    /** quiet: the automatic mark-as-read on open; no success notice, leaves the list load and the row where they are. */
    async function act(threadIds: string[], action: BulkActionWithLabel, labelId?: string, quiet = false): Promise<string | undefined> {
        const ids = [...new Set(threadIds)];
        if (ids.length === 0) return;
        const accountId = splitThreadId(ids[0])[0];
        if (ids.some((id) => splitThreadId(id)[0] !== accountId)) {
            const groups = [...new Set(ids.map((id) => splitThreadId(id)[0]))];
            const blocked = groups.filter(
                (id) => !accountOf(id) || accountOf(id)?.canModify === false || !['connected', 'error'].includes(accountOf(id)!.status),
            );
            const errors: string[] = [];
            await accountPool(
                groups.filter((id) => !blocked.includes(id)),
                async (id) => {
                    const error = await act(
                        ids.filter((threadId) => splitThreadId(threadId)[0] === id),
                        action,
                        labelId,
                    );
                    if (error) errors.push(`${accountOf(id)?.nickname}: ${error}`);
                },
            );
            if (blocked.length)
                errors.push(
                    `Unchanged: ${blocked.map((id) => accountOf(id)?.nickname ?? id).join(', ')}. These accounts need permission or reconnection.`,
                );
            notify(errors.length ? 'error' : 'success', errors.length ? errors.join(' ') : `${DONE[action]} across ${groups.length} accounts.`);
            return;
        }
        if (ids.length > 100) {
            const errors: string[] = [];
            for (let i = 0; i < ids.length; i += 100) {
                const error = await act(ids.slice(i, i + 100), action, labelId);
                if (error) errors.push(error);
            }
            return errors.length ? errors.join(' ') : undefined;
        }
        if (!accountOf(accountId) || accountOf(accountId)?.canModify === false) {
            notify('error', READ_ONLY);
            return;
        }
        const actionView = viewKey(store.getState().view);
        if (!quiet) {
            listAbort?.abort();
            listSeq++;
            setRemote({ loadingMore: false, status: 'ready' });
        }

        const before = new Map(
            store
                .getState()
                .threads.filter((t) => ids.includes(t.id))
                .map((t) => [t.id, t]),
        );
        const readerBefore = remote().reader.thread;
        store.update((st) => {
            const patched = st.threads.map((t) => (ids.includes(t.id) ? patchThread(t, action, labelId) : t));
            const reader = st.remote?.reader.thread;
            return {
                ...st,
                threads: patched.filter((t) => quiet || !(ids.includes(t.id) && leavesView(t, st.view))),
                remote: {
                    ...(st.remote ?? initialRemote()),
                    pending: [...new Set([...(st.remote?.pending ?? []), ...ids])],
                    reader: {
                        ...(st.remote ?? initialRemote()).reader,
                        thread: reader && ids.includes(reader.id) ? patchThread(reader, action, labelId) : (reader ?? null),
                    },
                },
            };
        });

        let failed = ids;
        let message: string;
        try {
            const { data } = await sendJson<ActionResponse>('POST', `/mail/accounts/${accountId}/threads/actions`, {
                threadIds: ids.map((id) => splitThreadId(id)[1]),
                action,
                labelId: labelId ? Number(labelId) : undefined,
            });
            const ok = new Map(data.results.filter((r) => r.ok).map((r) => [r.id, r]));
            failed = data.results.filter((r) => !r.ok).map((r) => r.id);
            // Gmail's answer is the truth for what changed.
            store.update((st) => ({
                ...st,
                threads: st.threads.map((t) => {
                    const r = ok.get(t.id);
                    return r
                        ? { ...t, unread: !!r.unread, starred: !!r.starred, folders: r.folders ?? t.folders, labelIds: r.labelIds ?? t.labelIds }
                        : t;
                }),
            }));
            const n = data.succeeded;
            message = failed.length
                ? `${failed.length} of ${ids.length} conversation${ids.length > 1 ? 's' : ''} could not be changed: ${data.results.find((r) => !r.ok)?.error ?? 'Gmail refused the change.'}`
                : `${DONE[action]}${n > 1 ? ` · ${n} conversations` : ''}.`;
        } catch (e) {
            message = (e as Error).message;
            if ((e as MailRequestError).reason === 'upgrade_required') resync();
        }

        // Anything Gmail did not change goes back to how it was.
        if (failed.length) {
            store.update((st) => {
                if (viewKey(st.view) !== actionView) return st;
                const back = failed.map((id) => before.get(id)).filter((t): t is MailThread => !!t);
                const rest = st.threads.filter((t) => !failed.includes(t.id));
                const threads = [...rest, ...back].sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
                const reader = st.remote?.reader.thread;
                return {
                    ...st,
                    threads,
                    remote: {
                        ...(st.remote ?? initialRemote()),
                        reader: {
                            ...(st.remote ?? initialRemote()).reader,
                            thread: reader && failed.includes(reader.id) ? readerBefore : (reader ?? null),
                        },
                    },
                };
            });
        }
        setRemote({ pending: remote().pending.filter((id) => !ids.includes(id)) });
        if (failed.length || !quiet) notify(failed.length ? 'error' : 'success', quiet ? `Could not mark as read. ${message}` : message);

        forgetLists(accountId);
        const { view, threads: shown } = store.getState();
        if (viewKey(view) === actionView && (view.accountId === accountId || view.accountId === null)) {
            const r = remote();
            lists.set(viewKey(view), { threads: shown, nextPageToken: r.nextPageToken, estimate: r.estimate, partial: r.partial, at: Date.now() });
        }
        ids.forEach((id) => {
            const open = threads.get(id);
            // The conversation just opened stays cached, now read, so reopening it costs no second Gmail fetch.
            if (quiet && open && !failed.length) threads.set(id, { ...open, thread: { ...open.thread, unread: false } });
            else threads.delete(id);
        });
        void loadLabels(accountId, true);
        return failed.length ? message : undefined;
    }

    function loadLabels(accountId: string, fresh = false): Promise<void> {
        const pending = labelLoads.get(accountId);
        if (pending) return pending;
        const run = fetchLabels(accountId, fresh).finally(() => labelLoads.delete(accountId));
        labelLoads.set(accountId, run);
        return run;
    }

    async function fetchLabels(accountId: string, fresh: boolean) {
        if (!fresh && Date.now() - (labelsAt.get(accountId) ?? 0) < LABEL_TTL_MS) return;
        labelsAt.set(accountId, Date.now());
        try {
            const params = new URLSearchParams();
            if (fresh) params.set('fresh', '1');
            if (store.getState().view.accountId === null) params.set('unified', '1');
            const data = await getJson<LabelsResponse>(`/mail/accounts/${accountId}/labels${params.size ? `?${params}` : ''}`);
            if (!accountOf(accountId) || accountOf(accountId)?.status === 'disconnected') {
                labelsAt.delete(accountId);
                return;
            }
            store.update((s) => ({
                ...s,
                labels: [
                    ...s.labels.filter((l) => l.accountId !== accountId),
                    ...data.labels.map((l, i) => ({ id: l.id, accountId, name: l.name, color: LABEL_COLORS[i % LABEL_COLORS.length] })),
                ],
                accounts: s.accounts.map((a) => (a.id === accountId ? { ...a, unreadCount: data.counts.inbox } : a)),
                remote: { ...(s.remote ?? initialRemote()), counts: { ...(s.remote?.counts ?? {}), [accountId]: data.counts } },
            }));
            if (data.counts.complete === false) labelsAt.delete(accountId);
        } catch {
            // Counters are optional decoration: the list reports Gmail errors. Try again on the next load.
            labelsAt.delete(accountId);
            if (store.getState().view.accountId === null) setRemote({ partial: true });
        }
    }

    async function loadUnified({ more = false, fresh = false, retry }: { more?: boolean; fresh?: boolean; retry?: string } = {}) {
        const { view, accounts } = store.getState();
        const key = viewKey(view);
        const previousLoad = unifiedLoads.get(key);
        if (previousLoad && !previousLoad.signal.aborted && !fresh) return;
        if (previousLoad?.signal.aborted) unified.delete(key);
        const ids = accounts.filter((a) => view.accountIds === undefined || view.accountIds.includes(a.id)).map((a) => a.id);
        const signature = [...ids].sort().join(',');
        let merge = unified.get(key);
        const changed =
            merge?.streams
                .map((s) => s.id)
                .sort()
                .join(',') !== signature;
        const cached = lists.get(key);
        if (!more && !fresh && !retry && !changed && cached && Date.now() - cached.at < LIST_TTL_MS) {
            store.update((s) => ({ ...s, threads: cached.threads }));
            setRemote({ ...cached, status: 'ready', error: null, syncing: false, loadingMore: false, accountHealth: merge?.health });
            return;
        }
        listAbort?.abort();
        const abort = new AbortController();
        listAbort = abort;
        const seq = ++listSeq;
        if (!merge || fresh || changed || (!more && !retry)) {
            merge = new UnifiedPagination(ids);
            unified.set(key, merge);
        }
        if (retry) merge.retry(retry);
        const current = merge;
        unifiedLoads.set(key, abort);
        const append = (more || !!retry) && !changed && !fresh;
        const previousHealth = remote().accountHealth ?? [];
        const health = () =>
            current.health.map((h) => (h.status === 'pending' ? (previousHealth.find((old) => old.id === h.id && old.status === 'ready') ?? h) : h));
        const matching = (t: MailThread) =>
            ids.includes(t.accountId) &&
            !view.query &&
            (view.labelId
                ? t.labelIds.includes(view.labelId)
                : view.folder === 'starred'
                  ? t.starred
                  : view.folder === 'all'
                    ? !t.folders.includes('trash') && !t.folders.includes('spam')
                    : t.folders.includes(view.folder));
        if (!append) store.update((s) => ({ ...s, threads: cached?.threads ?? s.threads.filter(matching) }));
        setRemote({
            status: store.getState().threads.length ? 'ready' : 'loading',
            syncing: true,
            loadingMore: append,
            error: null,
            accountHealth: health(),
        });
        const started = performance.now();
        try {
            if (!append && !cached) {
                const restored: MailThread[] = [];
                await accountPool(ids, async (id) => {
                    if (accountOf(id)?.status === 'disconnected') return;
                    try {
                        const { data } = await sendJson<{ threads: MailThread[] }>(
                            'POST',
                            `/mail/accounts/${id}/threads/search`,
                            { ...view, q: view.query, label: view.labelId, unified: true, cached: true },
                            abort.signal,
                        );
                        restored.push(...data.threads);
                    } catch {
                        /* Existing rows remain visible if this account is temporarily unavailable. */
                    }
                });
                if (seq !== listSeq || abort.signal.aborted) return;
                if (restored.length) {
                    store.update((s) => ({
                        ...s,
                        threads: restored
                            .sort((a, b) => Date.parse(b.lastMessageAt) - Date.parse(a.lastMessageAt) || a.id.localeCompare(b.id))
                            .slice(0, 50),
                    }));
                    setRemote({ status: 'ready' });
                }
            }
            const rows = await current.next(
                async (id, cursor, before) => {
                    const a = accountOf(id);
                    if (!a || a.status === 'disconnected' || a.status === 'reauth_required')
                        throw new Error('Reconnect this account to include its messages.');
                    // Counters first so category availability is known. A failed counter must not hide readable mail.
                    await loadLabels(id);
                    const params: Record<string, unknown> = { unified: true, before, pageToken: cursor, fresh: fresh && !cursor };
                    if (view.query.trim()) params.q = view.query.trim();
                    else if (view.labelId) params.label = view.labelId;
                    else {
                        params.folder = view.folder;
                        if (view.folder === 'inbox') params.category = view.category;
                    }
                    const data = (
                        await sendJson<ListResponse & { counts?: MailCounts }>('POST', `/mail/accounts/${id}/threads/search`, params, abort.signal)
                    ).data;
                    if (seq === listSeq && data.lastSyncedAt) setRemote({ lastSyncedAt: data.lastSyncedAt });
                    if (seq === listSeq && data.counts) {
                        const counts = data.counts;
                        store.update((s) => ({
                            ...s,
                            accounts: s.accounts.map((a) => (a.id === id ? { ...a, unreadCount: counts.inbox } : a)),
                            remote: { ...remote(), counts: { ...remote().counts, [id]: counts } },
                        }));
                    }
                    return data;
                },
                () => {
                    if (seq === listSeq) setRemote({ accountHealth: health() });
                },
                abort.signal,
            );
            if (abort.signal.aborted || seq !== listSeq || viewKey(store.getState().view) !== key) return;
            const failed = current.health.filter((a) => a.status === 'failed').map((a) => a.id);
            const previous = (append ? store.getState().threads : store.getState().threads.filter((t) => failed.includes(t.accountId))).filter(
                (t) => accountOf(t.accountId)?.status !== 'disconnected',
            );
            const seen = new Set(previous.map((t) => t.id));
            const entry = {
                threads: [...previous, ...rows.filter((t) => !seen.has(t.id))].sort(
                    (a, b) => Date.parse(b.lastMessageAt) - Date.parse(a.lastMessageAt) || a.accountId.localeCompare(b.accountId),
                ),
                nextPageToken: current.hasMore ? 'unified' : null,
                estimate: current.estimate,
                partial: current.health.some((s) => s.status !== 'ready' || s.syncing || s.stale) || ids.some((id) => !labelsAt.has(id)),
                at: Date.now(),
            };
            lists.set(key, entry);
            store.update((s) => ({ ...s, threads: entry.threads }));
            setRemote({ ...entry, status: 'ready', syncing: false, loadingMore: false, accountHealth: current.health });
            // Counts and timings only; no private queries or message metadata.
            performance.measure('unified-page', { start: started, end: performance.now(), detail: { accounts: ids.length, rows: rows.length } });
        } catch (e) {
            if (!abort.signal.aborted && seq === listSeq)
                setRemote({ status: 'error', error: { message: (e as Error).message }, loadingMore: false, syncing: false });
        } finally {
            if (abort.signal.aborted && unified.get(key) === current) unified.delete(key);
            if (unifiedLoads.get(key) === abort) unifiedLoads.delete(key);
        }
    }

    async function loadList({ more = false, fresh = false } = {}) {
        const s = store.getState();
        const view = s.view;
        if (view.accountId === null) return loadUnified({ more, fresh });
        const account = s.accounts.find((a) => a.id === view.accountId);
        // No Gmail call for accounts that cannot answer: the page asks to reconnect instead.
        if (!account || account.status === 'disconnected' || account.status === 'reauth_required') {
            listAbort?.abort();
            listSeq++;
            store.update((st) => ({
                ...st,
                threads: [],
                remote: { ...(st.remote ?? initialRemote()), status: 'idle', error: null, nextPageToken: null },
            }));
            return;
        }

        const key = viewKey(view);
        const cached = lists.get(key);
        if (!more && !fresh && cached) {
            store.update((st) => ({
                ...st,
                threads: cached.threads,
                remote: {
                    ...(st.remote ?? initialRemote()),
                    status: 'ready',
                    error: null,
                    nextPageToken: cached.nextPageToken,
                    partial: cached.partial,
                    estimate: cached.estimate,
                    loadingMore: false,
                },
            }));
            if (Date.now() - cached.at < LIST_TTL_MS) return;
        }
        if (more && !cached?.nextPageToken) return;

        listAbort?.abort();
        const controller = new AbortController();
        listAbort = controller;
        const seq = ++listSeq;

        if (more) setRemote({ loadingMore: true });
        else if (!cached)
            store.update((st) => ({
                ...st,
                threads: st.threads.filter(
                    (t) =>
                        t.accountId === account.id &&
                        !view.query &&
                        !leavesView(t, view) &&
                        (view.folder !== 'inbox' || !t.category || t.category === view.category),
                ),
                remote: { ...(st.remote ?? initialRemote()), status: 'loading', error: null, partial: false },
            }));
        else setRemote({ status: 'loading', error: null });

        const params = new URLSearchParams();
        const q = view.query.trim();
        if (q) params.set('q', q);
        else if (view.labelId) params.set('label', view.labelId);
        else {
            params.set('folder', view.folder);
            if (view.folder === 'inbox') params.set('category', view.category);
        }
        if (more && cached?.nextPageToken) params.set('pageToken', cached.nextPageToken);
        if (fresh) params.set('fresh', '1');

        try {
            setRemote({ syncing: true });
            if (!more && !cached) {
                const restored = (
                    await sendJson<{ threads: MailThread[] }>(
                        'POST',
                        `/mail/accounts/${account.id}/threads/search`,
                        { ...Object.fromEntries(params), cached: true },
                        controller.signal,
                    )
                ).data;
                if (seq !== listSeq) return;
                if (restored.threads?.length) store.update((st) => ({ ...st, threads: restored.threads }));
            }
            const data = q
                ? (await sendJson<ListResponse>('POST', `/mail/accounts/${account.id}/threads/search`, Object.fromEntries(params), controller.signal))
                      .data
                : await getJson<ListResponse>(`/mail/accounts/${account.id}/threads?${params}`, controller.signal);
            if (seq !== listSeq) return; // a newer request owns the screen
            const previous = more ? (cached?.threads ?? []) : [];
            const seen = new Set(previous.map((t) => t.id));
            const entry = { ...data, threads: [...previous, ...data.threads.filter((t) => !seen.has(t.id))], at: Date.now() };
            const updatedCounts = (data as ListResponse & { counts?: MailCounts }).counts;
            lists.set(key, entry);
            if (viewKey(store.getState().view) !== key) return;
            store.update((st) => ({
                ...st,
                threads: entry.threads,
                accounts: updatedCounts
                    ? st.accounts.map((a) => (a.id === account.id ? { ...a, unreadCount: updatedCounts.inbox } : a))
                    : st.accounts,
                remote: {
                    ...(st.remote ?? initialRemote()),
                    status: 'ready',
                    error: null,
                    nextPageToken: entry.nextPageToken,
                    partial: entry.partial,
                    estimate: entry.estimate,
                    loadingMore: false,
                    syncing: false,
                    lastSyncedAt: data.lastSyncedAt ?? st.remote?.lastSyncedAt,
                    counts: updatedCounts ? { ...st.remote?.counts, [account.id]: updatedCounts } : (st.remote?.counts ?? {}),
                },
            }));
        } catch (e) {
            if (controller.signal.aborted || seq !== listSeq) return;
            const err = e as MailRequestError;
            setRemote({ status: 'error', error: { message: err.message, reason: err.reason }, loadingMore: false, syncing: false });
            // The server marked the account; refresh its status in the rail.
            if (err.reason === 'reauth_required' || err.reason === 'insufficient_scope') resync();
        }
    }

    async function loadThread(threadId: string, images?: boolean) {
        threadAbort?.abort();
        const controller = new AbortController();
        threadAbort = controller;
        const seq = ++threadSeq;
        const cached = threads.get(threadId);
        if (cached && (images === undefined || images === cached.images) && Date.now() - cached.at < THREAD_TTL_MS) {
            setReader({ status: 'ready', error: null, thread: cached.thread, images: cached.images });
            return;
        }
        setReader({ status: 'loading', error: null });

        const [accountId, gmailThread] = splitThreadId(threadId);
        const query = images === undefined ? '' : `?images=${images ? 1 : 0}`;
        try {
            const thread = await getJson<MailThread>(
                `/mail/accounts/${accountId}/threads/${encodeURIComponent(gmailThread)}${query}`,
                controller.signal,
            );
            if (seq !== threadSeq || store.getState().openThreadId !== threadId) return;
            const loadedImages = images ?? !thread.messages.some((m) => (m.remoteImages ?? 0) > 0);
            threads.set(threadId, { thread, at: Date.now(), images: loadedImages });
            setReader({ status: 'ready', error: null, thread, images: loadedImages });
            // Opening marks read, as Gmail does: through the normal action so Gmail, the database, cached pages and
            // counters all change together. Only for unread mail on accounts that may modify it; read-only skips quietly.
            const account = accountOf(accountId);
            if (thread.unread && account?.canModify !== false && account?.status === 'connected' && !remote().pending.includes(threadId)) {
                void act([threadId], 'read', undefined, true);
            }
        } catch (e) {
            if (controller.signal.aborted || seq !== threadSeq) return;
            setReader({ status: 'error', error: (e as Error).message });
        }
    }

    const controller: ServerController = {
        ...local,
        isDemo: false,

        load() {
            const { view, accounts, openThreadId } = store.getState();
            const version = accountKey(accounts);
            if (version !== accountVersion) {
                accountVersion = version;
                lists.clear();
                unified.clear();
                const reachable = (id: string) => accounts.some((a) => a.id === id && a.status !== 'disconnected');
                for (const id of threads.keys()) if (!reachable(splitThreadId(id)[0])) threads.delete(id);
                for (const id of labelsAt.keys()) if (!reachable(id)) labelsAt.delete(id);
                threadAbort?.abort();
                threadSeq++;
                if (openThreadId && reachable(splitThreadId(openThreadId)[0])) void loadThread(openThreadId);
            }
            if (view.accountId) void loadLabels(view.accountId);
            void loadList();
        },

        changed(accountIds) {
            for (const id of accountIds) {
                forgetLists(id);
                labelsAt.delete(id);
                void loadLabels(id);
            }
            void loadList();
        },

        announce: (text) => notify('success', text),

        setView(patch) {
            listAbort?.abort();
            listSeq++;
            local.setView(patch);
            threadAbort?.abort();
            setReader({ status: 'idle', error: null, thread: null });
        },

        openThread(threadId) {
            if (!threadId) {
                threadAbort?.abort();
                store.update((s) => ({ ...s, openThreadId: null }));
                setReader({ status: 'idle', error: null, thread: null });
                return;
            }
            const s = store.getState();
            const row = s.threads.find((t) => t.id === threadId) ?? threads.get(threadId)?.thread ?? null;
            store.update((st) => ({ ...st, openThreadId: threadId }));
            setReader({ thread: row, images: false });
            void loadThread(threadId);
        },

        loadImages() {
            const id = store.getState().openThreadId;
            if (id) void loadThread(id, true);
        },

        retryThread() {
            const id = store.getState().openThreadId;
            if (id) {
                threads.delete(id);
                void loadThread(id);
            }
        },

        loadMore: () => void loadList({ more: true }),
        retryAccount: (id) => void loadUnified({ retry: id }),

        refresh() {
            const { view, openThreadId } = store.getState();
            if (view.accountId) void loadLabels(view.accountId);
            void loadList({ fresh: true });
            if (openThreadId) {
                threads.delete(openThreadId);
                void loadThread(openThreadId);
            }
        },

        attachmentUrl: (accountId, attachmentId, inline = false) =>
            `/mail/accounts/${encodeURIComponent(accountId)}/attachments/${encodeURIComponent(attachmentId)}${inline ? '?inline=1' : ''}`,

        applyToThreads: (threadIds, action) => void act(threadIds, action),
        toggleLabel(threadIds, labelId) {
            // Applies the label unless every selected conversation already has it, as Gmail's label menu does.
            const rows = store.getState().threads.filter((t) => threadIds.includes(t.id));
            const all = rows.length > 0 && rows.every((t) => t.labelIds.includes(labelId));
            void act(threadIds, all ? 'unlabel' : 'label', labelId);
        },
        dismissNotice: () => setRemote({ notice: null }),
        // Creating Gmail labels is not part of Phase 06.
        createLabel: unavailable,
        // Accounts are only ever created by Google's OAuth callback, never from browser input.
        addAccount: unavailable,
        connectGoogle: (options) => router.post('/email-accounts/google', {}, { preserveState: true, preserveScroll: true, ...options }),
        reconnectAccount: (accountId) => router.post(`/email-accounts/${accountId}/reconnect`, {}, { preserveState: true, preserveScroll: true }),
        upgradeAccount: (accountId) => router.post(`/email-accounts/${accountId}/upgrade`, {}, { preserveState: true, preserveScroll: true }),
        disconnectAccount: (accountId) =>
            router.post(
                `/email-accounts/${accountId}/disconnect`,
                {},
                { ...visit, onError: (errors) => notify('error', Object.values(errors)[0] ?? 'Account could not be disconnected.') },
            ),
        removeAccount: (accountId) =>
            router.delete(`/email-accounts/${accountId}`, {
                ...visit,
                onError: (errors) => notify('error', Object.values(errors)[0] ?? 'Account could not be removed.'),
            }),

        async saveDraft(draft) {
            const { data } = await sendJson<{ status: 'saved' | 'stale'; revision: number }>('POST', `/mail/accounts/${draft.fromAccountId}/drafts`, {
                ...composePayload(draft),
                revision: draft.revision ?? 1,
            });
            return data.revision;
        },

        async discardDraft(draftId, accountId) {
            if (!accountId) return;
            const key = draftId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
            await sendJson('DELETE', `/mail/accounts/${accountId}/drafts/${encodeURIComponent(key)}`);
            forgetLists(accountId);
            void loadLabels(accountId, true);
        },

        async send(draft, submissionId) {
            const { data } = await sendJson<{ status: SendResult }>('POST', `/mail/accounts/${draft.fromAccountId}/send`, {
                ...composePayload(draft),
                submissionId: submissionId ?? randomId('sub-'),
            });
            if (data.status === 'sent') {
                forgetLists(draft.fromAccountId);
                if (draft.threadId) threads.delete(draft.threadId);
                void loadLabels(draft.fromAccountId, true);
            }
            return data.status;
        },

        async uploadAttachment(file: File): Promise<Attachment> {
            const form = new FormData();
            form.append('file', file);
            const { data } = await sendJson<Attachment>('POST', '/mail/uploads', form);
            return { ...data, id: `upload:${data.id}` };
        },

        removeUpload(attachmentId) {
            if (attachmentId.startsWith('upload:')) void sendJson('DELETE', `/mail/uploads/${attachmentId.slice(7)}`).catch(() => {});
        },

        async openDraft(threadId) {
            const [accountId, gmailThread] = splitThreadId(threadId);
            const draft = await getJson<ComposeDraft>(`/mail/accounts/${accountId}/drafts/${encodeURIComponent(gmailThread)}`);
            return draft;
        },

        updateAccount(accountId, patch) {
            local.updateAccount(accountId, patch);
            router.patch(`/email-accounts/${accountId}`, patch, {
                ...visit,
                onSuccess: () => notify('success', 'Account settings saved.'),
                onError: (errors) => {
                    resync();
                    notify('error', Object.values(errors)[0] ?? 'Account settings could not be saved.');
                },
            });
        },
        moveAccount(accountId, direction) {
            local.moveAccount(accountId, direction);
            const ids = store.getState().accounts.map((a) => a.id);
            router.put(
                '/email-accounts/order',
                { ids },
                {
                    ...visit,
                    onError: (errors) => {
                        resync();
                        notify('error', Object.values(errors)[0] ?? 'Account order could not be saved.');
                    },
                },
            );
        },
        setDefaultAccount(accountId) {
            local.setDefaultAccount(accountId);
            router.post(
                `/email-accounts/${accountId}/default`,
                {},
                {
                    ...visit,
                    onError: (errors) => {
                        resync();
                        notify('error', Object.values(errors)[0] ?? 'Default account could not be saved.');
                    },
                },
            );
        },
    };
    return controller;
}

/* ---- Browser history: #/account/folder[/category] · #/account/label/id · #/account/search/q, plus /t/thread ---- */

export function toHash(view: MailView, openThreadId: string | null): string {
    const q = view.query.trim();
    const where = q
        ? `search/${encodeURIComponent(q)}`
        : view.labelId
          ? `label/${view.labelId}`
          : view.folder === 'inbox'
            ? `inbox/${view.category}`
            : view.folder;
    const thread = openThreadId ? `/t/${encodeURIComponent(view.accountId ? splitThreadId(openThreadId)[1] : openThreadId)}` : '';
    return `#/${view.accountId ?? 'all'}/${where}${thread}`;
}

const FOLDER_IDS = ['inbox', 'all', 'starred', 'sent', 'drafts', 'spam', 'trash'];
const CATEGORY_IDS = ['primary', 'promotions', 'social', 'updates', 'forums'];

export function fromHash(hash: string): { view: Partial<MailView>; threadId: string | null } | null {
    const m = /^#\/(\w+)(?:\/(.*?))?(?:\/t\/([A-Za-z0-9_%:-]+))?$/.exec(hash);
    if (!m) return null;
    const [kind, arg] = (m[2] ?? 'inbox/primary').split(/\/(.*)/s);
    const view: Partial<MailView> = { accountId: m[1] === 'all' ? null : m[1], folder: 'inbox', category: 'primary', labelId: null, query: '' };
    if (kind === 'search' && arg) {
        try {
            view.query = decodeURIComponent(arg);
        } catch {
            return null; // malformed escape in a hand-edited URL
        }
    } else if (kind === 'label' && /^\d+$/.test(arg ?? '')) view.labelId = arg;
    else if (FOLDER_IDS.includes(kind)) {
        view.folder = kind as MailView['folder'];
        if (kind === 'inbox' && CATEGORY_IDS.includes(arg ?? '')) view.category = arg as MailView['category'];
    } else return null;
    let threadId = null;
    if (m[3]) {
        try {
            threadId = view.accountId === null ? decodeURIComponent(m[3]) : `${m[1]}:${m[3]}`;
        } catch {
            return null;
        }
        if (!/^[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/.test(threadId)) return null;
    }
    return { view, threadId };
}

/*
 * One store per tab: Inertia remounts the page on Back/Forward, and the mailbox (lists, open conversation,
 * cached pages) must survive that instead of reloading from Gmail.
 */
let shared: { store: MailboxStore; controller: ServerController; userId: unknown } | null = null;

export function resetServerMailbox() {
    shared = null;
}

/** Keeps the local store in step with the `mailbox.accounts` prop after every server round trip. */
export function useServerMailbox(accounts: MailAccount[], userId: unknown = null): MailboxController {
    const bootstrap = (
        usePage().props.mailbox as
            | {
                  cached?: {
                      pages: Record<string, { threads: MailThread[]; lastSyncedAt?: string }>;
                      counts: Record<string, MailCounts>;
                      health: RemoteMailState['accountHealth'];
                  };
              }
            | undefined
    )?.cached;
    const { store, controller } = useMemo(() => {
        // A different (or signed-out) user never sees the previous user's cached mail, even without a page reload.
        if (!shared || shared.userId !== userId) {
            const s = createMailboxStore(emptyState(accounts));
            const parsed = typeof window !== 'undefined' ? fromHash(window.location.hash) : null;
            if (parsed) s.update((st) => ({ ...st, view: { ...st.view, ...parsed.view } }));
            if (bootstrap)
                s.update((st) => {
                    const pages = Object.entries(bootstrap.pages).filter(([id]) => st.view.accountId === null || st.view.accountId === id);
                    const rows =
                        !st.view.query && st.view.folder === 'inbox' && st.view.category === 'primary'
                            ? pages
                                  .flatMap(([, p]) => p.threads)
                                  .sort((a, b) => Date.parse(b.lastMessageAt) - Date.parse(a.lastMessageAt) || a.id.localeCompare(b.id))
                                  .slice(0, 50)
                            : [];
                    return {
                        ...st,
                        threads: rows,
                        remote: {
                            ...initialRemote(),
                            status: rows.length ? 'ready' : 'idle',
                            counts: bootstrap.counts,
                            accountHealth: bootstrap.health,
                            lastSyncedAt: pages
                                .map(([, p]) => p.lastSyncedAt)
                                .filter(Boolean)
                                .sort()
                                .at(-1),
                        },
                    };
                });
            try {
                const ids: unknown = JSON.parse(window.localStorage.getItem(`mail.account-filter.${userId}`) ?? 'null');
                if (Array.isArray(ids) && ids.every((id) => typeof id === 'string'))
                    s.update((st) => ({ ...st, view: { ...st.view, accountIds: ids.filter((id) => accounts.some((a) => a.id === id)) } }));
            } catch {
                /* Browser storage may be unavailable. */
            }
            shared = { store: s, controller: createServerController(s), userId };
        }
        return shared;
    }, [userId]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        store.update((s) => {
            const keepView = s.view.accountId === null || accounts.some((a) => a.id === s.view.accountId);
            const available = (id: string) => accounts.some((a) => a.id === id && a.status !== 'disconnected');
            const counts = Object.fromEntries(Object.entries(s.remote?.counts ?? {}).filter(([id]) => available(id)));
            const selected = s.view.accountIds?.filter((id) => accounts.some((a) => a.id === id));
            const keepReader = !s.openThreadId || available(splitThreadId(s.openThreadId)[0]);
            return {
                ...s,
                threads: s.threads.filter((t) => available(t.accountId)),
                labels: s.labels.filter((l) => available(l.accountId)),
                openThreadId: keepReader ? s.openThreadId : null,
                remote: s.remote ? { ...s.remote, counts, reader: keepReader ? s.remote.reader : initialRemote().reader } : undefined,
                accounts: accounts.map((a) => (counts[a.id] ? { ...a, unreadCount: counts[a.id].inbox } : a)),
                view: keepView
                    ? { ...s.view, accountIds: selected?.length === s.view.accountIds?.length ? s.view.accountIds : selected }
                    : emptyState(accounts).view,
            };
        });
    }, [accounts, store]);

    const state = useSyncExternalStore(store.subscribe, store.getState);
    useEffect(() => {
        try {
            window.localStorage.setItem(`mail.account-filter.${userId}`, JSON.stringify(state.view.accountIds ?? null));
        } catch {
            /* Browser storage may be unavailable. */
        }
    }, [userId, state.view.accountIds]);
    const onMailPage = typeof window !== 'undefined' && window.location.pathname === '/dashboard';

    // Browser Back/Forward: the hash mirrors the view and the open conversation (Inertia leaves hash entries alone).
    useEffect(() => {
        if (!onMailPage) return;
        const apply = () => {
            const parsed = fromHash(window.location.hash);
            if (!parsed) return;
            const s = store.getState();
            if (parsed.view.accountId && !s.accounts.some((a) => a.id === parsed.view.accountId)) return;
            if (toHash({ ...s.view, ...parsed.view }, parsed.threadId) === toHash(s.view, s.openThreadId)) return;
            if (viewKey({ ...s.view, ...parsed.view }) !== viewKey(s.view)) controller.setView(parsed.view);
            controller.openThread(parsed.threadId);
        };
        apply();
        window.addEventListener('hashchange', apply);
        return () => window.removeEventListener('hashchange', apply);
    }, [controller, store, onMailPage]);

    const hash = toHash(state.view, state.openThreadId);
    useEffect(() => {
        // The hash reader above may have changed the store since this render (notably on a direct link).
        const latest = store.getState();
        if (hash !== toHash(latest.view, latest.openThreadId)) return;
        if (!onMailPage || window.location.hash === hash) return;
        if (!window.location.hash) window.history.replaceState(window.history.state, '', hash);
        else window.location.hash = hash;
    }, [hash, onMailPage, store]);

    const key = viewKey(state.view);
    const accountStatus = state.accounts.find((a) => a.id === state.view.accountId)?.status;
    const accountSignature = accountKey(state.accounts);
    useEffect(() => controller.load(), [controller, key, accountStatus, accountSignature]);
    const page = usePage().props as { preferences?: Preferences; mailbox?: { backgroundSync?: boolean } };
    const preferences = page.preferences;
    // Automatic changes come only from the gated local-status poll. No provider timer/focus fallback.
    const hooks = useMemo(
        () => ({
            changed: (ids: string[]) => controller.changed(ids),
            notice: (text: string) => controller.announce(text),
            openThread: (id: string) => controller.openThread(id),
        }),
        [controller],
    );
    useBackgroundSync(store, hooks, userId, preferences, true);

    // Permissions are per account: changes are disabled (with this reason) only while a read-only account is shown.
    const readOnly = state.accounts.find((a) => a.id === state.view.accountId)?.canModify === false ? READ_ONLY : undefined;
    return useMemo(() => ({ ...controller, state, readOnly }), [controller, state, readOnly]);
}

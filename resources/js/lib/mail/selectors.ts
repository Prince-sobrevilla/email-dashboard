import type { MailAccount, MailCategory, MailThread, MailView, MailboxState, SystemFolder } from '@/types/mail';
import { matchesQuery, parseQuery } from './search';

export const CATEGORIES: MailCategory[] = ['primary', 'promotions', 'social', 'updates', 'forums'];

const inFolder = (t: MailThread, folder: SystemFolder): boolean => {
    const hidden = t.folders.includes('trash') || t.folders.includes('spam');
    switch (folder) {
        case 'all':
            return !hidden && !(t.folders.length === 1 && t.folders[0] === 'drafts');
        case 'starred':
            return t.starred && !hidden;
        case 'inbox':
        case 'sent':
        case 'drafts':
            return t.folders.includes(folder) && !hidden;
        default:
            return t.folders.includes(folder);
    }
};

const categoryOf = (t: MailThread): MailCategory => t.category ?? 'primary';

/** Threads visible for the current view, newest first. Unified view (accountId null) spans every account the user owns. */
export function threadsForView(state: MailboxState, view: MailView = state.view): MailThread[] {
    // Real mode: Gmail already chose and ordered the rows for this view.
    if (state.remote)
        return state.threads.filter(
            (t) =>
                state.accounts.some((a) => a.id === t.accountId) &&
                (view.accountId === null ? !view.accountIds || view.accountIds.includes(t.accountId) : t.accountId === view.accountId),
        );
    const accountsById = new Map(state.accounts.map((a) => [a.id, a]));
    const query = view.query.trim();
    const parsed = query ? parseQuery(query) : null;
    // Gmail semantics: a search looks through all mail (not spam/trash) unless it names a folder with in:.
    const folder: SystemFolder = parsed ? (parsed.folder ?? 'all') : view.labelId ? 'all' : view.folder;

    return state.threads
        .filter((t) => accountsById.has(t.accountId))
        .filter((t) => view.accountId === null || t.accountId === view.accountId)
        .filter((t) => view.accountId !== null || !view.accountIds || view.accountIds.includes(t.accountId))
        .filter((t) => (!view.labelId || t.labelIds.includes(view.labelId)) && inFolder(t, folder))
        .filter((t) => parsed !== null || view.labelId !== null || view.folder !== 'inbox' || categoryOf(t) === view.category)
        .filter((t) => !parsed || matchesQuery(t, parsed, accountsById.get(t.accountId)))
        .sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
}

export interface FolderCounts {
    inbox: number;
    drafts: number;
    spam: number;
}

export function folderCounts(state: MailboxState, accountId: string | null): FolderCounts {
    if (state.remote) {
        const ids = accountId
            ? [accountId]
            : state.accounts.filter((a) => !state.view.accountIds || state.view.accountIds.includes(a.id)).map((a) => a.id);
        return ids.reduce(
            (sum, id) => {
                const c = state.remote!.counts[id];
                return { inbox: sum.inbox + (c?.inbox ?? 0), drafts: sum.drafts + (c?.drafts ?? 0), spam: sum.spam + (c?.spam ?? 0) };
            },
            { inbox: 0, drafts: 0, spam: 0 },
        );
    }
    const scoped = state.threads.filter((t) => accountId === null || t.accountId === accountId);
    return {
        inbox: scoped.filter((t) => t.unread && inFolder(t, 'inbox') && categoryOf(t) === 'primary').length,
        drafts: scoped.filter((t) => t.folders.includes('drafts')).length,
        spam: scoped.filter((t) => t.unread && t.folders.includes('spam')).length,
    };
}

export function categoryCounts(state: MailboxState, accountId: string | null): Record<MailCategory, number> {
    if (state.remote) {
        const ids = accountId
            ? [accountId]
            : state.accounts.filter((a) => !state.view.accountIds || state.view.accountIds.includes(a.id)).map((a) => a.id);
        const counts = { primary: 0, promotions: 0, social: 0, updates: 0, forums: 0 };
        for (const id of ids)
            for (const category of CATEGORIES) {
                const c = state.remote.counts[id];
                counts[category] += c && category === 'primary' && !c.categoriesEnabled ? c.inbox : (c?.categories[category] ?? 0);
            }
        return counts;
    }
    const counts = { primary: 0, promotions: 0, social: 0, updates: 0, forums: 0 } as Record<MailCategory, number>;
    for (const t of state.threads) {
        if ((accountId === null || t.accountId === accountId) && t.unread && inFolder(t, 'inbox')) counts[categoryOf(t)]++;
    }
    return counts;
}

export const activeAccount = (state: MailboxState): MailAccount | null => state.accounts.find((a) => a.id === state.view.accountId) ?? null;

export const defaultAccount = (accounts: MailAccount[]): MailAccount | null =>
    accounts.find((a) => a.isDefault && a.status !== 'disconnected') ?? accounts.find((a) => a.status !== 'disconnected') ?? null;

const reachable = (account: MailAccount | undefined | null): account is MailAccount =>
    !!account && (account.status === 'connected' || account.status === 'error');

/** Mail can be changed and sent: connected, and (real mode) Google granted gmail.modify. */
export const canSendFrom = (account: MailAccount | undefined | null): boolean => reachable(account) && account.canModify !== false;

export const canModify = canSendFrom;

/** Why an account cannot send, for the From list: it must be reconnected, or upgraded from read-only access. */
export const sendBlockReason = (account: MailAccount): 'reconnect' | 'upgrade' | null =>
    !reachable(account) ? 'reconnect' : account.canModify === false ? 'upgrade' : null;

/** Accounts matching a switcher search (nickname, email or Google name). */
export function filterAccounts(accounts: MailAccount[], term: string): MailAccount[] {
    const t = term.trim().toLowerCase();
    if (!t) return accounts;
    return accounts.filter((a) => `${a.nickname} ${a.email} ${a.name}`.toLowerCase().includes(t));
}

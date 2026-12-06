import { Button } from '@/components/ui/button';
import { useMailbox } from '@/lib/mail/context';
import { formatSyncTime } from '@/lib/mail/format';
import { activeAccount, categoryCounts, threadsForView } from '@/lib/mail/selectors';
import { cn } from '@/lib/utils';
import type { MailAccount, MailboxState, MailThread, SystemFolder } from '@/types/mail';
import { Link } from '@inertiajs/react';
import { CheckCircle2, Inbox, PlugZap, SearchX } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AccountFilter } from './account-filter';
import { EmailList } from './email-list';
import { InboxTabs, InboxToolbar } from './inbox-toolbar';
import { UpgradePermissionsDialog } from './mail-dialogs';
import { FOLDERS } from './mail-sidebar';
import { useMailUi } from './mail-ui';
import { DemoNotice, EmptyState, ErrorState, LoadingState } from './states';

const PAGE_SIZE = 50;

const SUBTITLES: Record<SystemFolder, string> = {
    inbox: 'A little more focus. A lot less noise.',
    starred: 'Messages worth coming back to.',
    sent: "Everything you've sent.",
    drafts: 'Unfinished messages, saved as you write.',
    all: 'Every message except spam and trash.',
    spam: 'Messages marked as spam.',
    trash: 'Deleted messages. Gmail empties trash after 30 days.',
};

export function InboxView() {
    const mailbox = useMailbox();
    const { state, applyToThreads, openThread, reconnectAccount, refresh, isDemo, readOnly } = mailbox;
    const remote = state.remote;
    const ui = useMailUi();
    const { view } = state;
    const account = activeAccount(state);
    const threads = useMemo(() => threadsForView(state), [state]);
    const counts = useMemo(() => categoryCounts(state, view.accountId), [state, view.accountId]);
    const accounts = useMemo(() => new Map(state.accounts.map((a) => [a.id, a])), [state.accounts]);
    const labels = useMemo(() => new Map(state.labels.map((l) => [l.id, l])), [state.labels]);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [page, setPage] = useState(0);

    // A new view starts on page one with nothing selected.
    useEffect(() => {
        setSelected(new Set());
        setPage(0);
    }, [view.accountId, view.accountIds, view.folder, view.category, view.labelId, view.query]);
    useEffect(() => {
        if (remote?.status === 'loading' && !remote.loadingMore) setPage(0);
    }, [remote?.status, remote?.loadingMore]);

    const toggleSelect = useCallback(
        (id: string) => setSelected((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set(s).add(id))),
        [],
    );
    const toggleStar = useCallback((t: MailThread) => applyToThreads([t.id], t.starred ? 'unstar' : 'star'), [applyToThreads]);
    const [upgrade, setUpgrade] = useState(false);
    const openDraft = mailbox.openDraft;
    const open = useCallback(
        (t: MailThread) => {
            if (t.draft) return ui.openCompose(t.draft);
            // Real Drafts folder: the conversation's Gmail draft opens in the composer.
            if (openDraft && view.folder === 'drafts' && !view.query.trim()) {
                openDraft(t.id)
                    .then((d) => ui.openCompose(d))
                    .catch(() => openThread(t.id));
                return;
            }
            openThread(t.id);
        },
        [ui, openThread, openDraft, view.folder, view.query],
    );

    const label = view.labelId ? state.labels.find((l) => l.id === view.labelId) : null;
    const searching = view.query.trim() !== '';
    const title = searching ? 'Search results' : (label?.name ?? FOLDERS.find((f) => f.id === view.folder)?.label ?? 'Inbox');
    const scope =
        view.accountId === null ? `${view.accountIds ? view.accountIds.length : state.accounts.length} selected accounts` : (account?.nickname ?? '');
    const subtitle = searching
        ? `“${view.query}” in ${scope}`
        : label
          ? `Label in ${account?.nickname}`
          : view.accountId === null
            ? `${SUBTITLES[view.folder]} Across ${scope}.`
            : SUBTITLES[view.folder];
    const showTabs = view.folder === 'inbox' && !searching && !label;
    const pageThreads = threads.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    const troubled = state.accounts.filter((a) => a.status === 'error' || a.status === 'reauth_required');
    const remoteCounts = remote && account ? remote.counts[account.id] : undefined;
    // Real mode: Gmail's own counter for this inbox tab, never a count of the rows loaded so far.
    const unread = remote
        ? view.folder === 'inbox' && !label && !searching
            ? account
                ? (remoteCounts?.categories[view.category] ?? 0)
                : counts[view.category]
            : 0
        : threads.filter((t) => t.unread).length;
    const neverSynced = remote
        ? remote.status !== 'ready' && state.accounts.every((a) => !a.lastSyncedAt)
        : state.accounts.every((a) => !a.lastSyncedAt);
    const hasMore = !!remote?.nextPageToken;
    const goToPage = (p: number) => {
        if (hasMore && p * PAGE_SIZE >= threads.length && threads.length % PAGE_SIZE !== 0) {
            mailbox.loadMore?.();
            return;
        }
        // Older rows beyond what is loaded come from Gmail's next page.
        if ((p + 1) * PAGE_SIZE > threads.length && hasMore) mailbox.loadMore?.();
        setPage(p);
    };

    let notice = null;
    if (account?.status === 'error') {
        notice = (
            <ErrorState
                title={`Couldn't sync ${account.nickname}`}
                description={account.statusMessage}
                action={
                    <Button size="sm" variant="secondary" onClick={refresh}>
                        Try again{isDemo ? ' (demo)' : ''}
                    </Button>
                }
            />
        );
    } else if (account?.status === 'reauth_required') {
        notice = (
            <ErrorState
                tone="warning"
                title="Google authorization expired"
                description={account.statusMessage}
                action={
                    <Button size="sm" onClick={() => reconnectAccount(account.id)}>
                        Reconnect{isDemo ? ' (demo)' : ''}
                    </Button>
                }
            />
        );
    } else if (!account && troubled.length > 0 && !remote) {
        notice = (
            <ErrorState
                tone="warning"
                title={`${troubled.length} account${troubled.length > 1 ? 's need' : ' needs'} attention`}
                description={troubled.map((a) => a.nickname).join(', ') + ' may be out of date. Other accounts are unaffected.'}
                action={
                    <Button size="sm" variant="secondary" asChild>
                        <Link href="/settings/accounts">Review accounts</Link>
                    </Button>
                }
            />
        );
    }

    let body;
    if (account?.status === 'disconnected') {
        body = (
            <EmptyState
                icon={PlugZap}
                title={`${account.nickname} is disconnected`}
                description="Its cached mail was removed from this app. Nothing was deleted from Gmail. Reconnect to see it here again."
                action={<Button onClick={() => reconnectAccount(account.id)}>Reconnect{isDemo ? ' (demo)' : ''}</Button>}
            />
        );
    } else if (remote && !account && view.accountIds?.length === 0) {
        body = <EmptyState icon={Inbox} title="No accounts selected" description="Choose one or more accounts using the account filter." />;
    } else if (remote && account?.status === 'reauth_required') {
        body = (
            <EmptyState
                icon={PlugZap}
                title="Reconnect to read this mailbox"
                description="Google needs you to sign in to this account again. Nothing was removed from Gmail, and your other accounts keep working."
            />
        );
    } else if (remote && remote.status === 'error' && threads.length === 0) {
        body = (
            <div className="py-6">
                <ErrorState
                    tone={remote.error?.reason === 'reauth_required' ? 'warning' : 'danger'}
                    title={
                        remote.error?.reason === 'reauth_required'
                            ? 'Google authorization expired'
                            : `Couldn't load ${account?.nickname ?? 'this mailbox'}`
                    }
                    description={remote.error?.message}
                    action={
                        remote.error?.reason === 'reauth_required' || remote.error?.reason === 'insufficient_scope' ? (
                            <Button size="sm" onClick={() => account && reconnectAccount(account.id)}>
                                Reconnect
                            </Button>
                        ) : (
                            <Button size="sm" variant="secondary" onClick={refresh}>
                                Try again
                            </Button>
                        )
                    }
                />
            </div>
        );
    } else if (state.loading || (remote && remote.status !== 'ready' && threads.length === 0)) {
        body = <LoadingState />;
    } else if (!remote && !isDemo && threads.length === 0 && (account ? !account.lastSyncedAt : neverSynced)) {
        // Connected, but nothing has been fetched: say so instead of claiming an empty inbox.
        body = (
            <EmptyState
                icon={CheckCircle2}
                title="Connected · Mailbox not synchronized yet"
                description="Google access is in place. Reading your messages arrives with Gmail sync (Phase 05); nothing has been downloaded."
            />
        );
    } else if (threads.length === 0 && remote?.partial) {
        body = (
            <EmptyState
                icon={Inbox}
                title="No messages loaded from available accounts"
                description="Results are incomplete. Retry the affected accounts above or refresh this view."
            />
        );
    } else if (threads.length === 0) {
        body = searching ? (
            <EmptyState
                icon={SearchX}
                title="No messages match your search"
                description="Try fewer words, or check the spelling. Operators like from:, subject:, has:attachment and is:unread work too."
            />
        ) : view.folder === 'inbox' && !label ? (
            <EmptyState icon={CheckCircle2} title="You're all caught up" description="Nothing new in this tab. Enjoy the quiet." />
        ) : (
            <EmptyState icon={Inbox} title={`Nothing in ${title}`} description="Messages will show up here when there are some." />
        );
    } else if (pageThreads.length === 0 && remote?.loadingMore) {
        body = <LoadingState />;
    } else {
        body = (
            <EmailList
                readOnly={readOnly}
                threads={pageThreads}
                accounts={accounts}
                labels={labels}
                selected={selected}
                showAccount={view.accountId === null}
                onToggleSelect={toggleSelect}
                onToggleStar={toggleStar}
                onOpen={open}
            />
        );
    }

    return (
        <section aria-label={title} className="flex h-full min-h-0 flex-col">
            <header className="flex items-start gap-4 px-4 pt-5 pb-3 md:px-7 md:pt-6 md:pb-[18px]">
                <div className="min-w-0 flex-1">
                    <h1 className="text-ink text-[22px] font-semibold md:text-[26px]">{title}</h1>
                    <p className="text-ink-muted mt-1.5 truncate text-xs">{subtitle}</p>
                </div>
                <div
                    className={cn(
                        'text-ink-muted mt-2 hidden h-[30px] shrink-0 items-center gap-2 rounded-[15px] px-3 text-[10px] sm:flex',
                        neverSynced ? 'bg-field-soft' : 'bg-success-soft',
                    )}
                >
                    {remote?.syncing || remote?.background?.accounts.some((a) => a.health === 'syncing') ? (
                        'Syncing…'
                    ) : isDemo ? (
                        <DemoNotice>Demo data · not synced</DemoNotice>
                    ) : remote && account ? (
                        remote.status === 'loading' ? (
                            'Loading from Gmail…'
                        ) : remote.status === 'error' ? (
                            'Gmail could not be reached'
                        ) : (
                            <>
                                <CheckCircle2 size={16} strokeWidth={1.6} className="text-success" aria-hidden="true" />
                                {account.canModify === false ? 'Live from Gmail · read-only' : 'Live from Gmail'}
                            </>
                        )
                    ) : remote && view.accountId === null ? (
                        remote.status === 'loading' ? (
                            'Loading accounts…'
                        ) : remote.partial ? (
                            'Partial Gmail results'
                        ) : (
                            'Loaded from Gmail'
                        )
                    ) : neverSynced ? (
                        // Honest until Gmail sync exists (Phase 05): nothing has been fetched yet.
                        state.accounts.some((a) => a.status === 'connected') ? (
                            'Connected · Mailbox not synchronized yet'
                        ) : (
                            'Mailbox not synchronized'
                        )
                    ) : (
                        <>
                            <CheckCircle2 size={16} strokeWidth={1.6} className="text-success" aria-hidden="true" />
                            {troubled.length ? `${troubled.length} need attention` : 'All accounts up to date'}
                        </>
                    )}
                </div>
            </header>

            {searching && isDemo && (
                <DemoNotice className="px-4 pb-2 md:px-7">
                    Demo search covers the sample messages only. Connected accounts will search the full Gmail mailbox.
                </DemoNotice>
            )}

            {view.accountId === null && <AccountFilter />}
            {remote && view.accountId === null && (
                <div role="status" className="text-ink-muted px-4 pb-2 text-xs md:px-7">
                    {remote.accountHealth?.filter((a) => a.status === 'ready').length ?? 0} of {remote.accountHealth?.length ?? 0} accounts
                    {remote.syncing ? 'initialized.' : 'contributed.'}
                    {remote.partial || remote.status === 'loading'
                        ? ' Results and unread counts may be incomplete.'
                        : ' Unread counts reflect the latest successful Gmail counters.'}
                    {remote.accountHealth?.some((a) => a.syncing) && ' An account is already synchronizing. Refresh to reconcile its latest changes.'}
                    {remote.accountHealth
                        ?.filter((a) => a.status === 'failed' || a.error)
                        .map((a) => (
                            <div key={a.id} className="text-warning mt-1">
                                {accounts.get(a.id)?.nickname}: {a.error}
                                <button
                                    className="text-brand ml-2 underline"
                                    onClick={() => {
                                        setPage(0);
                                        if (
                                            accounts.get(a.id)?.status === 'reauth_required' ||
                                            accounts.get(a.id)?.status === 'disconnected' ||
                                            ['reauth_required', 'insufficient_scope'].includes(a.reason ?? '')
                                        )
                                            reconnectAccount(a.id);
                                        else mailbox.retryAccount?.(a.id);
                                    }}
                                >
                                    {accounts.get(a.id)?.status === 'reauth_required' ||
                                    accounts.get(a.id)?.status === 'disconnected' ||
                                    ['reauth_required', 'insufficient_scope'].includes(a.reason ?? '')
                                        ? 'Reconnect account'
                                        : 'Retry account'}
                                </button>
                            </div>
                        ))}
                </div>
            )}

            {account?.status !== 'disconnected' && (
                <InboxToolbar
                    threads={threads}
                    selected={selected}
                    onSelect={setSelected}
                    page={page}
                    pageSize={PAGE_SIZE}
                    onPage={goToPage}
                    hasMore={hasMore}
                    total={remote ? (hasMore ? `about ${Math.max(remote.estimate, threads.length)}` : String(threads.length)) : undefined}
                />
            )}
            {notice}
            {remote && account?.canModify === false && account.status !== 'disconnected' && account.status !== 'reauth_required' && (
                <div className="bg-field-soft text-ink mx-4 mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[10px] px-3 py-2 text-[11px] md:mx-7">
                    <span className="min-w-0 flex-1">Read-only access: {account.nickname} can be read here, but not changed or sent from.</span>
                    <button type="button" onClick={() => setUpgrade(true)} className="text-brand font-semibold">
                        Upgrade permissions
                    </button>
                </div>
            )}
            <UpgradePermissionsDialog account={upgrade ? (account ?? null) : null} onClose={() => setUpgrade(false)} />
            {remote?.notice && (
                <p
                    role={remote.notice.kind === 'error' ? 'alert' : 'status'}
                    className={cn(
                        // Pop-up in the upper-right corner, below the header; stays clear of the list.
                        'animate-in fade-in slide-in-from-top-2 fixed top-20 right-4 z-50 flex w-[min(360px,calc(100vw-2rem))] items-start gap-2 rounded-[12px] border px-4 py-3 text-[12px] shadow-lg md:right-7',
                        remote.notice.kind === 'error' ? 'bg-danger-soft text-danger border-danger/30' : 'bg-success-soft text-ink border-line-soft',
                    )}
                >
                    <span className="min-w-0 flex-1">{remote.notice.text}</span>
                    <button type="button" onClick={() => mailbox.dismissNotice?.()} aria-label="Dismiss" className="text-ink-muted hover:text-ink">
                        ×
                    </button>
                </p>
            )}
            {remote && remote.status === 'error' && threads.length > 0 && (
                <ErrorState
                    title="Couldn't refresh from Gmail"
                    description={`${remote.error?.message ?? ''} Showing what was loaded before.`}
                    action={
                        <Button size="sm" variant="secondary" onClick={refresh}>
                            Try again
                        </Button>
                    }
                />
            )}
            {remote?.partial && remote.status === 'ready' && view.accountId !== null && (
                <p role="status" className="text-warning px-4 pb-2 text-[11px] md:px-7">
                    Some messages on this page could not be loaded from Gmail. Refresh to try again.
                </p>
            )}
            {showTabs && account?.status !== 'disconnected' ? <InboxTabs counts={counts} /> : <div className="border-line border-t" />}

            {/* Bottom padding below lg keeps the last row clear of the floating Compose button. */}
            <div className="min-h-0 flex-1 overflow-y-auto pb-20 lg:pb-0">{body}</div>

            <footer className="border-line flex h-[52px] shrink-0 items-center justify-between gap-4 border-t px-4 pr-24 text-[10px] sm:pr-40 md:px-7 md:pr-40 lg:pr-7">
                <span className="text-ink-muted">
                    {remote?.partial
                        ? 'Partial results · counts may be incomplete'
                        : remote?.loadingMore
                          ? 'Loading older messages…'
                          : unread > 0
                            ? `${unread} unread in this view`
                            : !isDemo && neverSynced
                              ? 'Nothing downloaded yet.'
                              : 'You’re all caught up for now.'}
                </span>
                {isDemo ? (
                    <DemoNotice>Sample data · no sync</DemoNotice>
                ) : (
                    <span className="text-ink-muted">{formatSyncTime(lastSync(remote, account))}</span>
                )}
            </footer>
        </section>
    );
}

/** Latest successful sync: the background poll's (one account, or the newest of all) over the last list load. */
function lastSync(remote: MailboxState['remote'], account: MailAccount | null | undefined): string | null {
    const background = remote?.background?.accounts.filter((a) => !account || a.id === account.id).map((a) => a.lastSyncedAt ?? '');
    const newest = [...(background ?? []), remote?.lastSyncedAt ?? '', account?.lastSyncedAt ?? ''].sort().at(-1);
    return newest || null;
}

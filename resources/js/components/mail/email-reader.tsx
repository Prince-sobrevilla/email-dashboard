import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { ACCOUNT_COLORS, ICON_STROKE } from '@/lib/mail/appearance';
import { draftFromThread } from '@/lib/mail/compose';
import { useMailbox } from '@/lib/mail/context';
import { formatFullDate, formatReaderDate } from '@/lib/mail/format';
import { canModify, threadsForView } from '@/lib/mail/selectors';
import { cn } from '@/lib/utils';
import type { BulkAction, Contact, MailMessage, MailThread } from '@/types/mail';
import { ArrowLeft, ChevronLeft, ChevronRight, Forward, ImageOff, Reply, ReplyAll, Star, Tag } from 'lucide-react';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { AccountAvatar } from './account-avatar';
import { AttachmentList } from './attachment-list';
import { HtmlBody } from './html-body';
import { FOLDERS } from './mail-sidebar';
import { useMailUi } from './mail-ui';
import { DemoNotice, ErrorState } from './states';

const people = (list: Contact[]) => list.map((c) => c.name || c.email).join(', ');

/** Figma "05 · Read email" (node 4:1461), extended with threading, account context and reply-all. */
export function EmailReader({ thread }: { thread: MailThread }) {
    const mailbox = useMailbox();
    const { state, openThread, applyToThreads, toggleLabel, isDemo, readOnly } = mailbox;
    const ui = useMailUi();
    const account = state.accounts.find((a) => a.id === thread.accountId);
    // Changing Gmail and replying need gmail.modify; read-only accounts show why instead.
    const editable = canModify(account) && !readOnly;
    const reader = state.remote?.reader;
    const blockedImages = thread.messages.reduce((n, m) => n + (m.remoteImages ?? 0), 0);
    const downloadUrl = mailbox.attachmentUrl
        ? (a: { id: string }, inline?: boolean) => mailbox.attachmentUrl!(thread.accountId, a.id, inline)
        : undefined;
    const list = useMemo(() => threadsForView(state), [state]);
    const index = list.findIndex((t) => t.id === thread.id);
    const labels = state.labels.filter((l) => l.accountId === thread.accountId);
    const folderName = state.view.query ? 'Search' : (FOLDERS.find((f) => f.id === state.view.folder)?.label ?? 'Inbox');
    const last = thread.messages[thread.messages.length - 1];
    const multipleRecipients = last ? [...last.to, ...last.cc].length + 1 > 2 : false;

    const act = (action: BulkAction, close = true) => {
        applyToThreads([thread.id], action);
        if (close) openThread(null);
    };

    const reply = (mode: 'reply' | 'replyAll' | 'forward') => ui.openCompose(draftFromThread(thread, mode, state.accounts));

    const actions: { label: string; run: () => void }[] = thread.folders.includes('trash')
        ? [{ label: 'Restore', run: () => act('restore') }]
        : thread.folders.includes('spam')
          ? [
                { label: 'Not spam', run: () => act('notSpam') },
                { label: 'Delete', run: () => act('trash') },
            ]
          : [
                thread.folders.includes('inbox')
                    ? { label: 'Archive', run: () => act('archive') }
                    : { label: 'Move to inbox', run: () => act('unarchive') },
                { label: 'Report spam', run: () => act('spam') },
                { label: 'Delete', run: () => act('trash') },
                { label: 'Mark unread', run: () => act('unread') },
            ];

    return (
        <article aria-label={thread.subject} className="flex h-full min-h-0 flex-col">
            <div className="border-line flex h-[60px] shrink-0 items-center gap-2 border-b px-3 md:h-[70px] md:px-[22px]">
                <button
                    type="button"
                    onClick={() => openThread(null)}
                    className="text-ink-muted hover:bg-line-soft focus-visible:ring-ring flex h-[37px] items-center gap-3 rounded-[8px] px-2.5 text-xs font-medium outline-none focus-visible:ring-2"
                >
                    <ArrowLeft size={19} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    {folderName}
                </button>

                <div
                    className="ml-2 flex min-w-0 items-center overflow-x-auto text-[11px] whitespace-nowrap md:ml-4"
                    role="toolbar"
                    aria-label="Message actions"
                >
                    {actions.map((a, i) => (
                        <Fragment key={a.label}>
                            {i > 0 && (
                                <span className="text-ink-muted px-1.5" aria-hidden="true">
                                    ·
                                </span>
                            )}
                            <button
                                type="button"
                                onClick={a.run}
                                disabled={!editable}
                                title={readOnly}
                                className="text-ink-muted hover:text-ink focus-visible:ring-ring rounded px-1.5 py-1 outline-none focus-visible:ring-2 disabled:opacity-40"
                            >
                                {a.label}
                            </button>
                        </Fragment>
                    ))}
                    <button
                        type="button"
                        onClick={() => act(thread.starred ? 'unstar' : 'star', false)}
                        disabled={!editable}
                        title={readOnly}
                        aria-label={thread.starred ? 'Remove star' : 'Star'}
                        aria-pressed={thread.starred}
                        className="ml-2 rounded p-1.5 disabled:opacity-40"
                    >
                        <Star size={16} strokeWidth={1.6} className={thread.starred ? 'fill-star text-star' : 'text-nav-icon'} aria-hidden="true" />
                    </button>
                    <DropdownMenu>
                        <DropdownMenuTrigger
                            disabled={!editable}
                            aria-label="Labels"
                            className="text-nav-icon hover:text-ink rounded p-1.5 disabled:opacity-40"
                        >
                            <Tag size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start">
                            <DropdownMenuLabel>Labels in {account?.nickname}</DropdownMenuLabel>
                            {labels.map((l) => (
                                <DropdownMenuItem key={l.id} onSelect={() => toggleLabel([thread.id], l.id)}>
                                    <Tag size={14} className={ACCOUNT_COLORS[l.color].fg} aria-hidden="true" />
                                    {l.name}
                                    {thread.labelIds.includes(l.id) && <span className="text-brand ml-auto text-xs">✓</span>}
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>

                <div className="ml-auto hidden shrink-0 items-center gap-1 sm:flex">
                    {index >= 0 && (
                        <span className="text-ink-muted text-[11px]">
                            {index + 1} of {list.length}
                        </span>
                    )}
                    <button
                        type="button"
                        aria-label="Previous message"
                        disabled={index <= 0}
                        onClick={() => openThread(list[index - 1].id)}
                        className="text-nav-icon rounded-lg p-2 disabled:opacity-30"
                    >
                        <ChevronLeft size={18} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    </button>
                    <button
                        type="button"
                        aria-label="Next message"
                        disabled={index < 0 || index >= list.length - 1}
                        onClick={() => openThread(list[index + 1].id)}
                        className="text-nav-icon rounded-lg p-2 disabled:opacity-30"
                    >
                        <ChevronRight size={18} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    </button>
                </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-6 pb-10 md:px-[34px] md:pt-[37px]">
                <h1 className="text-reader-title text-xl font-semibold break-words md:text-[25px]">{thread.subject}</h1>
                <div className="mt-4 flex flex-wrap items-center gap-2.5">
                    {thread.labelIds.map((id) => {
                        const l = state.labels.find((x) => x.id === id);
                        return l ? (
                            <span
                                key={id}
                                className={cn(
                                    'text-ink-muted inline-flex h-[23px] items-center rounded-[5px] px-[9px] text-[10px] font-medium',
                                    ACCOUNT_COLORS[l.color].tint,
                                )}
                            >
                                {l.name}
                            </span>
                        ) : null;
                    })}
                    <span className="text-ink-muted text-[10px]">
                        {thread.folders.map((f) => FOLDERS.find((x) => x.id === f)?.label).join(' · ')}
                    </span>
                    {account && (
                        <span
                            className="text-ink-muted inline-flex items-center gap-1.5 text-[10px]"
                            title="The account this conversation belongs to"
                        >
                            <AccountAvatar account={account} size="xs" />
                            Received in {account.nickname} · {account.email}
                        </span>
                    )}
                </div>

                {blockedImages > 0 && !reader?.images && mailbox.loadImages && (
                    <div
                        role="status"
                        className="bg-field-soft mt-6 flex flex-col gap-2 rounded-[10px] px-4 py-3 text-xs sm:flex-row sm:items-center"
                    >
                        <ImageOff size={16} strokeWidth={ICON_STROKE} className="text-ink-muted shrink-0" aria-hidden="true" />
                        <p className="text-ink-muted flex-1">
                            {blockedImages === 1 ? '1 image from the web is hidden' : `${blockedImages} images from the web are hidden`} to protect
                            your privacy. Loading them lets the sender see that you opened this message, and your IP address.
                        </p>
                        <button type="button" onClick={mailbox.loadImages} className="text-brand shrink-0 font-semibold hover:underline">
                            Load images
                        </button>
                    </div>
                )}

                {reader?.status === 'error' ? (
                    <div className="mt-6">
                        <ErrorState
                            title="Couldn't open this conversation"
                            description={reader.error}
                            action={
                                <button type="button" onClick={mailbox.retryThread} className="text-brand text-xs font-semibold hover:underline">
                                    Try again
                                </button>
                            }
                        />
                    </div>
                ) : thread.messages.length === 0 ? (
                    <div role="status" aria-label="Loading conversation" className="mt-8 flex max-w-[640px] flex-col gap-3">
                        <Skeleton className="h-4 w-48" />
                        <Skeleton className="h-3 w-32" />
                        <Skeleton className="mt-4 h-3 w-full" />
                        <Skeleton className="h-3 w-11/12" />
                        <Skeleton className="h-3 w-3/4" />
                    </div>
                ) : (
                    <ol className="mt-8 flex flex-col gap-6" aria-label="Conversation">
                        {thread.messages.map((m, i) => (
                            <li key={m.id}>
                                <MessageView
                                    message={m}
                                    defaultOpen={i === thread.messages.length - 1}
                                    ownEmail={account?.email}
                                    isDemo={isDemo}
                                    images={!!reader?.images}
                                    downloadUrl={downloadUrl}
                                />
                            </li>
                        ))}
                    </ol>
                )}

                {readOnly ? (
                    <p className="text-ink-muted mt-6 text-xs">
                        Read-only access: upgrade this account's Gmail permissions to reply, forward or change messages. Opening this conversation did
                        not mark it as read in Gmail.
                    </p>
                ) : (
                    !editable &&
                    account && (
                        <p className="text-warning mt-6 text-xs">This account needs to be reconnected before you can reply or change messages.</p>
                    )
                )}

                <div className="mt-5 flex flex-wrap gap-3">
                    <button
                        type="button"
                        onClick={() => reply('reply')}
                        disabled={!editable}
                        title={readOnly}
                        className="bg-brand focus-visible:ring-ring flex h-9 items-center gap-2 rounded-[9px] px-[27px] text-xs font-semibold text-white outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:opacity-50"
                    >
                        <Reply size={15} strokeWidth={2} aria-hidden="true" />
                        Reply
                    </button>
                    {multipleRecipients && (
                        <button
                            type="button"
                            onClick={() => reply('replyAll')}
                            disabled={!editable}
                            title={readOnly}
                            className="bg-secondary text-ink-muted focus-visible:ring-ring flex h-9 items-center gap-2 rounded-[9px] px-6 text-xs font-medium outline-none focus-visible:ring-2 disabled:opacity-50"
                        >
                            <ReplyAll size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />
                            Reply all
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={() => reply('forward')}
                        disabled={!editable}
                        title={readOnly}
                        className="bg-secondary text-ink-muted focus-visible:ring-ring flex h-9 items-center gap-2 rounded-[9px] px-[30px] text-xs font-medium outline-none focus-visible:ring-2 disabled:opacity-50"
                    >
                        <Forward size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />
                        Forward
                    </button>
                </div>
            </div>
        </article>
    );
}

function MessageView({
    message: m,
    defaultOpen,
    ownEmail,
    isDemo,
    images = false,
    downloadUrl,
}: {
    message: MailMessage;
    defaultOpen: boolean;
    ownEmail?: string;
    isDemo: boolean;
    images?: boolean;
    downloadUrl?: (a: { id: string }, inline?: boolean) => string;
}) {
    const [open, setOpen] = useState(defaultOpen);
    const [details, setDetails] = useState(false);
    const fromMe = m.from.email === ownEmail;
    const toLine = m.to.some((c) => c.email === ownEmail) && m.to.length === 1 ? 'to me' : `to ${people(m.to)}`;

    useEffect(() => setOpen(defaultOpen), [defaultOpen]);

    if (!open) {
        return (
            <button
                type="button"
                onClick={() => setOpen(true)}
                className="border-line hover:bg-line-soft flex w-full items-center gap-3 rounded-[10px] border px-4 py-3 text-left text-xs"
            >
                <span className="text-reader-sender shrink-0 font-semibold">{fromMe ? 'me' : m.from.name || m.from.email}</span>
                <span className="text-ink-muted min-w-0 flex-1 truncate">{m.body.replace(/\s+/g, ' ')}</span>
                <span className="text-ink-muted shrink-0 text-[11px]">{formatReaderDate(m.date)}</span>
            </button>
        );
    }

    return (
        <div>
            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                <span className="text-reader-sender text-sm font-semibold">{m.from.name || m.from.email}</span>
                <span className="text-ink-muted text-xs">&lt;{m.from.email}&gt;</span>
                <span className="text-ink-muted ml-auto text-[11px]">{formatReaderDate(m.date)}</span>
            </div>
            <button
                type="button"
                onClick={() => setDetails((d) => !d)}
                aria-expanded={details}
                className="text-ink-muted mt-[7px] text-[11px] hover:underline"
            >
                {toLine}
                {m.cc.length > 0 && `, cc ${people(m.cc)}`} ▾
            </button>
            {details && (
                <dl className="bg-field-soft text-ink-muted mt-2 grid max-w-xl grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-[10px] p-3 text-[11px]">
                    <dt>From</dt>
                    <dd className="break-all">
                        {m.from.name} &lt;{m.from.email}&gt;
                    </dd>
                    <dt>To</dt>
                    <dd className="break-all">{m.to.map((c) => `${c.name} <${c.email}>`).join(', ')}</dd>
                    {m.cc.length > 0 && (
                        <>
                            <dt>Cc</dt>
                            <dd className="break-all">{m.cc.map((c) => `${c.name} <${c.email}>`).join(', ')}</dd>
                        </>
                    )}
                    <dt>Date</dt>
                    <dd>{formatFullDate(m.date)}</dd>
                </dl>
            )}
            {m.html ? (
                <div className="mt-[30px]">
                    <HtmlBody html={m.html} allowRemoteImages={images} title={`Message from ${m.from.name || m.from.email}`} />
                </div>
            ) : (
                // Plain text is rendered by React (escaped), never as HTML.
                <div className="text-reader-body mt-[30px] max-w-[640px] text-sm leading-[26px] break-words whitespace-pre-wrap">{m.body}</div>
            )}
            <AttachmentList attachments={m.attachments} isDemo={isDemo} downloadUrl={downloadUrl} className="mt-6" />
            {isDemo && m.attachments.length > 0 && <DemoNotice className="mt-2">Demo attachments have no file content.</DemoNotice>}
        </div>
    );
}

import { ACCOUNT_COLORS, ICON_STROKE } from '@/lib/mail/appearance';
import { formatListDate } from '@/lib/mail/format';
import { cn } from '@/lib/utils';
import type { MailAccount, MailLabel, MailThread } from '@/types/mail';
import { Paperclip, Square, SquareCheck, Star } from 'lucide-react';
import { memo } from 'react';
import { AccountAvatar } from './account-avatar';

interface ListProps {
    /** Why starring is unavailable (read-only Gmail access); the star then only shows the state. */
    readOnly?: string;
    threads: MailThread[];
    accounts: Map<string, MailAccount>;
    labels: Map<string, MailLabel>;
    selected: Set<string>;
    showAccount: boolean;
    onToggleSelect: (id: string) => void;
    onToggleStar: (thread: MailThread) => void;
    onOpen: (thread: MailThread) => void;
}

export function EmailList({ readOnly, threads, accounts, labels, selected, showAccount, onToggleSelect, onToggleStar, onOpen }: ListProps) {
    return (
        <ul aria-label="Messages" className="flex flex-col">
            {threads.map((t) => (
                <EmailRow
                    key={t.id}
                    thread={t}
                    readOnly={
                        readOnly ?? (accounts.get(t.accountId)?.canModify === false ? 'This account needs permission to modify mail.' : undefined)
                    }
                    account={accounts.get(t.accountId)}
                    labels={t.labelIds.map((id) => labels.get(id)).filter((l): l is MailLabel => !!l)}
                    selected={selected.has(t.id)}
                    showAccount={showAccount}
                    onToggleSelect={onToggleSelect}
                    onToggleStar={onToggleStar}
                    onOpen={onOpen}
                />
            ))}
        </ul>
    );
}

interface RowProps {
    thread: MailThread;
    readOnly?: string;
    account: MailAccount | undefined;
    labels: MailLabel[];
    selected: boolean;
    showAccount: boolean;
    onToggleSelect: (id: string) => void;
    onToggleStar: (thread: MailThread) => void;
    onOpen: (thread: MailThread) => void;
}

/** Figma email row (e.g. node 4:167): 41px tall, tinted when unread. */
export const EmailRow = memo(function EmailRow({
    thread: t,
    readOnly,
    account,
    labels,
    selected,
    showAccount,
    onToggleSelect,
    onToggleStar,
    onOpen,
}: RowProps) {
    const isDraft = t.folders.includes('drafts') && !!t.draft;
    const count = t.messages.length > 1 ? t.messages.length : 0;
    const date = formatListDate(t.lastMessageAt);

    return (
        <li
            data-account-id={t.accountId}
            data-thread-id={t.id}
            data-received-at={t.lastMessageAt}
            className={cn(
                'group relative flex items-start gap-1 pr-4 pl-3 md:h-[41px] md:items-center md:pr-7 md:pl-[19px]',
                t.unread ? 'bg-row-unread' : 'bg-surface',
                selected && 'bg-brand-soft',
            )}
        >
            <button
                type="button"
                onClick={() => onToggleSelect(t.id)}
                aria-label={`${selected ? 'Deselect' : 'Select'} message from ${t.participants}: ${t.subject}`}
                aria-pressed={selected}
                className="text-nav-icon hover:text-ink focus-visible:ring-ring mt-2.5 rounded p-2 outline-none focus-visible:ring-2 md:mt-0"
            >
                {selected ? (
                    <SquareCheck size={16} strokeWidth={ICON_STROKE} className="text-brand" aria-hidden="true" />
                ) : (
                    <Square size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
                )}
            </button>
            <button
                type="button"
                onClick={() => onToggleStar(t)}
                disabled={!!readOnly}
                title={readOnly}
                aria-label={t.starred ? 'Remove star' : 'Star'}
                aria-pressed={t.starred}
                className="focus-visible:ring-ring mt-2.5 hidden rounded p-2 outline-none focus-visible:ring-2 disabled:cursor-default sm:block md:mt-0"
            >
                <Star size={16} strokeWidth={1.6} className={t.starred ? 'fill-star text-star' : 'text-nav-icon'} aria-hidden="true" />
            </button>

            <button
                type="button"
                onClick={() => onOpen(t)}
                className="focus-visible:ring-ring flex min-w-0 flex-1 flex-col gap-0.5 rounded py-2.5 text-left text-xs outline-none focus-visible:ring-2 md:h-full md:flex-row md:items-center md:gap-0 md:py-0 md:pl-[5px]"
            >
                <span
                    className={cn(
                        'flex min-w-0 items-center gap-2 md:w-[188px] md:shrink-0 md:pr-3',
                        t.unread ? 'text-ink-strong font-semibold' : 'text-ink-muted',
                    )}
                >
                    {showAccount && account && (
                        <span title={`${account.nickname} · ${account.email}`} className="contents">
                            <AccountAvatar account={account} size="xs" />
                        </span>
                    )}
                    <span className={cn('min-w-0 truncate', isDraft && 'text-danger')}>
                        <span className="block truncate">{isDraft ? 'Draft' : t.participants}</span>
                        {showAccount && account && (
                            <span className="text-ink-muted block truncate text-[9px] font-normal">
                                {account.nickname} · {account.email}
                            </span>
                        )}
                    </span>
                    {count > 0 && <span className="text-ink-muted shrink-0 font-normal">{count}</span>}
                    <span className={cn('ml-auto shrink-0 text-[10px] md:hidden', t.unread ? 'text-brand-ink font-semibold' : 'text-ink-muted')}>
                        {date}
                    </span>
                </span>
                <span className="flex min-w-0 items-center md:flex-1">
                    {labels.map((l) => (
                        <span
                            key={l.id}
                            className={cn(
                                'text-ink-muted mr-2.5 hidden h-5 shrink-0 items-center rounded-[5px] px-[7px] text-[9px] font-medium md:inline-flex',
                                ACCOUNT_COLORS[l.color].tint,
                            )}
                        >
                            {l.name}
                        </span>
                    ))}
                    <span className="min-w-0 truncate">
                        <span className={t.unread ? 'text-ink-strong font-semibold' : 'text-ink-muted'}>{t.subject}</span>
                        <span className="text-ink-muted hidden md:inline"> — {t.snippet}</span>
                    </span>
                </span>
                <span className="text-ink-muted truncate md:hidden">{t.snippet}</span>
            </button>

            {t.hasAttachments && (
                <Paperclip
                    size={14}
                    strokeWidth={ICON_STROKE}
                    className="text-nav-icon mt-[22px] ml-2 shrink-0 md:mt-0 md:mr-[45px]"
                    aria-label="Has attachments"
                />
            )}
            <span
                className={cn(
                    'hidden w-[56px] shrink-0 text-right text-[10px] md:block',
                    t.unread ? 'text-brand-ink font-semibold' : 'text-ink-muted',
                )}
            >
                {date}
            </span>
            <span
                className={cn('absolute right-4 bottom-0 left-[60px] h-px md:right-7 md:left-[96px]', t.unread ? 'bg-line-unread' : 'bg-line-soft')}
                aria-hidden="true"
            />
        </li>
    );
});

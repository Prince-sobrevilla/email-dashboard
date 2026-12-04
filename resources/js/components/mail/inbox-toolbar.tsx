import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ACCOUNT_COLORS, ICON_STROKE } from '@/lib/mail/appearance';
import { useMailbox } from '@/lib/mail/context';
import { CATEGORIES } from '@/lib/mail/selectors';
import { cn } from '@/lib/utils';
import type { BulkAction, MailCategory, MailThread } from '@/types/mail';
import {
    Archive,
    ArchiveRestore,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    Inbox,
    Info,
    Mail,
    MailOpen,
    MessagesSquare,
    MinusSquare,
    MoreHorizontal,
    RefreshCw,
    ShieldAlert,
    Square,
    SquareCheck,
    Star,
    Tag,
    Trash2,
    Undo2,
    Users,
    type LucideIcon,
} from 'lucide-react';
import { useRef, type KeyboardEvent } from 'react';

type SelectFilter = 'all' | 'none' | 'read' | 'unread' | 'starred' | 'unstarred';

interface ToolbarProps {
    threads: MailThread[];
    selected: Set<string>;
    onSelect: (ids: Set<string>) => void;
    page: number;
    pageSize: number;
    onPage: (page: number) => void;
    /** Gmail has more rows beyond those loaded. */
    hasMore?: boolean;
    /** Total shown after "of", e.g. "about 1200" (Gmail's estimate); defaults to the loaded count. */
    total?: string;
}

const IconButton = ({
    label,
    icon: Icon,
    onClick,
    disabled,
    reason,
}: {
    label: string;
    icon: LucideIcon;
    onClick: () => void;
    disabled?: boolean;
    reason?: string;
}) => (
    <button
        type="button"
        onClick={onClick}
        disabled={disabled || !!reason}
        aria-label={label}
        title={reason ? `${label}: ${reason}` : label}
        className="text-nav-icon hover:text-ink hover:bg-line-soft focus-visible:ring-ring rounded-lg p-2 outline-none focus-visible:ring-2 disabled:opacity-40"
    >
        <Icon size={18} strokeWidth={ICON_STROKE} aria-hidden="true" />
    </button>
);

/** Figma "Inbox toolbar" (node 4:128). With a selection it shows bulk actions for the selected threads. */
export function InboxToolbar({ threads, selected, onSelect, page, pageSize, onPage, hasMore = false, total }: ToolbarProps) {
    const { state, applyToThreads, toggleLabel, refresh, readOnly: accountReadOnly } = useMailbox();
    const pending = state.remote?.pending.some((id) => selected.has(id));
    const blocked = state.accounts.filter((a) => a.canModify === false && threads.some((t) => selected.has(t.id) && t.accountId === a.id));
    const pageThreads = threads.slice(page * pageSize, (page + 1) * pageSize);
    const selectedThreads = threads.filter((t) => selected.has(t.id));
    const allSelected = pageThreads.length > 0 && pageThreads.every((t) => selected.has(t.id));
    const SelectIcon = allSelected ? SquareCheck : selected.size > 0 ? MinusSquare : Square;
    const folder = state.view.folder;

    const pick = (filter: SelectFilter) => {
        const match: Record<SelectFilter, (t: MailThread) => boolean> = {
            all: () => true,
            none: () => false,
            read: (t) => !t.unread,
            unread: (t) => t.unread,
            starred: (t) => t.starred,
            unstarred: (t) => !t.starred,
        };
        onSelect(new Set(pageThreads.filter(match[filter]).map((t) => t.id)));
    };

    const act = (action: BulkAction) => {
        applyToThreads([...selected], action);
        if (!['read', 'unread', 'star', 'unstar'].includes(action)) onSelect(new Set());
    };

    // Labels are per account, so labelling is offered only when the selection is from one account.
    const selectedAccounts = new Set(selectedThreads.map((t) => t.accountId));
    const labelAccount = selectedAccounts.size === 1 ? [...selectedAccounts][0] : null;
    const labels = labelAccount ? state.labels.filter((l) => l.accountId === labelAccount) : [];
    const anyUnread = selectedThreads.some((t) => t.unread);
    const anyUnstarred = selectedThreads.some((t) => !t.starred);
    const inTrash = folder === 'trash' && !state.view.query;
    const inSpam = folder === 'spam' && !state.view.query;

    const start = threads.length === 0 ? 0 : page * pageSize + 1;
    const end = Math.min(threads.length, (page + 1) * pageSize);

    const readOnly = pending ? 'A change is already in progress.' : accountReadOnly;
    return (
        <div className="flex h-12 shrink-0 items-center gap-0.5 px-3 md:px-[19px]">
            <button
                type="button"
                onClick={() => pick(allSelected ? 'none' : 'all')}
                aria-label={allSelected ? 'Deselect all' : 'Select all on this page'}
                className="text-nav-icon hover:text-ink focus-visible:ring-ring rounded-lg p-2 outline-none focus-visible:ring-2"
            >
                <SelectIcon size={18} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </button>
            <DropdownMenu>
                <DropdownMenuTrigger
                    aria-label="Select by"
                    className="text-nav-icon hover:text-ink focus-visible:ring-ring -ml-1.5 rounded-md p-1 outline-none focus-visible:ring-2"
                >
                    <ChevronDown size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                    {(['all', 'none', 'read', 'unread', 'starred', 'unstarred'] as SelectFilter[]).map((f) => (
                        <DropdownMenuItem key={f} onSelect={() => pick(f)} className="capitalize">
                            {f}
                        </DropdownMenuItem>
                    ))}
                </DropdownMenuContent>
            </DropdownMenu>

            {selected.size === 0 ? (
                <>
                    <span className="ml-3" />
                    <IconButton label="Refresh" icon={RefreshCw} onClick={refresh} />
                    <DropdownMenu>
                        <DropdownMenuTrigger
                            aria-label="More actions"
                            className="text-nav-icon hover:text-ink focus-visible:ring-ring ml-2 rounded-lg p-2 outline-none focus-visible:ring-2"
                        >
                            <MoreHorizontal size={18} strokeWidth={ICON_STROKE} aria-hidden="true" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start">
                            <DropdownMenuItem
                                disabled={!!readOnly || !threads.some((t) => t.unread)}
                                title={readOnly}
                                onSelect={() =>
                                    applyToThreads(
                                        threads.filter((t) => t.unread).map((t) => t.id),
                                        'read',
                                    )
                                }
                            >
                                Mark all as read
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </>
            ) : (
                <div className="ml-2 flex min-w-0 items-center gap-0.5 overflow-x-auto" role="group" aria-label={`${selected.size} selected`}>
                    {inTrash ? (
                        <IconButton reason={readOnly} label="Restore to inbox" icon={Undo2} onClick={() => act('restore')} />
                    ) : inSpam ? (
                        <IconButton reason={readOnly} label="Not spam" icon={Inbox} onClick={() => act('notSpam')} />
                    ) : folder === 'inbox' && !state.view.query && !state.view.labelId ? (
                        <IconButton reason={readOnly} label="Archive" icon={Archive} onClick={() => act('archive')} />
                    ) : (
                        <IconButton reason={readOnly} label="Move to inbox" icon={ArchiveRestore} onClick={() => act('unarchive')} />
                    )}
                    {!inSpam && <IconButton reason={readOnly} label="Report spam" icon={ShieldAlert} onClick={() => act('spam')} />}
                    {!inTrash && <IconButton reason={readOnly} label="Delete" icon={Trash2} onClick={() => act('trash')} />}
                    <IconButton
                        reason={readOnly}
                        label={anyUnread ? 'Mark as read' : 'Mark as unread'}
                        icon={anyUnread ? MailOpen : Mail}
                        onClick={() => act(anyUnread ? 'read' : 'unread')}
                    />
                    <IconButton
                        reason={readOnly}
                        label={anyUnstarred ? 'Star' : 'Remove star'}
                        icon={Star}
                        onClick={() => act(anyUnstarred ? 'star' : 'unstar')}
                    />
                    <DropdownMenu>
                        <DropdownMenuTrigger
                            disabled={!!readOnly}
                            aria-label="Label"
                            title={readOnly ? `Label: ${readOnly}` : 'Label'}
                            className="text-nav-icon hover:text-ink focus-visible:ring-ring rounded-lg p-2 outline-none focus-visible:ring-2"
                        >
                            <Tag size={18} strokeWidth={ICON_STROKE} aria-hidden="true" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start" className="max-w-64">
                            {labelAccount ? (
                                <>
                                    <DropdownMenuLabel>Toggle label</DropdownMenuLabel>
                                    {labels.map((l) => (
                                        <DropdownMenuItem key={l.id} onSelect={() => toggleLabel([...selected], l.id)}>
                                            <Tag size={14} className={ACCOUNT_COLORS[l.color].fg} aria-hidden="true" />
                                            {l.name}
                                        </DropdownMenuItem>
                                    ))}
                                </>
                            ) : (
                                <DropdownMenuLabel className="text-ink-muted text-xs font-normal">
                                    Labels belong to one account. Select messages from a single account to label them.
                                </DropdownMenuLabel>
                            )}
                        </DropdownMenuContent>
                    </DropdownMenu>
                    <span className="text-ink-muted ml-2 text-[11px] whitespace-nowrap" title={blocked.map((a) => a.nickname).join(', ')}>
                        {selected.size} selected{blocked.length ? ` · ${blocked.length} read-only accounts` : ''}
                    </span>
                </div>
            )}

            <div className="ml-auto flex shrink-0 items-center gap-1">
                <span className="text-ink-muted hidden text-[11px] sm:inline">
                    {start}–{end} of {total ?? threads.length}
                </span>
                <IconButton label="Newer" icon={ChevronLeft} onClick={() => onPage(page - 1)} disabled={page === 0} />
                <IconButton label="Older" icon={ChevronRight} onClick={() => onPage(page + 1)} disabled={end >= threads.length && !hasMore} />
            </div>
        </div>
    );
}

const CATEGORY_META: Record<MailCategory, { label: string; icon: LucideIcon }> = {
    primary: { label: 'Primary', icon: Inbox },
    promotions: { label: 'Promotions', icon: Tag },
    social: { label: 'Social', icon: Users },
    updates: { label: 'Updates', icon: Info },
    forums: { label: 'Forums', icon: MessagesSquare },
};

/** Figma category tabs (nodes 4:145–4:166), extended with Updates and Forums. Arrow keys move between tabs. */
export function InboxTabs({ counts }: { counts: Record<MailCategory, number> }) {
    const { state, setView } = useMailbox();
    const refs = useRef<(HTMLButtonElement | null)[]>([]);

    const onKey = (e: KeyboardEvent, i: number) => {
        const delta = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (!delta) return;
        e.preventDefault();
        const next = (i + delta + CATEGORIES.length) % CATEGORIES.length;
        refs.current[next]?.focus();
        setView({ category: CATEGORIES[next] });
    };

    return (
        <div role="tablist" aria-label="Inbox categories" className="border-line flex shrink-0 overflow-x-auto border-t [scrollbar-width:none]">
            {CATEGORIES.map((c, i) => {
                const { label, icon: Icon } = CATEGORY_META[c];
                const active = state.view.category === c;
                const count = counts[c];
                return (
                    <button
                        key={c}
                        ref={(el) => {
                            refs.current[i] = el;
                        }}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        tabIndex={active ? 0 : -1}
                        onClick={() => setView({ category: c })}
                        onKeyDown={(e) => onKey(e, i)}
                        className={cn(
                            'focus-visible:ring-ring relative flex h-[62px] min-w-[150px] flex-1 items-center gap-3 px-[28px] text-[13px] whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-inset lg:max-w-[260px]',
                            active ? 'text-brand font-semibold' : 'text-ink-muted hover:bg-line-soft font-medium',
                        )}
                    >
                        <Icon size={19} strokeWidth={ICON_STROKE} className={active ? 'text-brand' : 'text-nav-icon'} aria-hidden="true" />
                        {label}
                        {count > 0 && (
                            <span
                                className={cn(
                                    'rounded-[6px] px-[7px] py-[5px] text-[10px] leading-none font-medium',
                                    active ? 'bg-brand-soft text-brand' : 'bg-chip text-ink-muted',
                                )}
                            >
                                {c === 'primary' ? count : `${count} new`}
                            </span>
                        )}
                        {active && <span className="bg-brand absolute right-[27px] bottom-0 left-[27px] h-[3px] rounded-[2px]" aria-hidden="true" />}
                    </button>
                );
            })}
        </div>
    );
}

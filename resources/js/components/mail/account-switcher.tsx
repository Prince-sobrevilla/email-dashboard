import { ICON_STROKE } from '@/lib/mail/appearance';
import { useMailbox } from '@/lib/mail/context';
import { filterAccounts } from '@/lib/mail/selectors';
import { cn } from '@/lib/utils';
import { Link, router } from '@inertiajs/react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Check, LayoutGrid, Plus, Search, X } from 'lucide-react';
import { type KeyboardEvent, useRef, useState } from 'react';
import { AccountAvatar, STATUS_TEXT } from './account-avatar';
import { useMailUi } from './mail-ui';

/** Search appears once the list is long enough to need it. */
const SEARCH_THRESHOLD = 5;

/** Figma "02 · Switch accounts" (node 4:330), plus search, an All accounts entry and keyboard navigation. */
export function AccountSwitcher() {
    const ui = useMailUi();
    const { state, setView } = useMailbox();
    const [term, setTerm] = useState('');
    const list = useRef<HTMLUListElement>(null);
    const accounts = filterAccounts(state.accounts, term);
    const totalUnread = state.accounts.reduce((n, a) => n + a.unreadCount, 0);

    const choose = (accountId: string | null) => {
        setView({ accountId, folder: 'inbox', query: '' });
        ui.setSwitcherOpen(false);
        setTerm('');
        if (window.location.pathname !== '/dashboard') router.visit('/dashboard');
    };

    // Arrow keys move between options; the list stays a plain set of buttons for screen readers.
    const onKeyDown = (e: KeyboardEvent) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        const items = [...(list.current?.querySelectorAll<HTMLButtonElement>('button[data-account-option]') ?? [])];
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
    };

    return (
        <DialogPrimitive.Root open={ui.switcherOpen} onOpenChange={(o) => (ui.setSwitcherOpen(o), o || setTerm(''))}>
            <DialogPrimitive.Portal>
                <DialogPrimitive.Overlay className="data-[state=open]:animate-in data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-[#29283d]/30" />
                <DialogPrimitive.Content
                    onCloseAutoFocus={(event) => {
                        event.preventDefault();
                        document.querySelector<HTMLButtonElement>('button[aria-label^="Switch account"]')?.focus();
                    }}
                    onKeyDown={onKeyDown}
                    className="bg-surface fixed inset-x-3 top-3 z-50 flex max-h-[calc(100dvh-1.5rem)] flex-col rounded-[20px] shadow-[var(--shadow-float)] outline-none sm:inset-x-auto sm:top-[76px] sm:right-6 sm:w-[368px]"
                >
                    <div className="relative px-6 pt-[23px]">
                        <DialogPrimitive.Title className="text-ink text-lg font-semibold">Your accounts</DialogPrimitive.Title>
                        <DialogPrimitive.Description className="text-ink-muted mt-1.5 text-xs">
                            One place for every inbox.
                        </DialogPrimitive.Description>
                        <DialogPrimitive.Close
                            aria-label="Close account switcher"
                            className="text-ink-muted hover:text-ink absolute top-2.5 right-3 flex size-11 items-center justify-center rounded-[10px]"
                        >
                            <X size={20} strokeWidth={ICON_STROKE} aria-hidden="true" />
                        </DialogPrimitive.Close>
                    </div>

                    {state.accounts.length > SEARCH_THRESHOLD && (
                        <label className="bg-field mx-4 mt-4 flex h-10 items-center gap-2 rounded-[10px] px-3">
                            <Search size={16} strokeWidth={ICON_STROKE} className="text-nav-icon" aria-hidden="true" />
                            <input
                                value={term}
                                onChange={(e) => setTerm(e.target.value)}
                                placeholder={`Search ${state.accounts.length} accounts`}
                                aria-label="Search accounts"
                                className="text-ink placeholder:text-ink-muted min-w-0 flex-1 bg-transparent text-xs outline-none"
                            />
                        </label>
                    )}

                    <ul ref={list} className="mt-3 min-h-0 flex-1 overflow-y-auto px-3" aria-label="Accounts">
                        {!term && (
                            <li>
                                <Option
                                    active={state.view.accountId === null}
                                    onClick={() => choose(null)}
                                    title="All accounts"
                                    subtitle={`${state.accounts.length} inboxes together`}
                                    meta={`${totalUnread} unread`}
                                >
                                    <span className="bg-brand-soft text-brand flex size-[42px] items-center justify-center rounded-[12px]">
                                        <LayoutGrid size={22} strokeWidth={ICON_STROKE} aria-hidden="true" />
                                    </span>
                                </Option>
                            </li>
                        )}
                        {accounts.map((a) => (
                            <li key={a.id}>
                                <Option
                                    active={state.view.accountId === a.id}
                                    onClick={() => choose(a.id)}
                                    title={a.nickname}
                                    subtitle={a.email}
                                    meta={a.status === 'connected' ? `${a.unreadCount} unread` : STATUS_TEXT[a.status]}
                                    warn={a.status !== 'connected'}
                                    isDefault={a.isDefault}
                                >
                                    <AccountAvatar account={a} size="lg" showStatus />
                                </Option>
                            </li>
                        ))}
                        {accounts.length === 0 && (
                            <li className="text-ink-muted px-3 py-6 text-center text-xs">
                                {term ? `No account matches “${term}”.` : 'No Gmail accounts connected yet.'}
                            </li>
                        )}
                    </ul>

                    <div className="bg-line mx-6 mt-2 h-px shrink-0" />
                    <div className="flex shrink-0 items-center gap-2 px-4 pt-3">
                        <button
                            type="button"
                            onClick={() => ui.setAddAccountOpen(true)}
                            className="text-brand hover:bg-brand-soft focus-visible:ring-ring flex h-[42px] flex-1 items-center gap-5 rounded-[10px] px-[15px] text-xs font-medium outline-none focus-visible:ring-2"
                        >
                            <Plus size={20} strokeWidth={ICON_STROKE} aria-hidden="true" />
                            Add another Google account
                        </button>
                        <Link
                            href="/settings/accounts"
                            onClick={() => ui.setSwitcherOpen(false)}
                            className="text-ink-muted hover:text-ink shrink-0 rounded-[8px] px-2 py-2 text-[11px]"
                        >
                            Manage
                        </Link>
                    </div>
                    <p className="text-ink-muted px-[25px] pt-1 pb-5 text-[10px]">Accounts stay separate. Switching stays simple.</p>
                </DialogPrimitive.Content>
            </DialogPrimitive.Portal>
        </DialogPrimitive.Root>
    );
}

interface OptionProps {
    active: boolean;
    onClick: () => void;
    title: string;
    subtitle: string;
    meta: string;
    warn?: boolean;
    isDefault?: boolean;
    children: React.ReactNode;
}

function Option({ active, onClick, title, subtitle, meta, warn, isDefault, children }: OptionProps) {
    return (
        <button
            type="button"
            data-account-option
            onClick={onClick}
            aria-current={active ? 'true' : undefined}
            className={cn(
                'hover:bg-row-unread focus-visible:ring-ring flex h-[76px] w-full items-center gap-[14px] rounded-[12px] px-3 text-left outline-none focus-visible:ring-2',
                active && 'bg-row-unread',
            )}
        >
            {children}
            <span className="min-w-0 flex-1">
                <span className="text-ink flex items-center gap-2 text-[13px] font-semibold">
                    <span className="truncate">{title}</span>
                    {isDefault && <span className="bg-chip text-ink-muted rounded px-1.5 py-0.5 text-[9px] font-medium">Default</span>}
                </span>
                <span className="text-ink-muted mt-[5px] block truncate text-[11px]">{subtitle}</span>
                <span className={cn('mt-[5px] block text-[10px] font-medium', warn ? 'text-warning' : active ? 'text-brand' : 'text-ink-muted')}>
                    {meta}
                </span>
            </span>
            {active && <Check size={18} strokeWidth={2} className="text-brand shrink-0" aria-label="Current" />}
        </button>
    );
}

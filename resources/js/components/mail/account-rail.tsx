import { ICON_STROKE } from '@/lib/mail/appearance';
import { useMailbox } from '@/lib/mail/context';
import { cn } from '@/lib/utils';
import { Link, router } from '@inertiajs/react';
import { CircleHelp, LayoutGrid, Mail, Plus } from 'lucide-react';
import { useId } from 'react';
import { AccountAvatar, STATUS_TEXT } from './account-avatar';
import { useMailUi } from './mail-ui';

const MAIL_PATH = '/dashboard';

const badge = (n: number) => (n > 99 ? '99+' : String(n));

/** Figma "Account rail" (node 4:3): 76px column. The account list scrolls so any number of accounts fits. */
export function AccountRail({ className }: { className?: string }) {
    const { state, setView } = useMailbox();
    const ui = useMailUi();
    const listId = useId();
    const onMailPage = typeof window !== 'undefined' && window.location.pathname === MAIL_PATH;
    const activeId = onMailPage ? state.view.accountId : undefined;

    const select = (accountId: string | null) => {
        setView({ accountId, folder: 'inbox', query: '' });
        ui.setNavOpen(false);
        if (!onMailPage) router.visit(MAIL_PATH);
    };

    return (
        <nav aria-label="Accounts" className={cn('bg-rail flex h-full w-[76px] shrink-0 flex-col items-center pt-6 pb-5', className)}>
            <button
                type="button"
                onClick={ui.toggleAccounts}
                disabled={ui.savingRail}
                aria-label={ui.accountsCollapsed ? 'Show accounts' : 'Hide accounts'}
                title={ui.accountsCollapsed ? 'Show accounts' : 'Hide accounts'}
                aria-expanded={!ui.accountsCollapsed}
                aria-controls={listId}
                className="text-nav-icon hover:text-ink focus-visible:ring-ring mb-3 flex size-11 shrink-0 items-center justify-center rounded-lg outline-none focus-visible:ring-2"
            >
                <svg
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    aria-hidden="true"
                >
                    <line x1="4" y1="6" x2="20" y2="6" />
                    <line x1="4" y1="12" x2="20" y2="12" />
                    <line x1="4" y1="18" x2="20" y2="18" />
                </svg>
            </button>
            <Link
                href={MAIL_PATH}
                aria-label="Email Dashboard home"
                className="bg-brand flex size-10 items-center justify-center rounded-[13px] text-white"
            >
                <Mail size={22} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </Link>

            <RailButton
                active={activeId === null}
                label={`All accounts · ${state.accounts.reduce((n, a) => n + a.unreadCount, 0)} unread`}
                onClick={() => select(null)}
                className="mt-[33px]"
            >
                <LayoutGrid size={22} strokeWidth={ICON_STROKE} className={activeId === null ? 'text-brand' : 'text-nav-icon'} aria-hidden="true" />
            </RailButton>

            <div className="bg-rail-line my-[11px] h-px w-9 shrink-0" />

            <div
                id={listId}
                aria-hidden={ui.accountsCollapsed}
                inert={ui.accountsCollapsed}
                className={cn(
                    'grid min-h-0 w-full basis-0 overflow-hidden transition-[flex-grow,opacity] duration-200 ease-out motion-reduce:transition-none',
                    ui.accountsCollapsed ? 'grow-0 opacity-0' : 'grow opacity-100',
                )}
            >
                <ul className="flex min-h-0 w-full flex-col items-center gap-[10px] overflow-y-auto py-[11px] [scrollbar-width:none]">
                    {state.accounts.map((account) => {
                        const active = account.id === activeId;
                        const label = `${account.nickname} · ${account.email} · ${account.unreadCount} unread${account.status !== 'connected' ? ` · ${STATUS_TEXT[account.status]}` : ''}`;
                        return (
                            <li key={account.id} className="relative flex w-full justify-center">
                                <RailButton active={active} label={label} onClick={() => select(account.id)}>
                                    <AccountAvatar
                                        account={account}
                                        size="md"
                                        plain={active}
                                        showStatus
                                        className={cn(active && 'size-[52px] rounded-[16px] [&>svg]:size-[23px]')}
                                    />
                                </RailButton>
                                {account.unreadCount > 0 && (
                                    <span
                                        className="bg-brand pointer-events-none absolute top-0 right-2.5 min-w-4 rounded-full px-1 text-center text-[9px] leading-4 font-semibold text-white"
                                        aria-hidden="true"
                                    >
                                        {badge(account.unreadCount)}
                                    </span>
                                )}
                            </li>
                        );
                    })}
                </ul>
            </div>
            <div className="flex w-full shrink-0 justify-center pt-[9px]">
                <button
                    type="button"
                    onClick={() => ui.setAddAccountOpen(true)}
                    aria-label="Add another Google account"
                    title="Add another Google account"
                    className="border-rail-dashed text-nav-icon hover:text-brand focus-visible:ring-ring flex size-11 items-center justify-center rounded-[14px] border border-dashed outline-none focus-visible:ring-2"
                >
                    <Plus size={20} strokeWidth={ICON_STROKE} aria-hidden="true" />
                </button>
            </div>

            <button
                type="button"
                onClick={() => ui.setHelpOpen(true)}
                aria-label="Help and keyboard shortcuts"
                title="Help and keyboard shortcuts"
                className="text-nav-icon hover:text-ink focus-visible:ring-ring mt-3 rounded-lg p-1 outline-none focus-visible:ring-2"
            >
                <CircleHelp size={22} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </button>
        </nav>
    );
}

function RailButton({
    active,
    label,
    onClick,
    children,
    className,
}: {
    active: boolean;
    label: string;
    onClick: () => void;
    children: React.ReactNode;
    className?: string;
}) {
    return (
        <div className={cn('relative flex w-full justify-center', className)}>
            {active && <span className="bg-brand absolute top-1/2 left-0 h-6 w-[3px] -translate-y-1/2 rounded-[2px]" aria-hidden="true" />}
            <button
                type="button"
                onClick={onClick}
                aria-label={label}
                aria-current={active ? 'true' : undefined}
                title={label}
                className={cn(
                    'focus-visible:ring-ring flex items-center justify-center rounded-[16px] outline-none focus-visible:ring-2',
                    active ? 'bg-surface size-[52px]' : 'size-11 hover:opacity-90',
                )}
            >
                {children}
            </button>
        </div>
    );
}

import { ICON_STROKE } from '@/lib/mail/appearance';
import { useMailbox } from '@/lib/mail/context';
import { activeAccount } from '@/lib/mail/selectors';
import { Link } from '@inertiajs/react';
import { ChevronDown, CircleHelp, LayoutGrid, Menu, Search, Settings, X } from 'lucide-react';
import { useState } from 'react';
import { AccountAvatar } from './account-avatar';
import { MailSearch } from './mail-search';
import { useMailUi } from './mail-ui';

export function Brand() {
    return (
        <Link href="/dashboard" className="text-ink flex items-baseline gap-1.5 whitespace-nowrap" aria-label="Email Dashboard home">
            <span className="text-[23px] font-semibold tracking-[-0.01em]">Email</span>
            <span className="text-ink-muted text-[9px] font-semibold tracking-[0.04em]">DASHBOARD</span>
        </Link>
    );
}

/** Figma "Top bar" (node 4:4). Below md it collapses to menu, brand, search toggle and account button. */
export function MailHeader() {
    const { state } = useMailbox();
    const ui = useMailUi();
    const [mobileSearch, setMobileSearch] = useState(false);
    const account = activeAccount(state);
    const unified = state.view.accountId === null;

    const accountButton = (
        <button
            type="button"
            onClick={() => ui.setSwitcherOpen(true)}
            aria-label={`Switch account. Current: ${unified ? 'All accounts' : `${account?.nickname} (${account?.email})`}`}
            className="bg-surface focus-visible:ring-ring flex h-12 shrink-0 items-center gap-3 rounded-[14px] pr-4 pl-3.5 text-left outline-none focus-visible:ring-2 md:w-[220px] xl:w-[280px]"
        >
            {unified || !account ? (
                <LayoutGrid size={20} strokeWidth={ICON_STROKE} className="text-brand" aria-hidden="true" />
            ) : (
                <AccountAvatar account={account} size="xs" className="size-5 bg-transparent [&>svg]:size-5" />
            )}
            <span className="hidden min-w-0 flex-1 md:block">
                <span className="text-ink block truncate text-[13px] font-semibold">{unified ? 'All accounts' : account?.name}</span>
                <span className="text-ink-muted block truncate text-[10px]">
                    {unified
                        ? `${state.accounts.length} connected inboxes`
                        : /account/i.test(account?.nickname ?? '')
                          ? account?.nickname
                          : `${account?.nickname} account`}
                </span>
            </span>
            <ChevronDown size={18} strokeWidth={ICON_STROKE} className="text-nav-icon hidden md:block" aria-hidden="true" />
        </button>
    );

    return (
        <header className="flex h-14 shrink-0 items-center gap-2 px-3 md:h-[88px] md:gap-0 md:px-0">
            <button
                type="button"
                onClick={() => ui.setNavOpen(true)}
                aria-label="Open navigation"
                className="text-nav-icon focus-visible:ring-ring rounded-lg p-2 outline-none focus-visible:ring-2 lg:hidden"
            >
                <Menu size={22} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </button>

            {mobileSearch ? (
                <div className="flex flex-1 items-center gap-1 md:hidden">
                    <MailSearch className="h-10 flex-1" autoFocus />
                    <button type="button" onClick={() => setMobileSearch(false)} aria-label="Close search" className="text-nav-icon rounded-lg p-2">
                        <X size={20} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    </button>
                </div>
            ) : (
                <>
                    <div className="flex-1 md:w-[224px] md:flex-none md:pl-7">
                        <Brand />
                    </div>
                    <button
                        type="button"
                        onClick={() => setMobileSearch(true)}
                        aria-label="Search mail"
                        className="text-nav-icon rounded-lg p-2 md:hidden"
                    >
                        <Search size={21} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    </button>
                </>
            )}

            <MailSearch className="hidden max-w-[700px] min-w-0 flex-1 md:flex" />

            <div className="flex items-center gap-1 md:ml-auto md:gap-[13px] md:pr-6 md:pl-6">
                <button
                    type="button"
                    onClick={() => ui.setHelpOpen(true)}
                    aria-label="Help and keyboard shortcuts"
                    className="text-nav-icon hover:text-ink focus-visible:ring-ring hidden rounded-lg p-1 outline-none focus-visible:ring-2 md:block"
                >
                    <CircleHelp size={21} strokeWidth={ICON_STROKE} aria-hidden="true" />
                </button>
                <Link
                    href="/settings/accounts"
                    aria-label="Settings"
                    className="text-nav-icon hover:text-ink focus-visible:ring-ring hidden rounded-lg p-1 outline-none focus-visible:ring-2 md:mr-3 md:block"
                >
                    <Settings size={21} strokeWidth={ICON_STROKE} aria-hidden="true" />
                </Link>
                {!mobileSearch && accountButton}
            </div>
        </header>
    );
}

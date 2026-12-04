import { sendJson } from '@/lib/mail/server-mailbox';
import type { SharedData } from '@/types';
import type { ComposeDraft } from '@/types/mail';
import { usePage } from '@inertiajs/react';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';

interface SentInfo {
    recipient: string;
    isReply: boolean;
}

interface MailUi {
    accountsCollapsed: boolean;
    savingRail: boolean;
    railError: string | null;
    toggleAccounts(): void;
    /** 'new' = blank message; the composer picks the default sending account. */
    draft: ComposeDraft | 'new' | null;
    openCompose(draft?: ComposeDraft): void;
    closeCompose(): void;
    switcherOpen: boolean;
    setSwitcherOpen(open: boolean): void;
    addAccountOpen: boolean;
    setAddAccountOpen(open: boolean): void;
    helpOpen: boolean;
    setHelpOpen(open: boolean): void;
    navOpen: boolean;
    setNavOpen(open: boolean): void;
    sent: SentInfo | null;
    setSent(info: SentInfo | null): void;
}

const MailUiContext = createContext<MailUi | null>(null);

/** UI-only state (dialogs, drawer). Mailbox data lives in MailboxProvider. */
export function MailUiProvider({ children }: { children: ReactNode }) {
    const savedCollapsed = usePage<SharedData>().props.preferences?.accountRailCollapsed ?? false;
    const [accountsCollapsed, setAccountsCollapsed] = useState(savedCollapsed);
    const [savingRail, setSavingRail] = useState(false);
    const [railError, setRailError] = useState<string | null>(null);
    useEffect(() => setAccountsCollapsed(savedCollapsed), [savedCollapsed]);
    const toggleAccounts = useCallback(async () => {
        if (savingRail) return;
        const next = !accountsCollapsed;
        setAccountsCollapsed(next);
        setSavingRail(true);
        setRailError(null);
        try {
            await sendJson('PATCH', '/settings/preferences', { accountRailCollapsed: next });
        } catch {
            setAccountsCollapsed(!next);
            setRailError('Could not save the account sidebar preference. Please try again.');
        } finally {
            setSavingRail(false);
        }
    }, [accountsCollapsed, savingRail]);
    const [draft, setDraft] = useState<ComposeDraft | 'new' | null>(null);
    const [switcherOpen, setSwitcherOpen] = useState(false);
    const [addAccountOpen, setAddAccountOpen] = useState(false);
    const [helpOpen, setHelpOpen] = useState(false);
    const [navOpen, setNavOpen] = useState(false);
    const [sent, setSent] = useState<SentInfo | null>(null);

    const value = useMemo<MailUi>(
        () => ({
            accountsCollapsed,
            savingRail,
            railError,
            toggleAccounts,
            draft,
            openCompose: (d) => {
                setNavOpen(false);
                setDraft(d ?? 'new');
            },
            closeCompose: () => setDraft(null),
            switcherOpen,
            setSwitcherOpen,
            addAccountOpen,
            setAddAccountOpen: (open) => {
                if (open) setSwitcherOpen(false);
                setAddAccountOpen(open);
            },
            helpOpen,
            setHelpOpen,
            navOpen,
            setNavOpen,
            sent,
            setSent,
        }),
        [draft, switcherOpen, addAccountOpen, helpOpen, navOpen, sent, accountsCollapsed, savingRail, railError, toggleAccounts],
    );

    return <MailUiContext.Provider value={value}>{children}</MailUiContext.Provider>;
}

export function useMailUi(): MailUi {
    const value = useContext(MailUiContext);
    if (!value) throw new Error('useMailUi must be used inside <MailUiProvider>.');
    return value;
}

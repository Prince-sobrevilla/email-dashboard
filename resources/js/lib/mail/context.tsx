import type { SharedData } from '@/types';
import type { MailAccount, MailboxController } from '@/types/mail';
import { usePage } from '@inertiajs/react';
import { createContext, type ReactNode, useContext } from 'react';
import { useDemoMailbox } from './demo-store';
import { setDisplayTimeZone } from './format';
import { useServerMailbox } from './server-mailbox';

const MailboxContext = createContext<MailboxController | null>(null);

/**
 * Supplies the mailbox to the dashboard: the server-backed controller by default, the in-browser demo
 * only when the server enables it explicitly (EMAIL_DEMO_MODE, never in production).
 */
export function MailboxProvider({ children, controller }: { children: ReactNode; controller?: MailboxController }) {
    const { mailbox, preferences, auth } = usePage<SharedData>().props;
    // Before children render, so every date below uses the saved timezone.
    setDisplayTimeZone(preferences?.timezone);
    if (controller) return <MailboxContext.Provider value={controller}>{children}</MailboxContext.Provider>;
    if (mailbox?.demo) return <DemoMailbox>{children}</DemoMailbox>;
    return (
        <ServerMailbox accounts={mailbox?.accounts ?? NO_ACCOUNTS} userId={auth?.user?.id ?? null}>
            {children}
        </ServerMailbox>
    );
}

const NO_ACCOUNTS: MailAccount[] = [];

function DemoMailbox({ children }: { children: ReactNode }) {
    return <MailboxContext.Provider value={useDemoMailbox()}>{children}</MailboxContext.Provider>;
}

function ServerMailbox({ children, accounts, userId }: { children: ReactNode; accounts: MailAccount[]; userId: unknown }) {
    return <MailboxContext.Provider value={useServerMailbox(accounts, userId)}>{children}</MailboxContext.Provider>;
}

export function useMailbox(): MailboxController {
    const value = useContext(MailboxContext);
    if (!value) throw new Error('useMailbox must be used inside <MailboxProvider>.');
    return value;
}

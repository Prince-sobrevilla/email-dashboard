import { AccountRail } from '@/components/mail/account-rail';
import { AccountSwitcher } from '@/components/mail/account-switcher';
import { ComposeModal } from '@/components/mail/compose-modal';
import { AddAccountDialog, HelpDialog, MessageSentDialog } from '@/components/mail/mail-dialogs';
import { MailHeader } from '@/components/mail/mail-header';
import { MailUiProvider, useMailUi } from '@/components/mail/mail-ui';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { ICON_STROKE } from '@/lib/mail/appearance';
import { MailboxProvider, useMailbox } from '@/lib/mail/context';
import { PenLine } from 'lucide-react';
import { type ReactNode, useEffect } from 'react';

interface Props {
    /** Column next to the content: mail folders, or the settings menu. */
    sidebar: ReactNode;
    children: ReactNode;
}

/**
 * Dashboard shell from Figma frame 01 (node 4:2): 76px account rail, 88px top bar, 224px navigation, content card.
 * ≥1024px: everything visible. 768–1023px: rail stays, navigation moves to a drawer. <768px: rail and navigation share the drawer.
 */
export default function EmailLayout(props: Props) {
    return (
        <MailboxProvider>
            <MailUiProvider>
                <Shell {...props} />
            </MailUiProvider>
        </MailboxProvider>
    );
}

function Shell({ sidebar, children }: Props) {
    const ui = useMailUi();
    const { state } = useMailbox();

    // "c" opens the composer, as in Gmail, unless the user is typing.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const t = e.target as HTMLElement;
            if (e.key !== 'c' || e.ctrlKey || e.metaKey || e.altKey || t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))
                return;
            if (document.querySelector('[role="dialog"]') || state.accounts.length === 0) return;
            e.preventDefault();
            ui.openCompose();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [ui, state.accounts.length]);

    return (
        <div className="bg-background flex h-dvh overflow-hidden">
            <AccountRail className="hidden md:flex" />

            <div className="flex min-w-0 flex-1 flex-col">
                <MailHeader />
                <div className="flex min-h-0 flex-1">
                    <aside aria-label="Navigation" className="hidden w-[224px] shrink-0 overflow-y-auto lg:block">
                        {sidebar}
                    </aside>
                    <main className="bg-surface min-w-0 flex-1 overflow-hidden md:mr-6 md:mb-6 md:rounded-[20px]">{children}</main>
                </div>
            </div>

            <Sheet open={ui.navOpen} onOpenChange={ui.setNavOpen}>
                <SheetContent side="left" className="bg-background flex w-[300px] max-w-[88vw] flex-row gap-0 p-0" aria-describedby={undefined}>
                    <SheetTitle className="sr-only">Navigation</SheetTitle>
                    <AccountRail />
                    <div className="min-w-0 flex-1 overflow-y-auto">{sidebar}</div>
                </SheetContent>
            </Sheet>

            {state.accounts.length > 0 && (
                <button
                    type="button"
                    onClick={() => ui.openCompose()}
                    aria-label="Compose"
                    className="bg-brand fixed right-5 bottom-5 z-40 flex h-14 items-center gap-2 rounded-[16px] px-5 text-sm font-semibold text-white shadow-[var(--shadow-float)] lg:hidden"
                >
                    <PenLine size={20} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    <span className="hidden sm:inline">Compose</span>
                </button>
            )}

            <ComposeModal />
            <AccountSwitcher />
            <AddAccountDialog />
            <MessageSentDialog />
            <HelpDialog />
            {ui.railError && (
                <p role="alert" className="bg-surface text-danger fixed bottom-5 left-5 z-50 max-w-xs rounded-lg p-3 text-sm shadow-lg">
                    {ui.railError}
                </p>
            )}
        </div>
    );
}

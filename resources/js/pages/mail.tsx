import { ConnectionNotice } from '@/components/mail/connection-notice';
import { EmailReader } from '@/components/mail/email-reader';
import { InboxView } from '@/components/mail/inbox-view';
import { MailSidebar } from '@/components/mail/mail-sidebar';
import { useMailUi } from '@/components/mail/mail-ui';
import { DemoNotice, EmptyState, ErrorState, LoadingState } from '@/components/mail/states';
import { Button } from '@/components/ui/button';
import EmailLayout from '@/layouts/email-layout';
import { useMailbox } from '@/lib/mail/context';
import { Head } from '@inertiajs/react';
import { MailPlus } from 'lucide-react';

export default function Mail() {
    return (
        <EmailLayout sidebar={<MailSidebar />}>
            <Head title="Mail" />
            <MailContent />
        </EmailLayout>
    );
}

export function MailContent() {
    const { state, openThread } = useMailbox();
    const reader = state.remote?.reader;
    // Real mode: the reader keeps its own copy, so it survives list reloads and links straight to a conversation.
    const thread = state.openThreadId
        ? state.remote
            ? (reader?.thread ?? undefined)
            : state.threads.find((t) => t.id === state.openThreadId)
        : undefined;
    const opening = !!state.openThreadId && !!state.remote && !thread;

    return (
        <div className="flex h-full min-h-0 flex-col">
            <ConnectionNotice className="mx-4 mt-4 md:mx-7" />
            <div className="min-h-0 flex-1">
                {thread ? (
                    <EmailReader thread={thread} />
                ) : opening ? (
                    reader?.status === 'error' ? (
                        <ErrorState
                            title="Couldn't open this conversation"
                            description={reader.error}
                            action={
                                <Button size="sm" variant="secondary" onClick={() => openThread(null)}>
                                    Back to the list
                                </Button>
                            }
                        />
                    ) : (
                        <LoadingState rows={4} />
                    )
                ) : (
                    <MailBody />
                )}
            </div>
        </div>
    );
}

function MailBody() {
    const { state, isDemo } = useMailbox();
    const ui = useMailUi();

    if (state.accounts.length === 0) {
        return (
            <EmptyState
                icon={MailPlus}
                title="Connect your first Gmail account"
                description="Add as many Google accounts as you like. Each keeps its own messages, labels and drafts; the All accounts view brings them together."
                action={
                    <div className="flex flex-col items-center gap-3">
                        <Button onClick={() => ui.setAddAccountOpen(true)}>Connect a Gmail account</Button>
                        {isDemo && <DemoNotice>Demo mode: this adds a simulated account.</DemoNotice>}
                    </div>
                }
                className="h-full"
            />
        );
    }

    return <InboxView />;
}

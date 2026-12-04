import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ICON_STROKE } from '@/lib/mail/appearance';
import { useMailbox } from '@/lib/mail/context';
import type { SharedData } from '@/types';
import type { MailAccount } from '@/types/mail';
import { usePage } from '@inertiajs/react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Check, X } from 'lucide-react';
import { type FormEvent, type ReactNode, useState } from 'react';
import { useMailUi } from './mail-ui';
import { DemoNotice } from './states';

function Shell({
    open,
    onOpenChange,
    className,
    children,
    label,
}: {
    open: boolean;
    onOpenChange: (o: boolean) => void;
    className: string;
    children: ReactNode;
    label?: string;
}) {
    return (
        <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
            <DialogPrimitive.Portal>
                <DialogPrimitive.Overlay className="data-[state=open]:animate-in data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-[#29283d]/30" />
                <DialogPrimitive.Content
                    aria-describedby={undefined}
                    aria-label={label}
                    className={`bg-surface fixed top-1/2 left-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[18px] shadow-[var(--shadow-float)] outline-none ${className}`}
                >
                    {children}
                </DialogPrimitive.Content>
            </DialogPrimitive.Portal>
        </DialogPrimitive.Root>
    );
}

const CloseButton = ({ label }: { label: string }) => (
    <DialogPrimitive.Close
        aria-label={label}
        className="text-ink-muted hover:text-ink absolute top-1.5 right-3 flex h-12 w-[52px] items-center justify-center rounded-[8px]"
    >
        <X size={22} strokeWidth={ICON_STROKE} aria-hidden="true" />
    </DialogPrimitive.Close>
);

/** What the Phase 04 connection asks Google for (GoogleOAuthService::SCOPES). Kept in step with the server. */
const PERMISSIONS = ['Your name, email address and profile picture', 'Read, send and organize your Gmail messages (labels, archive, trash)'];

/**
 * Figma "Connect a Gmail account" (node 4:1449).
 * Real mode: "Continue with Google" leaves for Google's consent page, and Google's callback adds the account.
 * Demo mode: continuing adds a simulated account instead.
 */
export function AddAccountDialog() {
    const ui = useMailUi();
    const { addAccount, connectGoogle, setView, isDemo } = useMailbox();
    const mailbox = usePage<SharedData>().props.mailbox;
    const configured = isDemo || !!mailbox?.googleConfigured;
    const failed = mailbox?.connection?.status === 'error' ? mailbox.connection.message : null;
    const [connecting, setConnecting] = useState(false);
    const [step, setStep] = useState<'intro' | 'demo'>('intro');
    const [email, setEmail] = useState('');
    const [nickname, setNickname] = useState('');
    const [error, setError] = useState<string | null>(null);

    const reset = (open: boolean) => {
        ui.setAddAccountOpen(open);
        if (!open) {
            setStep('intro');
            setConnecting(false);
            setEmail('');
            setNickname('');
            setError(null);
        }
    };

    const submit = (e: FormEvent) => {
        e.preventDefault();
        try {
            const account = addAccount({ email, nickname });
            setView({ accountId: account.id, folder: 'inbox', query: '' });
            reset(false);
        } catch (err) {
            setError((err as Error).message);
        }
    };

    return (
        <Shell open={ui.addAccountOpen} onOpenChange={reset} className="p-9 sm:w-[480px]">
            <CloseButton label="Close connection dialog" />
            <DialogPrimitive.Title className="text-ink text-[26px] font-semibold">Connect your Gmail</DialogPrimitive.Title>
            <p className="text-ink-muted mt-3 text-[13px]">A new inbox. The same calm workspace.</p>

            {step === 'intro' ? (
                <>
                    <p className="text-reader-sender mt-12 text-sm font-medium">Keep your accounts together, not mixed up.</p>
                    <p className="text-ink-muted mt-3 text-xs leading-[22px]">
                        Switch between personal and work email in one click.
                        <br />
                        Your messages, labels, and drafts stay with each account.
                    </p>
                    {!isDemo && (
                        <div className="bg-field-soft mt-8 rounded-[12px] p-4 text-xs">
                            <p className="text-ink font-medium">Google will ask you to allow:</p>
                            <ul className="text-ink-muted mt-2 list-disc space-y-1 pl-4">
                                {PERMISSIONS.map((p) => (
                                    <li key={p}>{p}</li>
                                ))}
                            </ul>
                            <p className="text-ink-muted mt-2">
                                Email Dashboard can read, send and organize your mail. It never deletes mail permanently: trash stays recoverable in
                                Gmail. You choose the Google account on the next screen.
                            </p>
                        </div>
                    )}
                    {failed && (
                        <p role="alert" className="text-danger mt-4 text-xs">
                            {failed}
                        </p>
                    )}
                    <button
                        type="button"
                        onClick={() => {
                            if (isDemo) return setStep('demo');
                            setConnecting(true);
                            connectGoogle?.({ onFinish: () => setConnecting(false) });
                        }}
                        disabled={!configured || connecting}
                        className="bg-brand focus-visible:ring-ring mt-10 h-12 w-full rounded-[11px] text-sm font-semibold text-white outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                        {connecting ? 'Opening Google…' : 'Continue with Google'}
                    </button>
                    <p className="text-ink-muted mt-5 text-[11px]">
                        {isDemo
                            ? 'Demo mode: continuing adds a simulated account, with no Google sign-in.'
                            : configured
                              ? 'You will finish on Google’s own sign-in page, then come back here.'
                              : 'Google sign-in is not set up on this server yet. The app’s administrator adds the Google OAuth client to the server settings (see docs/GOOGLE_OAUTH_SETUP.md).'}
                    </p>
                    <p className="text-ink-muted mt-2 text-[11px]">No passwords are collected or stored here.</p>
                </>
            ) : (
                <form onSubmit={submit} className="mt-8 grid gap-4">
                    <DemoNotice className="text-[11px]">Simulated connection: no Google sign-in, no real mailbox.</DemoNotice>
                    <div className="grid gap-1.5">
                        <Label htmlFor="demo-email">Gmail address</Label>
                        <Input
                            id="demo-email"
                            type="email"
                            value={email}
                            onChange={(e) => (setEmail(e.target.value), setError(null))}
                            placeholder="name@gmail.com"
                            autoFocus
                            aria-invalid={!!error}
                        />
                    </div>
                    <div className="grid gap-1.5">
                        <Label htmlFor="demo-nickname">Nickname (optional)</Label>
                        <Input id="demo-nickname" value={nickname} onChange={(e) => setNickname(e.target.value)} placeholder="e.g. Work" />
                    </div>
                    {error && (
                        <p role="alert" className="text-danger text-xs">
                            {error}
                        </p>
                    )}
                    <button type="submit" className="bg-brand h-12 w-full rounded-[11px] text-sm font-semibold text-white">
                        Add demo account
                    </button>
                </form>
            )}
        </Shell>
    );
}

/** Figma "Message sent · Preview" (node 4:1441). */
export function MessageSentDialog() {
    const ui = useMailUi();
    const { isDemo } = useMailbox();
    const sent = ui.sent;
    return (
        <Shell open={!!sent} onOpenChange={(o) => !o && ui.setSent(null)} className="p-6 sm:w-[360px]">
            <div className="flex items-start gap-3.5">
                <span className="bg-success-soft text-success flex size-[34px] shrink-0 items-center justify-center rounded-[12px]">
                    <Check size={17} strokeWidth={2.2} aria-hidden="true" />
                </span>
                <div>
                    <DialogPrimitive.Title className="text-ink text-[17px] font-semibold">Message sent</DialogPrimitive.Title>
                    <p className="text-ink-muted mt-1 text-[11px]">
                        {isDemo
                            ? `Your ${sent?.isReply ? 'reply' : 'message'} is on its way to ${sent?.recipient}.`
                            : `Gmail accepted your ${sent?.isReply ? 'reply' : 'message'} to ${sent?.recipient}. Delivery is up to the recipient's mail server.`}
                    </p>
                </div>
            </div>
            {isDemo && <p className="text-ink-muted mt-6 text-[11px]">Demo mode · No email was sent.</p>}
            <DialogPrimitive.Close className="bg-brand focus-visible:ring-ring mt-6 h-9 w-full rounded-[9px] text-xs font-semibold text-white outline-none focus-visible:ring-2 focus-visible:ring-offset-2">
                Done
            </DialogPrimitive.Close>
        </Shell>
    );
}

/** Explains what upgrading an account's Gmail permission allows, then leaves for Google's own consent screen. */
export function UpgradePermissionsDialog({ account, onClose }: { account: MailAccount | null; onClose: () => void }) {
    const mailbox = useMailbox();
    return (
        <Shell open={!!account} onOpenChange={(o) => !o && onClose()} className="p-6 sm:w-[420px]" label="Upgrade Gmail permissions">
            <DialogPrimitive.Title className="text-ink text-[17px] font-semibold">Upgrade Gmail permissions</DialogPrimitive.Title>
            <p className="text-ink-muted mt-2 text-xs leading-5">
                {account?.email} can be read here, but not changed. With the upgrade, this app can{' '}
                <strong className="text-ink">read, send and organize</strong> its mail: mark as read, star, archive, label, move to Trash or Spam,
                save drafts and send messages you write.
            </p>
            <ul className="text-ink-muted mt-3 list-disc space-y-1 pl-4 text-[11px]">
                <li>It never deletes mail permanently; Trash empties itself after 30 days in Gmail.</li>
                <li>Nothing changes unless you act. You confirm every message before it is sent.</li>
                <li>Google shows the request on its own page. Keep the Gmail box checked to grant it.</li>
                <li>If you cancel, the account keeps working read-only.</li>
            </ul>
            <div className="mt-6 flex justify-end gap-2">
                <DialogPrimitive.Close className="text-ink-muted rounded-[9px] px-3 py-2 text-xs">Not now</DialogPrimitive.Close>
                <button
                    type="button"
                    onClick={() => account && mailbox.upgradeAccount?.(account.id)}
                    className="bg-brand focus-visible:ring-ring rounded-[9px] px-4 py-2 text-xs font-semibold text-white outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
                >
                    Continue with Google
                </button>
            </div>
        </Shell>
    );
}

const SHORTCUTS: [string, string][] = [
    ['Ctrl/⌘ + K  or  /', 'Search mail'],
    ['C', 'Compose a new message'],
    ['Ctrl/⌘ + Enter', 'Send (in the composer)'],
    ['Esc', 'Close dialog or composer'],
    ['← →', 'Move between inbox tabs'],
    ['↑ ↓', 'Move between accounts in the switcher'],
];

export function HelpDialog() {
    const ui = useMailUi();
    return (
        <Shell open={ui.helpOpen} onOpenChange={ui.setHelpOpen} className="p-7 sm:w-[420px]">
            <CloseButton label="Close help" />
            <DialogPrimitive.Title className="text-ink text-lg font-semibold">Keyboard shortcuts</DialogPrimitive.Title>
            <dl className="mt-5 grid grid-cols-[auto_1fr] gap-x-6 gap-y-3 text-xs">
                {SHORTCUTS.map(([keys, what]) => (
                    <div key={keys} className="contents">
                        <dt>
                            <kbd className="bg-kbd text-ink rounded-[6px] px-2 py-1 font-sans text-[11px]">{keys}</kbd>
                        </dt>
                        <dd className="text-ink-muted self-center">{what}</dd>
                    </div>
                ))}
            </dl>
        </Shell>
    );
}

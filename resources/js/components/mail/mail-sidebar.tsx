import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ACCOUNT_COLORS, ICON_STROKE } from '@/lib/mail/appearance';
import { useMailbox } from '@/lib/mail/context';
import { activeAccount, folderCounts } from '@/lib/mail/selectors';
import { cn } from '@/lib/utils';
import type { MailAccount, SystemFolder } from '@/types/mail';
import { router } from '@inertiajs/react';
import { AlertOctagon, File, Inbox, Mail, Mails, PenLine, Plus, Send, Star, Tag, Trash2, type LucideIcon } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { STATUS_TEXT } from './account-avatar';
import { useMailUi } from './mail-ui';
import { DemoNotice } from './states';

/** Snoozed is intentionally absent: the Gmail API exposes no reliable snooze support. */
export const FOLDERS: { id: SystemFolder; label: string; icon: LucideIcon }[] = [
    { id: 'inbox', label: 'Inbox', icon: Inbox },
    { id: 'starred', label: 'Starred', icon: Star },
    { id: 'sent', label: 'Sent', icon: Send },
    { id: 'drafts', label: 'Drafts', icon: File },
    { id: 'all', label: 'All Mail', icon: Mails },
    { id: 'spam', label: 'Spam', icon: AlertOctagon },
    { id: 'trash', label: 'Trash', icon: Trash2 },
];

/** Figma "Mail navigation" (node 4:5), minus Snoozed and the storage meter. */
export function MailSidebar() {
    const mailbox = useMailbox();
    const { state, setView } = mailbox;
    const ui = useMailUi();
    const account = activeAccount(state);
    const unified = state.view.accountId === null;
    const counts = folderCounts(state, state.view.accountId);
    const labels = account ? state.labels.filter((l) => l.accountId === account.id) : [];
    const [labelDialog, setLabelDialog] = useState(false);
    const onMailPage = typeof window !== 'undefined' && window.location.pathname === '/dashboard';

    const go = (patch: Parameters<typeof setView>[0]) => {
        setView({ query: '', ...patch });
        ui.setNavOpen(false);
        if (!onMailPage) router.visit('/dashboard');
    };

    const isActive = (folder: SystemFolder) => onMailPage && !state.view.labelId && !state.view.query && state.view.folder === folder;

    return (
        <div className="flex h-full flex-col pb-5">
            <div className="px-6 pt-[25px]">
                <p className="text-ink truncate text-base font-semibold">{unified ? 'All accounts' : account?.nickname}</p>
                <p className="text-ink-muted mt-[9px] truncate text-[11px]">
                    {unified ? `${state.accounts.length} connected inboxes` : account?.email}
                </p>
            </div>

            <button
                type="button"
                onClick={() => ui.openCompose()}
                disabled={state.accounts.length === 0}
                className="bg-brand focus-visible:ring-ring mx-5 mt-[22px] flex h-[49px] shrink-0 items-center gap-3 rounded-[13px] px-[19px] text-sm font-semibold text-white outline-none hover:brightness-105 focus-visible:ring-2 focus-visible:ring-offset-2 disabled:opacity-50"
            >
                <PenLine size={20} strokeWidth={ICON_STROKE} aria-hidden="true" />
                Compose
            </button>

            {account && account.status !== 'connected' && <AccountStatusNotice account={account} />}

            <nav aria-label="Folders" className="mt-[25px] px-3">
                <button
                    type="button"
                    onClick={() => go({ query: 'is:unread' })}
                    aria-current={state.view.query === 'is:unread' ? 'page' : undefined}
                    className="text-nav hover:bg-rail flex h-[39px] w-full items-center gap-3 rounded-[10px] px-3.5 text-[13px]"
                >
                    <Mail size={19} strokeWidth={ICON_STROKE} />
                    Unread
                </button>
                <ul className="flex flex-col gap-1">
                    {FOLDERS.map(({ id, label, icon: Icon }) => {
                        const active = isActive(id);
                        const count = id === 'inbox' ? counts.inbox : id === 'drafts' ? counts.drafts : id === 'spam' ? counts.spam : 0;
                        return (
                            <li key={id}>
                                <button
                                    type="button"
                                    onClick={() => go({ folder: id })}
                                    aria-current={active ? 'page' : undefined}
                                    className={cn(
                                        'focus-visible:ring-ring flex h-[39px] w-full items-center rounded-[10px] pr-4 pl-3.5 text-[13px] outline-none focus-visible:ring-2',
                                        active ? 'bg-brand-soft text-brand font-semibold' : 'text-nav hover:bg-rail font-medium',
                                    )}
                                >
                                    <Icon
                                        size={19}
                                        strokeWidth={ICON_STROKE}
                                        className={active ? 'text-brand' : 'text-nav-icon'}
                                        aria-hidden="true"
                                    />
                                    <span className="ml-[13px] flex-1 text-left">{label}</span>
                                    {count > 0 && (
                                        <span className={cn('text-[11px] font-semibold', active ? 'text-brand' : 'text-ink-muted')}>{count}</span>
                                    )}
                                </button>
                            </li>
                        );
                    })}
                </ul>
            </nav>

            <div className="mt-[40px] flex items-center justify-between pr-[26px] pl-[26px]">
                <p className="text-ink-muted text-[10px] font-semibold tracking-wide">LABELS</p>
                {account && mailbox.isDemo && (
                    <button
                        type="button"
                        onClick={() => setLabelDialog(true)}
                        aria-label={`Create label in ${account.nickname}`}
                        className="text-nav-icon hover:text-ink rounded-md p-0.5"
                    >
                        <Plus size={17} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    </button>
                )}
            </div>
            {unified ? (
                <p className="text-ink-muted px-[26px] pt-3 text-[11px] leading-4">
                    Labels belong to one account. Pick an account to see its labels.
                </p>
            ) : (
                <ul className="mt-2.5 flex flex-col gap-[5px] px-3.5">
                    {labels.map((l) => {
                        const active = onMailPage && state.view.labelId === l.id;
                        return (
                            <li key={l.id}>
                                <button
                                    type="button"
                                    onClick={() => go({ labelId: l.id })}
                                    aria-current={active ? 'page' : undefined}
                                    className={cn(
                                        'focus-visible:ring-ring flex h-[34px] w-full items-center gap-3.5 rounded-[8px] px-3.5 text-left text-xs outline-none focus-visible:ring-2',
                                        active ? 'bg-brand-soft text-brand font-semibold' : 'text-ink-muted hover:bg-rail',
                                    )}
                                >
                                    <Tag size={17} strokeWidth={ICON_STROKE} className={ACCOUNT_COLORS[l.color].fg} aria-hidden="true" />
                                    <span className="truncate">{l.name}</span>
                                </button>
                            </li>
                        );
                    })}
                    {labels.length === 0 && <li className="text-ink-muted px-3.5 py-2 text-[11px]">No labels yet.</li>}
                </ul>
            )}

            {mailbox.isDemo && <DemoNotice className="mt-auto px-[26px] pt-6">Demo mode · sample data, nothing synced</DemoNotice>}

            {account && <CreateLabelDialog open={labelDialog} onOpenChange={setLabelDialog} account={account} />}
        </div>
    );
}

export function AccountStatusNotice({ account }: { account: MailAccount }) {
    const { reconnectAccount, isDemo } = useMailbox();
    const tone = account.status === 'error' ? 'bg-danger-soft' : account.status === 'reauth_required' ? 'bg-warning-soft' : 'bg-muted';
    return (
        <div role="status" className={cn('mx-5 mt-4 rounded-[12px] px-3.5 py-3 text-[11px] leading-4', tone)}>
            <p className="text-ink font-semibold">{STATUS_TEXT[account.status]}</p>
            <p className="text-ink-muted mt-0.5">
                {account.statusMessage ??
                    (account.status === 'disconnected' ? 'Cached mail was removed from this app. Your Gmail mailbox is untouched.' : '')}
            </p>
            {account.status !== 'error' && (
                <button type="button" onClick={() => reconnectAccount(account.id)} className="text-brand mt-2 font-semibold hover:underline">
                    Reconnect{isDemo ? ' (demo)' : ''}
                </button>
            )}
        </div>
    );
}

function CreateLabelDialog({ open, onOpenChange, account }: { open: boolean; onOpenChange: (o: boolean) => void; account: MailAccount }) {
    const { createLabel } = useMailbox();
    const [name, setName] = useState('');
    const [error, setError] = useState<string | null>(null);

    const submit = (e: FormEvent) => {
        e.preventDefault();
        try {
            createLabel(account.id, name);
            setName('');
            setError(null);
            onOpenChange(false);
        } catch (err) {
            setError((err as Error).message);
        }
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-sm rounded-[18px]">
                <DialogHeader>
                    <DialogTitle>New label</DialogTitle>
                    <DialogDescription>Created in {account.nickname} only. Other accounts keep their own labels.</DialogDescription>
                </DialogHeader>
                <form onSubmit={submit} className="grid gap-3">
                    <Input
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="Label name"
                        aria-label="Label name"
                        autoFocus
                        aria-invalid={!!error}
                    />
                    {error && <p className="text-danger text-xs">{error}</p>}
                    <DialogFooter>
                        <Button type="submit">Create</Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ACCOUNT_COLORS, ACCOUNT_ICONS, ICON_STROKE } from '@/lib/mail/appearance';
import { useMailbox } from '@/lib/mail/context';
import { formatSyncTime } from '@/lib/mail/format';
import { filterAccounts, sendBlockReason } from '@/lib/mail/selectors';
import { cn } from '@/lib/utils';
import type { AccountColor, AccountIcon, MailAccount } from '@/types/mail';
import { router } from '@inertiajs/react';
import { ArrowDown, ArrowUp, Check, ChevronDown, Plus, Search } from 'lucide-react';
import { useState } from 'react';
import { AccountAvatar, HEALTH_TEXT, STATUS_TEXT } from './account-avatar';
import { ConnectionNotice } from './connection-notice';
import { UpgradePermissionsDialog } from './mail-dialogs';
import { useMailUi } from './mail-ui';
import { DemoNotice } from './states';

type Confirm = { kind: 'disconnect' | 'remove' | 'cache'; account: MailAccount } | null;

/** Designed in the Figma visual language (no Figma frame exists for account management). */
export function AccountManager() {
    const mailbox = useMailbox();
    const { state, isDemo } = mailbox;
    const ui = useMailUi();
    const [term, setTerm] = useState('');
    const [expanded, setExpanded] = useState<string | null>(null);
    const [confirm, setConfirm] = useState<Confirm>(null);
    const [upgrade, setUpgrade] = useState<MailAccount | null>(null);
    const accounts = filterAccounts(state.accounts, term);

    return (
        <div className="space-y-6">
            <ConnectionNotice />
            {state.remote?.notice && (
                <p role={state.remote.notice.kind === 'error' ? 'alert' : 'status'} className="text-sm">
                    {state.remote.notice.text}
                </p>
            )}
            <div className="flex flex-wrap items-center gap-3">
                <p className="text-ink-muted flex-1 text-sm">
                    {state.accounts.length} account{state.accounts.length === 1 ? '' : 's'} in your list. Each keeps its own credentials, mail and
                    labels.
                </p>
                <Button onClick={() => ui.setAddAccountOpen(true)}>
                    <Plus size={16} aria-hidden="true" />
                    Add account
                </Button>
            </div>

            {state.accounts.length > 5 && (
                <label className="bg-field flex h-10 items-center gap-2 rounded-[10px] px-3">
                    <Search size={16} strokeWidth={ICON_STROKE} className="text-nav-icon" aria-hidden="true" />
                    <input
                        value={term}
                        onChange={(e) => setTerm(e.target.value)}
                        placeholder="Find an account"
                        aria-label="Find an account"
                        className="min-w-0 flex-1 bg-transparent text-sm outline-none"
                    />
                </label>
            )}

            <ul className="border-line divide-line divide-y overflow-hidden rounded-[16px] border" aria-label="Connected accounts">
                {accounts.map((a) => {
                    const index = state.accounts.indexOf(a);
                    const open = expanded === a.id;
                    return (
                        <li key={a.id} data-account-id={a.id} className="bg-surface">
                            <div className="flex flex-wrap items-center gap-3 px-4 py-3.5 sm:flex-nowrap">
                                <AccountAvatar account={a} size="lg" showStatus />
                                <div className="min-w-0 flex-1">
                                    <p className="text-ink flex items-center gap-2 text-sm font-semibold">
                                        <span className="truncate">{a.nickname}</span>
                                        {a.isDefault && (
                                            <span className="bg-brand-soft text-brand rounded px-1.5 py-0.5 text-[10px] font-medium">Default</span>
                                        )}
                                    </p>
                                    <p className="text-ink-muted truncate text-xs">{a.email} · Gmail</p>
                                    <p className={cn('mt-0.5 text-[11px]', a.status === 'connected' ? 'text-ink-muted' : 'text-warning')}>
                                        {isDemo
                                            ? `${STATUS_TEXT[a.status]} · ${a.unreadCount} unread · Demo, not synced`
                                            : a.status === 'connected' && !a.lastSyncedAt
                                              ? 'Connected · Mailbox not synchronized yet'
                                              : `${STATUS_TEXT[a.status]} · ${a.unreadCount} unread · ${formatSyncTime(a.lastSyncedAt)}`}
                                    </p>
                                    {sendBlockReason(a) === 'upgrade' && (
                                        <p className="text-warning mt-0.5 text-[11px]">Read-only Gmail access · upgrade to send and organize mail</p>
                                    )}
                                </div>
                                <div className="flex items-center gap-1">
                                    {sendBlockReason(a) === 'upgrade' && (
                                        <Button size="sm" className="mr-1" onClick={() => setUpgrade(a)}>
                                            Upgrade permissions
                                        </Button>
                                    )}
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        aria-label={`Move ${a.nickname} up`}
                                        disabled={index === 0}
                                        onClick={() => mailbox.moveAccount(a.id, -1)}
                                    >
                                        <ArrowUp size={16} aria-hidden="true" />
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        aria-label={`Move ${a.nickname} down`}
                                        disabled={index === state.accounts.length - 1}
                                        onClick={() => mailbox.moveAccount(a.id, 1)}
                                    >
                                        <ArrowDown size={16} aria-hidden="true" />
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        aria-expanded={open}
                                        aria-controls={`acc-${a.id}`}
                                        onClick={() => setExpanded(open ? null : a.id)}
                                    >
                                        Edit
                                        <ChevronDown size={14} className={cn('transition-transform', open && 'rotate-180')} aria-hidden="true" />
                                    </Button>
                                </div>
                            </div>
                            {open && <AccountEditor id={`acc-${a.id}`} account={a} onConfirm={setConfirm} />}
                        </li>
                    );
                })}
                {accounts.length === 0 && (
                    <li className="text-ink-muted px-4 py-8 text-center text-sm">
                        {term ? `No account matches “${term}”.` : 'No accounts connected yet.'}
                    </li>
                )}
            </ul>

            {isDemo && (
                <div className="bg-field-soft space-y-2 rounded-[12px] p-4">
                    <DemoNotice className="text-[11px]">
                        Scalability check: reload the demo with simulated accounts (test scenarios, not limits).
                    </DemoNotice>
                    <div className="flex flex-wrap gap-2">
                        {[0, 1, 5, 10, 25, 50].map((n) => (
                            <a
                                key={n}
                                href={`/dashboard?demo_accounts=${n}`}
                                className="bg-surface text-ink hover:text-brand rounded-full px-3 py-1 text-xs"
                            >
                                {n} accounts
                            </a>
                        ))}
                        <a href="/dashboard" className="bg-surface text-ink hover:text-brand rounded-full px-3 py-1 text-xs">
                            Default demo
                        </a>
                    </div>
                </div>
            )}

            <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />
            <UpgradePermissionsDialog account={upgrade} onClose={() => setUpgrade(null)} />
        </div>
    );
}

function AccountEditor({ id, account: a, onConfirm }: { id: string; account: MailAccount; onConfirm: (c: Confirm) => void }) {
    const mailbox = useMailbox();
    const [nickname, setNickname] = useState(a.nickname);
    const [error, setError] = useState<string | null>(null);
    const [upgrade, setUpgrade] = useState<MailAccount | null>(null);
    const health = mailbox.state.remote?.background?.accounts.find((row) => row.id === a.id);

    const saveNickname = () => {
        try {
            mailbox.updateAccount(a.id, { nickname });
            setError(null);
        } catch (e) {
            setError((e as Error).message);
        }
    };

    return (
        <div id={id} className="bg-field-soft grid gap-5 px-4 py-5 sm:px-[70px]">
            <div className="grid gap-1.5">
                <label htmlFor={`${id}-nick`} className="text-ink text-xs font-medium">
                    Nickname
                </label>
                <div className="flex gap-2">
                    <Input
                        id={`${id}-nick`}
                        value={nickname}
                        maxLength={60}
                        onKeyDown={(event) => {
                            if (event.key === 'Enter' && nickname.trim()) saveNickname();
                        }}
                        onChange={(e) => setNickname(e.target.value)}
                        className="bg-surface max-w-xs"
                        aria-invalid={!!error}
                    />
                    <Button variant="secondary" onClick={saveNickname} disabled={!nickname.trim() || nickname.trim() === a.nickname}>
                        Save
                    </Button>
                </div>
                {error && <p className="text-danger text-xs">{error}</p>}
            </div>

            <fieldset>
                <legend className="text-ink text-xs font-medium">Color</legend>
                <div className="mt-2 flex flex-wrap gap-2">
                    {(Object.keys(ACCOUNT_COLORS) as AccountColor[]).map((c) => (
                        <button
                            key={c}
                            type="button"
                            onClick={() => mailbox.updateAccount(a.id, { color: c })}
                            aria-label={ACCOUNT_COLORS[c].label}
                            aria-pressed={a.color === c}
                            className={cn(
                                'flex size-8 items-center justify-center rounded-full ring-offset-2 outline-none focus-visible:ring-2',
                                ACCOUNT_COLORS[c].solid,
                                a.color === c && 'ring-ink ring-2',
                            )}
                        >
                            {a.color === c && <Check size={14} className="text-white" aria-hidden="true" />}
                        </button>
                    ))}
                </div>
            </fieldset>

            <fieldset>
                <legend className="text-ink text-xs font-medium">Icon</legend>
                <div className="mt-2 flex flex-wrap gap-2">
                    {(Object.keys(ACCOUNT_ICONS) as AccountIcon[]).map((icon) => {
                        const { Icon, label } = ACCOUNT_ICONS[icon];
                        return (
                            <button
                                key={icon}
                                type="button"
                                onClick={() => mailbox.updateAccount(a.id, { icon })}
                                aria-label={label}
                                aria-pressed={a.icon === icon}
                                className={cn(
                                    'flex size-9 items-center justify-center rounded-[10px] outline-none focus-visible:ring-2',
                                    ACCOUNT_COLORS[a.color].fg,
                                    a.icon === icon ? cn(ACCOUNT_COLORS[a.color].tint, 'ring-brand ring-1') : 'bg-surface',
                                )}
                            >
                                <Icon size={18} strokeWidth={ICON_STROKE} aria-hidden="true" />
                            </button>
                        );
                    })}
                </div>
            </fieldset>

            <section aria-label={`Connection diagnostics for ${a.nickname}`} className="text-ink-muted space-y-1 text-xs">
                <p>
                    {a.status === 'disconnected' || a.status === 'reauth_required'
                        ? STATUS_TEXT[a.status]
                        : health
                          ? HEALTH_TEXT[health.health]
                          : STATUS_TEXT[a.status]}{' '}
                    · {formatSyncTime(health?.lastSyncedAt ?? a.lastSyncedAt)}
                </p>
                <p>
                    {sendBlockReason(a) === 'reconnect'
                        ? 'Reconnect this same account to restore access.'
                        : a.canModify === false
                          ? 'Read-only Gmail access. Upgrade permissions to send or organize mail.'
                          : 'Gmail access uses your connected Google account.'}
                </p>
                {(health?.error || a.statusMessage) && <p role="status">{health?.error || a.statusMessage}</p>}
                <p>Reconnect renews access to this same Google account. Disconnect and removal affect only this app.</p>
            </section>
            <div className="flex flex-wrap gap-2">
                {!mailbox.isDemo && (
                    <Button variant="outline" onClick={() => onConfirm({ kind: 'cache', account: a })}>
                        Clear local cache
                    </Button>
                )}
                <Button
                    variant="secondary"
                    disabled={a.isDefault || sendBlockReason(a) === 'reconnect'}
                    onClick={() => mailbox.setDefaultAccount(a.id)}
                >
                    {a.isDefault ? 'Default sending account' : 'Make default'}
                </Button>
                {sendBlockReason(a) === 'upgrade' && <Button onClick={() => setUpgrade(a)}>Upgrade permissions</Button>}
                {a.status === 'disconnected' || a.status === 'reauth_required' ? (
                    <Button onClick={() => mailbox.reconnectAccount(a.id)}>Reconnect{mailbox.isDemo ? ' (demo)' : ''}</Button>
                ) : (
                    <Button variant="outline" onClick={() => onConfirm({ kind: 'disconnect', account: a })}>
                        Disconnect
                    </Button>
                )}
                <Button variant="ghost" className="text-danger hover:text-danger" onClick={() => onConfirm({ kind: 'remove', account: a })}>
                    Remove from app
                </Button>
            </div>
            <UpgradePermissionsDialog account={upgrade} onClose={() => setUpgrade(null)} />
        </div>
    );
}

function ConfirmDialog({ confirm, onClose }: { confirm: Confirm; onClose: () => void }) {
    const mailbox = useMailbox();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const a = confirm?.account;
    const disconnect = confirm?.kind === 'disconnect';
    const cache = confirm?.kind === 'cache';

    return (
        <Dialog
            open={!!confirm}
            onOpenChange={(o) => {
                if (!o && !busy) {
                    setError(null);
                    onClose();
                }
            }}
        >
            <DialogContent className="max-w-md rounded-[18px]">
                {a && (
                    <>
                        <DialogHeader>
                            <DialogTitle>
                                {cache ? `Clear local cache for ${a.nickname}?` : disconnect ? `Disconnect ${a.nickname}?` : `Remove ${a.nickname}?`}
                            </DialogTitle>
                            <DialogDescription>
                                {cache
                                    ? 'Removes downloaded messages, bodies and saved inbox results from this app. Credentials, settings, drafts and synchronization history are kept. Mail loads again when you next open an inbox. The page reloads after cleanup.'
                                    : disconnect
                                      ? 'Email Dashboard deletes its stored Google access for this account and any cached messages. The account stays in your list with its nickname, colour and signature, so you can reconnect later.'
                                      : 'Removes the account, its settings, its stored Google access and any cached messages from Email Dashboard.'}
                            </DialogDescription>
                        </DialogHeader>
                        <p className="text-ink-muted text-xs">{a.email}</p>
                        {error && (
                            <p role="alert" className="text-danger text-xs">
                                {error}
                            </p>
                        )}
                        <ul className="text-ink-muted list-disc space-y-1 pl-4 text-xs">
                            <li>Nothing is deleted from your Gmail mailbox.</li>
                            <li>
                                Google still lists Email Dashboard as having access until you remove it in your Google Account (Security → Your
                                connections to third-party apps &amp; services). This app does not revoke it for you, because that would also cut off
                                anyone else here who connected the same Google account.
                            </li>
                        </ul>
                        <DialogFooter className="gap-2">
                            <Button
                                variant="ghost"
                                disabled={busy}
                                onClick={() => {
                                    setError(null);
                                    onClose();
                                }}
                            >
                                Cancel
                            </Button>
                            <Button
                                variant="destructive"
                                disabled={busy}
                                onClick={() => {
                                    if (cache) {
                                        setBusy(true);
                                        setError(null);
                                        router.post(
                                            `/email-accounts/${a.id}/cache`,
                                            { confirm: true },
                                            {
                                                preserveScroll: true,
                                                onError: (errors) => setError(Object.values(errors)[0] ?? 'Cache cleanup failed. Try again.'),
                                                onSuccess: () => window.location.reload(),
                                                onFinish: () => setBusy(false),
                                            },
                                        );
                                        return;
                                    }
                                    if (disconnect) mailbox.disconnectAccount(a.id);
                                    else mailbox.removeAccount(a.id);
                                    onClose();
                                }}
                            >
                                {busy ? 'Clearing…' : cache ? 'Clear local cache' : disconnect ? 'Disconnect' : 'Remove'}
                            </Button>
                        </DialogFooter>
                    </>
                )}
            </DialogContent>
        </Dialog>
    );
}

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ICON_STROKE } from '@/lib/mail/appearance';
import {
    blankDraft,
    htmlToText,
    MAX_ATTACHMENT_BYTES,
    parseRecipient,
    sendWarnings,
    swapSignature,
    textToHtml,
    validateDraft,
} from '@/lib/mail/compose';
import { useMailbox } from '@/lib/mail/context';
import { activeAccount, canSendFrom, defaultAccount, sendBlockReason } from '@/lib/mail/selectors';
import type { Attachment, ComposeDraft, Contact, DraftStatus, MailAccount } from '@/types/mail';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { ArrowUpRight, Bold, Italic, Link2, List, ListOrdered, Loader2, Paperclip, RemoveFormatting, Underline, X } from 'lucide-react';
import { type ClipboardEvent, type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { AttachmentList } from './attachment-list';
import { UpgradePermissionsDialog } from './mail-dialogs';
import { useMailUi } from './mail-ui';

const AUTOSAVE_MS = 1500;

const TITLES = { new: 'New message', reply: 'Reply', replyAll: 'Reply all', forward: 'Forward' } as const;

/** Figma "Compose · Work" (node 4:1351) and "Reply to Olivia" (node 4:1847). */
export function ComposeModal() {
    const ui = useMailUi();
    const { state, isDemo } = useMailbox();
    const open = ui.draft !== null;

    // Real mode: a composer that was open when this tab reloaded opens again with its content.
    useEffect(() => {
        if (isDemo) return;
        const saved = sessionStorage.getItem(COMPOSE_STORAGE_KEY);
        if (!saved) return;
        try {
            const d = JSON.parse(saved) as ComposeDraft;
            if (typeof d?.id === 'string' && state.accounts.some((a) => a.id === d.fromAccountId)) ui.openCompose(d);
            else sessionStorage.removeItem(COMPOSE_STORAGE_KEY);
        } catch {
            sessionStorage.removeItem(COMPOSE_STORAGE_KEY);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Resolve 'new' once per opening so the sending account doesn't change under the user.
    const initial = useMemo<ComposeDraft | null>(() => {
        if (ui.draft === null) return null;
        if (ui.draft !== 'new') return ui.draft;
        const current = activeAccount(state);
        return blankDraft(canSendFrom(current) ? current : defaultAccount(state.accounts));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ui.draft]);

    return (
        <DialogPrimitive.Root open={open} onOpenChange={(o) => !o && ui.closeCompose()}>
            <DialogPrimitive.Portal>
                <DialogPrimitive.Overlay className="data-[state=open]:animate-in data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-[#29283d]/30" />
                <DialogPrimitive.Content
                    aria-describedby={undefined}
                    className="bg-surface fixed inset-0 z-50 flex flex-col overflow-hidden outline-none sm:inset-auto sm:top-1/2 sm:left-1/2 sm:h-[min(680px,calc(100dvh-2rem))] sm:w-[min(680px,calc(100vw-2rem))] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-[18px] sm:shadow-[var(--shadow-float)]"
                >
                    {initial && <ComposeForm key={initial.id} initial={initial} />}
                </DialogPrimitive.Content>
            </DialogPrimitive.Portal>
        </DialogPrimitive.Root>
    );
}

function hasContent(d: ComposeDraft, signatureOnly: string) {
    return (
        d.to.length + d.cc.length + d.bcc.length > 0 ||
        d.subject.trim() !== '' ||
        d.attachments.length > 0 ||
        d.bodyHtml.trim() !== signatureOnly.trim()
    );
}

/** Unsaved composer state survives a reload of this tab (sessionStorage is per tab and cleared with it). */
export const COMPOSE_STORAGE_KEY = 'mail.compose';

const newSubmissionId = () => `sub-${Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('')}`;

const STATUS_TEXT: Record<DraftStatus, string> = {
    idle: '',
    unsaved: 'Unsaved changes',
    saving: 'Saving…',
    saved: 'Saved to Gmail Drafts',
    failed: 'Save failed',
};

function ComposeForm({ initial }: { initial: ComposeDraft }) {
    const ui = useMailUi();
    const mailbox = useMailbox();
    const { state, saveDraft, discardDraft, send, isDemo } = mailbox;
    const [draft, setDraft] = useState(initial);
    const [showCc, setShowCc] = useState(initial.cc.length > 0 || initial.bcc.length > 0);
    const [status, setStatus] = useState<DraftStatus>('idle');
    const [sending, setSending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [confirming, setConfirming] = useState(false);
    const [uncertain, setUncertain] = useState(false);
    const [discardAsk, setDiscardAsk] = useState(false);
    const [pendingFrom, setPendingFrom] = useState<string | null>(null);
    const [upgrade, setUpgrade] = useState(false);
    const [uploading, setUploading] = useState<string[]>([]);
    const fileInput = useRef<HTMLInputElement>(null);
    const firstRender = useRef(true);
    const mounted = useRef(true);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);
    // Autosave bookkeeping: every edit gets a higher revision; one save runs at a time and the newest wins.
    const revision = useRef(initial.revision ?? 0);
    const saving = useRef<Promise<unknown> | null>(null);
    const queued = useRef(false);
    const latest = useRef(draft);
    const savedAccount = useRef<string | null>(initial.revision ? initial.fromAccountId : null);
    const submission = useRef(newSubmissionId());
    latest.current = draft;

    const from = state.accounts.find((a) => a.id === draft.fromAccountId);
    const originalAccountId = initial.mode !== 'new' ? initial.fromAccountId : null;
    const update = (patch: Partial<ComposeDraft>) => setDraft((d) => ({ ...d, ...patch }));

    const persist = async (): Promise<void> => {
        if (saving.current) {
            queued.current = true;
            return;
        }
        const d = latest.current;
        const rev = ++revision.current;
        if (mounted.current) setStatus('saving');
        const run = (async () => {
            try {
                // A draft that moved to another account is discarded where it was, never left behind.
                if (savedAccount.current && savedAccount.current !== d.fromAccountId) {
                    await discardDraft(d.id, savedAccount.current);
                    savedAccount.current = null;
                }
                const held = await saveDraft({ ...d, revision: rev });
                // Another tab saved a newer revision: continue after it so this tab's next save is not ignored.
                if (typeof held === 'number' && held > revision.current) revision.current = held;
                savedAccount.current = d.fromAccountId;
                if (mounted.current) {
                    if (!isDemo) sessionStorage.setItem(COMPOSE_STORAGE_KEY, JSON.stringify({ ...latest.current, revision: revision.current }));
                    setStatus(queued.current ? 'unsaved' : 'saved');
                }
            } catch {
                if (mounted.current) setStatus('failed');
            }
        })();
        saving.current = run;
        await run;
        saving.current = null;
        if (queued.current) {
            queued.current = false;
            await persist();
        }
    };

    // Autosave: debounced, only once there is something worth keeping, and only from an account that may save.
    useEffect(() => {
        if (firstRender.current) {
            firstRender.current = false;
            return;
        }
        if (!isDemo) sessionStorage.setItem(COMPOSE_STORAGE_KEY, JSON.stringify({ ...draft, revision: revision.current }));
        if (!hasContent(draft, initial.bodyHtml) || !from || !canSendFrom(from) || sending) return;
        setStatus('unsaved');
        const id = setTimeout(() => void persist(), AUTOSAVE_MS);
        return () => clearTimeout(id);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [draft]);

    const close = () => {
        if (hasContent(draft, initial.bodyHtml) && from && canSendFrom(from) && !sending && status !== 'saved') void persist();
        sessionStorage.removeItem(COMPOSE_STORAGE_KEY);
        ui.closeCompose();
    };

    const discard = async () => {
        setDiscardAsk(false);
        draft.attachments.forEach((a) => mailbox.removeUpload?.(a.id));
        sessionStorage.removeItem(COMPOSE_STORAGE_KEY);
        try {
            await saving.current;
            await discardDraft(draft.id, savedAccount.current ?? draft.fromAccountId);
            ui.closeCompose();
        } catch (e) {
            setError((e as Error).message || 'The draft could not be discarded. It is still in Drafts.');
        }
    };

    const review = () => {
        if (sending) return;
        const problem =
            validateDraft(draft) ??
            (from && sendBlockReason(from) === 'upgrade'
                ? `${from.nickname} has read-only Gmail access. Upgrade its permissions, or choose another account.`
                : !canSendFrom(from)
                  ? 'This account needs to be reconnected before it can send.'
                  : null);
        if (problem) {
            setError(problem);
            return;
        }
        setError(null);
        setConfirming(true);
    };

    const submit = async (fresh = false) => {
        if (sending) return;
        if (fresh) submission.current = newSubmissionId();
        setSending(true);
        setError(null);
        try {
            await saving.current; // the draft being sent is the latest one
            const result = await send(draft, submission.current);
            if (result === 'uncertain') {
                // Never re-sent automatically: Gmail may already have it.
                setUncertain(true);
                setConfirming(false);
                setError(
                    'Gmail did not confirm whether it accepted this message. Check Sent before sending again; "Check again" never sends a second copy.',
                );
                setSending(false);
                return;
            }
            sessionStorage.removeItem(COMPOSE_STORAGE_KEY);
            ui.closeCompose();
            ui.setSent({
                recipient: draft.to[0]?.name || draft.to[0]?.email || 'your recipients',
                isReply: draft.mode === 'reply' || draft.mode === 'replyAll',
            });
        } catch (e) {
            setConfirming(false);
            setError((e as Error).message || 'The message could not be sent. It is still in Drafts.');
            setSending(false);
        }
    };

    const changeFrom = (id: string) => {
        if (originalAccountId && id !== originalAccountId && id !== draft.fromAccountId) {
            setPendingFrom(id); // replies leave the conversation when sent from another account: ask first
            return;
        }
        applyFrom(id);
    };
    const applyFrom = (id: string) => {
        const next = state.accounts.find((a) => a.id === id);
        setPendingFrom(null);
        update({ fromAccountId: id, bodyHtml: swapSignature(latest.current.bodyHtml, from, next) });
    };

    const addFiles = async (files: FileList | null) => {
        if (!files?.length) return;
        const list = [...files];
        const total = [...draft.attachments, ...list].reduce((n, a) => n + a.size, 0);
        if (total > MAX_ATTACHMENT_BYTES) {
            setError("Attachments exceed Gmail's 25 MB limit. Remove some files or share them as links.");
            return;
        }
        setError(null);
        if (!mailbox.uploadAttachment) {
            // Demo: metadata only, nothing leaves the browser.
            const added: Attachment[] = list.map((f, i) => ({
                id: `${Date.now()}-${i}`,
                filename: f.name,
                mimeType: f.type || 'application/octet-stream',
                size: f.size,
            }));
            update({ attachments: [...draft.attachments, ...added] });
            return;
        }
        for (const file of list) {
            setUploading((u) => [...u, file.name]);
            try {
                const uploaded = await mailbox.uploadAttachment(file);
                setDraft((d) => ({ ...d, attachments: [...d.attachments, uploaded] }));
            } catch (e) {
                setError(`${file.name}: ${(e as Error).message}`);
            } finally {
                setUploading((u) => u.filter((n, i) => i !== u.indexOf(file.name)));
            }
        }
    };

    const removeAttachment = (id: string) => {
        mailbox.removeUpload?.(id);
        update({ attachments: draft.attachments.filter((a) => a.id !== id) });
    };

    const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            if (confirming) void submit();
            else review();
        }
    };

    const warnings = confirming ? sendWarnings(draft) : [];
    const recipients = [...draft.to, ...draft.cc, ...draft.bcc];

    return (
        <form
            className="relative flex min-h-0 flex-1 flex-col"
            onKeyDown={onKeyDown}
            onSubmit={(e) => {
                e.preventDefault();
                review();
            }}
        >
            <div className="bg-compose-head flex h-[60px] shrink-0 items-center justify-between pr-2 pl-[26px]">
                <DialogPrimitive.Title className="text-ink text-base font-semibold">
                    {initial.mode === 'reply' && initial.to[0]
                        ? `Reply to ${initial.to[0].name.split(' ')[0] || initial.to[0].email}`
                        : TITLES[initial.mode]}
                </DialogPrimitive.Title>
                <button
                    type="button"
                    onClick={close}
                    aria-label="Close and keep draft"
                    className="text-ink-muted hover:text-ink focus-visible:ring-ring flex h-11 w-12 items-center justify-center rounded-[8px] outline-none focus-visible:ring-2"
                >
                    <X size={20} strokeWidth={ICON_STROKE} aria-hidden="true" />
                </button>
            </div>

            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
                <Row label="From" htmlFor="compose-from">
                    <FromSelect value={draft.fromAccountId} accounts={state.accounts} onChange={changeFrom} />
                </Row>
                {pendingFrom && (
                    <div
                        role="alertdialog"
                        aria-label="Change sending account"
                        className="bg-warning-soft text-ink mx-[26px] -mt-1 mb-2 rounded-[8px] px-3 py-2 text-[11px]"
                    >
                        Send from {state.accounts.find((a) => a.id === pendingFrom)?.email} instead of the account that received this conversation?
                        The reply will start a new conversation for you.
                        <span className="mt-1.5 flex gap-3">
                            <button type="button" onClick={() => applyFrom(pendingFrom)} className="text-brand font-semibold">
                                Change account
                            </button>
                            <button type="button" onClick={() => setPendingFrom(null)} className="text-ink-muted">
                                Keep {state.accounts.find((a) => a.id === draft.fromAccountId)?.nickname}
                            </button>
                        </span>
                    </div>
                )}
                {originalAccountId && draft.fromAccountId !== originalAccountId && !pendingFrom && (
                    <p className="text-warning mx-[26px] -mt-1 mb-2 text-[11px]">
                        You're sending from a different account than the one that received this conversation.
                    </p>
                )}
                {from && !canSendFrom(from) && (
                    <div className="text-danger mx-[26px] -mt-1 mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
                        <p className="min-w-0 flex-1">
                            {sendBlockReason(from) === 'upgrade'
                                ? `${from.nickname} has read-only Gmail access. Upgrade its permissions or choose another account.`
                                : `${from.nickname} needs to be reconnected before it can send. Choose another account or reconnect.`}
                        </p>
                        {sendBlockReason(from) === 'upgrade' && mailbox.upgradeAccount && (
                            <button
                                type="button"
                                onClick={() => setUpgrade(true)}
                                className="bg-brand hover:bg-brand/90 rounded-[8px] px-3 py-1.5 text-[11px] font-semibold text-white"
                            >
                                Upgrade permissions
                            </button>
                        )}
                    </div>
                )}
                <UpgradePermissionsDialog account={upgrade ? (from ?? null) : null} onClose={() => setUpgrade(false)} />

                <Row
                    label="To"
                    htmlFor="compose-to"
                    trailing={
                        !showCc && (
                            <button type="button" onClick={() => setShowCc(true)} className="text-ink-muted hover:text-ink shrink-0 text-[11px]">
                                Cc&nbsp;&nbsp;&nbsp;Bcc
                            </button>
                        )
                    }
                >
                    <RecipientInput
                        id="compose-to"
                        value={draft.to}
                        onChange={(to) => update({ to })}
                        autoFocus={initial.mode === 'new' || initial.mode === 'forward'}
                    />
                </Row>
                {showCc && (
                    <>
                        <Row label="Cc" htmlFor="compose-cc">
                            <RecipientInput id="compose-cc" value={draft.cc} onChange={(cc) => update({ cc })} />
                        </Row>
                        <Row label="Bcc" htmlFor="compose-bcc">
                            <RecipientInput id="compose-bcc" value={draft.bcc} onChange={(bcc) => update({ bcc })} />
                        </Row>
                    </>
                )}
                <Row label="Subject" htmlFor="compose-subject">
                    <input
                        id="compose-subject"
                        value={draft.subject}
                        onChange={(e) => update({ subject: e.target.value })}
                        className="text-ink h-8 w-full bg-transparent pl-3 text-[13px] font-medium outline-none"
                    />
                </Row>

                <Editor draft={draft} onChange={update} autoFocus={initial.mode === 'reply' || initial.mode === 'replyAll'} />

                <AttachmentList attachments={draft.attachments} onRemove={removeAttachment} className="mx-[25px] mb-3" />
                {uploading.length > 0 && (
                    <p role="status" className="text-ink-muted mx-[26px] mb-3 flex items-center gap-2 text-[11px]">
                        <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                        Uploading {uploading.join(', ')}…
                    </p>
                )}
            </div>

            <div className="flex shrink-0 items-center justify-end gap-3 px-[26px] pb-2 text-[10px]">
                <span className={status === 'failed' ? 'text-danger' : 'text-ink-muted'} aria-live="polite">
                    {isDemo ? (status === 'saved' ? 'Draft saved in this tab (demo)' : status === 'saving' ? 'Saving…' : '') : STATUS_TEXT[status]}
                </span>
            </div>

            {error && (
                <div role="alert" className="bg-danger-soft text-danger mx-[26px] mb-2 rounded-[8px] px-3 py-2 text-xs">
                    {error}
                    {uncertain && (
                        <span className="mt-1.5 flex flex-wrap gap-3 text-[11px]">
                            <button type="button" onClick={() => void submit()} className="font-semibold underline">
                                Check again
                            </button>
                            <button type="button" onClick={() => void submit(true)} className="underline">
                                It is not in Sent: send as a new message
                            </button>
                        </span>
                    )}
                </div>
            )}

            {discardAsk && (
                <div role="alertdialog" aria-label="Discard draft" className="bg-field-soft text-ink mx-[26px] mb-2 rounded-[8px] px-3 py-2 text-xs">
                    Discard this draft?{!isDemo && ' It is removed from Gmail Drafts as well.'}
                    <span className="mt-1.5 flex gap-3 text-[11px]">
                        <button type="button" onClick={() => void discard()} className="text-danger font-semibold">
                            Discard
                        </button>
                        <button type="button" onClick={() => setDiscardAsk(false)} className="text-ink-muted">
                            Keep editing
                        </button>
                    </span>
                </div>
            )}

            <div className="border-line flex min-h-[63px] shrink-0 flex-wrap items-center gap-x-5 gap-y-2 border-t px-[26px] py-3">
                <button
                    type="submit"
                    disabled={sending || uploading.length > 0}
                    className="bg-brand focus-visible:ring-ring flex h-[35px] w-[116px] items-center justify-between rounded-[10px] px-[22px] text-xs font-semibold text-white outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:opacity-70"
                >
                    {sending ? 'Sending…' : 'Send'}
                    {sending ? (
                        <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                    ) : (
                        <ArrowUpRight size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    )}
                </button>
                <button
                    type="button"
                    onClick={() => fileInput.current?.click()}
                    className="text-ink-muted hover:text-ink flex items-center gap-1.5 text-[11px] font-medium"
                >
                    <Paperclip size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    Attach files
                </button>
                <input
                    ref={fileInput}
                    type="file"
                    multiple
                    hidden
                    onChange={(e) => (void addFiles(e.target.files), (e.target.value = ''))}
                    aria-label="Attach files"
                />
                <span className="text-ink-muted max-w-full truncate text-[10px]">
                    {isDemo ? 'Demo: sending is simulated' : from ? `Sending as ${from.email}` : 'Choose a sending account'}
                </span>
                <button
                    type="button"
                    onClick={() => setDiscardAsk(true)}
                    className="text-ink-muted hover:text-danger ml-auto rounded-[8px] px-2 py-2 text-[11px]"
                >
                    Discard draft
                </button>
            </div>

            {confirming && (
                <div className="bg-surface/95 absolute inset-0 z-10 flex items-end justify-center p-4 sm:items-center">
                    <div
                        role="alertdialog"
                        aria-labelledby="send-confirm-title"
                        className="bg-surface border-line w-full max-w-[440px] rounded-[14px] border p-5 shadow-[var(--shadow-float)]"
                    >
                        <h2 id="send-confirm-title" className="text-ink text-sm font-semibold">
                            Send this message?
                        </h2>
                        <dl className="text-ink mt-3 grid grid-cols-[88px_1fr] gap-x-3 gap-y-1.5 text-xs">
                            <dt className="text-ink-muted">From</dt>
                            <dd className="truncate font-medium">{from ? `${from.nickname} · ${from.email}` : '—'}</dd>
                            <dt className="text-ink-muted">Recipients</dt>
                            <dd className="break-words">
                                {recipients.length} ·{' '}
                                {recipients
                                    .slice(0, 3)
                                    .map((c) => c.email)
                                    .join(', ')}
                                {recipients.length > 3 ? ` and ${recipients.length - 3} more` : ''}
                                {draft.bcc.length > 0 && ` (${draft.bcc.length} Bcc)`}
                            </dd>
                            <dt className="text-ink-muted">Subject</dt>
                            <dd className="truncate">{draft.subject.trim() || '(no subject)'}</dd>
                            <dt className="text-ink-muted">Attachments</dt>
                            <dd>{draft.attachments.length}</dd>
                        </dl>
                        {warnings.length > 0 && (
                            <ul className="text-warning mt-3 list-disc space-y-1 pl-4 text-[11px]">
                                {warnings.map((w) => (
                                    <li key={w}>{w}</li>
                                ))}
                            </ul>
                        )}
                        <div className="mt-4 flex justify-end gap-2">
                            <button
                                type="button"
                                onClick={() => setConfirming(false)}
                                disabled={sending}
                                className="text-ink-muted rounded-[9px] px-3 py-2 text-xs"
                            >
                                Back to editing
                            </button>
                            <button
                                type="button"
                                autoFocus
                                onClick={() => void submit()}
                                disabled={sending}
                                className="bg-brand focus-visible:ring-ring flex items-center gap-2 rounded-[9px] px-4 py-2 text-xs font-semibold text-white outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:opacity-70"
                            >
                                {sending && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
                                {sending ? 'Sending…' : 'Send now'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </form>
    );
}

function Row({ label, htmlFor, children, trailing }: { label: string; htmlFor: string; children: React.ReactNode; trailing?: React.ReactNode }) {
    return (
        <div className="border-line mx-[26px] flex min-h-[57px] items-center gap-3 border-b py-3">
            <label htmlFor={htmlFor} className="text-ink-muted w-12 shrink-0 text-xs">
                {label}
            </label>
            <div className="min-w-0 flex-1">{children}</div>
            {trailing}
        </div>
    );
}

function FromSelect({ value, accounts, onChange }: { value: string; accounts: MailAccount[]; onChange: (id: string) => void }) {
    return (
        <Select value={value} onValueChange={onChange}>
            <SelectTrigger
                id="compose-from"
                aria-label="Sending account"
                className="bg-field-soft text-chip-brand-ink h-8 w-full max-w-[480px] rounded-[8px] border-0 text-[11px] font-medium shadow-none"
            >
                <SelectValue placeholder="Choose an account" />
            </SelectTrigger>
            <SelectContent>
                {accounts.map((a) => (
                    <SelectItem key={a.id} value={a.id} disabled={!canSendFrom(a)} className="text-xs">
                        {a.nickname}&nbsp;&nbsp;·&nbsp;&nbsp;{a.email}
                        {sendBlockReason(a) === 'reconnect' && ' — reconnect required'}
                        {sendBlockReason(a) === 'upgrade' && ' — read-only, upgrade to send'}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}

function RecipientInput({ id, value, onChange, autoFocus }: { id: string; value: Contact[]; onChange: (v: Contact[]) => void; autoFocus?: boolean }) {
    const [text, setText] = useState('');
    const [invalid, setInvalid] = useState<string | null>(null);

    const commit = (raw = text) => {
        const parts = raw
            .split(/[,;\n]/)
            .map((p) => p.trim())
            .filter(Boolean);
        if (!parts.length) return true;
        const parsed = parts.map(parseRecipient);
        const bad = parts.find((_, i) => !parsed[i]);
        const good = parsed.filter((c): c is Contact => !!c && !value.some((v) => v.email === c.email));
        if (good.length) onChange([...value, ...good]);
        setInvalid(bad ? `"${bad}" is not a valid email address.` : null);
        setText(bad ?? '');
        return !bad;
    };

    return (
        <div>
            <div className="flex flex-wrap items-center gap-1.5">
                {value.map((c) => (
                    <span
                        key={c.email}
                        title={c.email}
                        className="bg-chip-brand text-chip-brand-ink inline-flex h-[30px] max-w-full items-center gap-2 rounded-[15px] pr-2 pl-[13px] text-[11px] font-medium"
                    >
                        <span className="truncate">{c.name || c.email}</span>
                        <button
                            type="button"
                            onClick={() => onChange(value.filter((v) => v.email !== c.email))}
                            aria-label={`Remove ${c.email}`}
                            className="text-ink-muted hover:text-ink rounded-full p-0.5"
                        >
                            <X size={14} aria-hidden="true" />
                        </button>
                    </span>
                ))}
                <input
                    id={id}
                    value={text}
                    autoFocus={autoFocus}
                    onChange={(e) => {
                        setInvalid(null);
                        const v = e.target.value;
                        if (/[,;]$/.test(v)) commit(v);
                        else setText(v);
                    }}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter' && text.trim() && !(e.ctrlKey || e.metaKey)) {
                            e.preventDefault();
                            commit();
                        } else if (e.key === 'Backspace' && !text && value.length) {
                            onChange(value.slice(0, -1));
                        }
                    }}
                    onBlur={() => commit()}
                    aria-invalid={!!invalid}
                    aria-describedby={invalid ? `${id}-error` : undefined}
                    placeholder={value.length ? '' : 'name@example.com'}
                    className="text-ink placeholder:text-ink-muted/60 h-[30px] min-w-[140px] flex-1 bg-transparent pl-1 text-[13px] outline-none"
                />
            </div>
            {invalid && (
                <p id={`${id}-error`} className="text-danger mt-1 text-[11px]">
                    {invalid}
                </p>
            )}
        </div>
    );
}

const TOOLS = [
    { cmd: 'removeFormat', label: 'Clear formatting', icon: RemoveFormatting },
    { cmd: 'bold', label: 'Bold', icon: Bold },
    { cmd: 'italic', label: 'Italic', icon: Italic },
    { cmd: 'underline', label: 'Underline', icon: Underline },
    { cmd: 'insertUnorderedList', label: 'Bulleted list', icon: List },
    { cmd: 'insertOrderedList', label: 'Numbered list', icon: ListOrdered },
] as const;

/** Rich text via contentEditable + execCommand: no editor dependency. Paste is forced to plain text so no foreign markup enters a draft. */
function Editor({ draft, onChange, autoFocus }: { draft: ComposeDraft; onChange: (p: Partial<ComposeDraft>) => void; autoFocus?: boolean }) {
    const ref = useRef<HTMLDivElement>(null);
    const [linkOpen, setLinkOpen] = useState(false);
    const [url, setUrl] = useState('https://');
    // Plain-text mode edits its own string so typing is never re-derived (and trimmed) from HTML.
    const [plain, setPlain] = useState(() => (draft.plainText ? htmlToText(draft.bodyHtml) : ''));

    useEffect(() => {
        if (draft.plainText || !ref.current) return;
        ref.current.innerHTML = draft.bodyHtml;
        if (autoFocus) {
            ref.current.focus();
            window.getSelection()?.collapse(ref.current, 0);
        }
        // Only when entering rich mode; typing updates draft from the DOM, not the other way round.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [draft.plainText]);

    const sync = () => ref.current && onChange({ bodyHtml: ref.current.innerHTML });
    const exec = (cmd: string, arg?: string) => {
        ref.current?.focus();
        document.execCommand(cmd, false, arg);
        sync();
    };
    const onPaste = (e: ClipboardEvent) => {
        e.preventDefault();
        document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
        sync();
    };
    const insertLink = () => {
        if (/^(https?:\/\/|mailto:)[^\s]+$/i.test(url.trim())) exec('createLink', url.trim());
        setLinkOpen(false);
        setUrl('https://');
    };

    return (
        <div className="flex min-h-[200px] flex-1 flex-col">
            {draft.plainText ? (
                <textarea
                    aria-label="Message body (plain text)"
                    value={plain}
                    onChange={(e) => {
                        setPlain(e.target.value);
                        onChange({ bodyHtml: textToHtml(e.target.value) });
                    }}
                    className="text-compose-body min-h-[200px] flex-1 resize-none bg-transparent px-[28px] py-6 text-sm leading-[25px] outline-none"
                />
            ) : (
                <div
                    ref={ref}
                    role="textbox"
                    aria-multiline="true"
                    aria-label="Message body"
                    contentEditable
                    suppressContentEditableWarning
                    onInput={sync}
                    onPaste={onPaste}
                    data-placeholder="Write your message"
                    className="compose-editor text-compose-body [&_blockquote]:border-line min-h-[200px] flex-1 px-[28px] py-6 text-sm leading-[25px] break-words outline-none [&_blockquote]:ml-1 [&_blockquote]:border-l-2 [&_blockquote]:pl-3"
                />
            )}

            <div
                className="bg-toolbar mx-[25px] mb-3 flex min-h-[38px] flex-wrap items-center gap-1 rounded-[8px] px-2"
                role="toolbar"
                aria-label="Formatting"
            >
                {TOOLS.map(({ cmd, label, icon: Icon }) => (
                    <button
                        key={cmd}
                        type="button"
                        disabled={draft.plainText}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => exec(cmd)}
                        aria-label={label}
                        title={label}
                        className="text-ink-muted hover:bg-line-soft hover:text-ink rounded-md p-1.5 disabled:opacity-30"
                    >
                        <Icon size={15} strokeWidth={1.9} aria-hidden="true" />
                    </button>
                ))}
                <button
                    type="button"
                    disabled={draft.plainText}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setLinkOpen((o) => !o)}
                    aria-label="Insert link"
                    aria-expanded={linkOpen}
                    title="Insert link"
                    className="text-ink-muted hover:bg-line-soft hover:text-ink rounded-md p-1.5 disabled:opacity-30"
                >
                    <Link2 size={15} strokeWidth={1.9} aria-hidden="true" />
                </button>
                {linkOpen && (
                    <span className="flex items-center gap-1">
                        <input
                            value={url}
                            onChange={(e) => setUrl(e.target.value)}
                            onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), insertLink())}
                            aria-label="Link address"
                            className="bg-surface text-ink h-7 w-44 rounded-md px-2 text-xs outline-none"
                        />
                        <button type="button" onClick={insertLink} className="text-brand text-xs font-semibold">
                            Add
                        </button>
                    </span>
                )}
                <label className="text-ink-muted ml-auto flex cursor-pointer items-center gap-1.5 text-[11px]">
                    <input
                        type="checkbox"
                        checked={draft.plainText}
                        onChange={(e) => {
                            if (e.target.checked) {
                                const html = ref.current?.innerHTML ?? draft.bodyHtml;
                                setPlain(htmlToText(html));
                                onChange({ bodyHtml: html, plainText: true });
                            } else {
                                onChange({ plainText: false });
                            }
                        }}
                        className="accent-brand"
                    />
                    Plain text
                </label>
            </div>
        </div>
    );
}

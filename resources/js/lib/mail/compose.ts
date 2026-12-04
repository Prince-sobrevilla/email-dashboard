import type { ComposeDraft, ComposeMode, Contact, MailAccount, MailThread } from '@/types/mail';
import { formatFullDate } from './format';

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** Gmail's limit for attachments sent directly with a message. */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export const isValidEmail = (value: string) => EMAIL.test(value.trim());

/** Accepts "Name <email>" or a bare email. Returns null when the address is invalid. */
export function parseRecipient(raw: string): Contact | null {
    const text = raw.trim().replace(/[,;]$/, '');
    const named = text.match(/^(.*)<([^>]+)>$/);
    const email = (named ? named[2] : text).trim();
    if (!isValidEmail(email)) return null;
    return { name: named ? named[1].trim().replace(/^"|"$/g, '') : '', email: email.toLowerCase() };
}

export function validateDraft(draft: ComposeDraft): string | null {
    const all = [...draft.to, ...draft.cc, ...draft.bcc];
    if (draft.to.length === 0) return 'Add at least one recipient.';
    const bad = all.find((c) => !isValidEmail(c.email));
    if (bad) return `"${bad.email}" is not a valid email address.`;
    const size = draft.attachments.reduce((n, a) => n + a.size, 0);
    if (size > MAX_ATTACHMENT_BYTES) return 'Attachments exceed the 25 MB limit.';
    return null;
}

export const newDraftId = () => `draft-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const textToHtml = (s: string) => escapeHtml(s).replace(/\n/g, '<br>');

export function signatureHtml(account: MailAccount | null | undefined): string {
    return account?.signature ? `<br><br>${textToHtml(account.signature)}` : '';
}

export function blankDraft(account: MailAccount | null): ComposeDraft {
    return {
        id: newDraftId(),
        mode: 'new',
        fromAccountId: account?.id ?? '',
        to: [],
        cc: [],
        bcc: [],
        subject: '',
        bodyHtml: signatureHtml(account),
        plainText: false,
        attachments: [],
        threadId: null,
    };
}

const prefixed = (subject: string, prefix: 'Re:' | 'Fwd:') =>
    subject.toLowerCase().startsWith(prefix.toLowerCase()) ? subject : `${prefix} ${subject}`;

/**
 * Reply / reply-all / forward drafts always send from the account that received the thread.
 * The user may change it in the composer, but it is never switched silently.
 */
export function draftFromThread(thread: MailThread, mode: Exclude<ComposeMode, 'new'>, accounts: MailAccount[]): ComposeDraft {
    const account = accounts.find((a) => a.id === thread.accountId) ?? null;
    const own = account?.email.toLowerCase();
    const last = thread.messages[thread.messages.length - 1];
    const notMe = (c: Contact) => c.email.toLowerCase() !== own;

    // Replying to our own last message goes back to its recipients.
    const replyTarget = last && !notMe(last.from) ? last.to : last ? [last.from] : [];
    const to = mode === 'forward' ? [] : replyTarget;
    const cc = mode === 'replyAll' && last ? [...last.to, ...last.cc].filter(notMe).filter((c) => !to.some((t) => t.email === c.email)) : [];

    const quoted = last
        ? mode === 'forward'
            ? `<br><br>---------- Forwarded message ----------<br>From: ${escapeHtml(last.from.name)} &lt;${escapeHtml(last.from.email)}&gt;<br>Date: ${escapeHtml(formatFullDate(last.date))}<br>Subject: ${escapeHtml(thread.subject)}<br><br>${textToHtml(last.body)}`
            : `<br><br>On ${escapeHtml(formatFullDate(last.date))}, ${escapeHtml(last.from.name)} wrote:<br><blockquote>${textToHtml(last.body)}</blockquote>`
        : '';

    return {
        id: newDraftId(),
        mode,
        fromAccountId: thread.accountId,
        to,
        cc,
        bcc: [],
        subject: prefixed(thread.subject, mode === 'forward' ? 'Fwd:' : 'Re:'),
        bodyHtml: signatureHtml(account) + quoted,
        plainText: false,
        // Forwarded files are fetched again from the original message on the server ("att:" + attachment id).
        attachments: mode === 'forward' ? (last?.attachments ?? []).map((a) => ({ ...a, id: `att:${a.id}` })) : [],
        threadId: thread.id,
        source: last?.id ?? null,
    };
}

/** Swaps the old account's signature for the new one when the sending account changes (only if it is still intact). */
export function swapSignature(bodyHtml: string, from: MailAccount | null | undefined, to: MailAccount | null | undefined): string {
    const old = signatureHtml(from);
    const next = signatureHtml(to);
    if (old && bodyHtml.includes(old)) return bodyHtml.replace(old, next);
    return bodyHtml;
}

/** Things worth a second look before sending. None of them blocks sending; invalid addresses are refused earlier. */
export function sendWarnings(draft: ComposeDraft): string[] {
    const warnings: string[] = [];
    // Quoted text of the message being answered does not count as what the user wrote.
    const own = htmlToText(draft.bodyHtml.split(/<blockquote|---------- Forwarded message/i)[0]);
    if (!draft.subject.trim()) warnings.push('The subject is empty.');
    if (!own.trim()) warnings.push('The message has no text.');
    if (draft.attachments.length === 0 && /\b(attach(ed|ment|ments|ing)?|enclosed)\b/i.test(own)) {
        warnings.push('The message mentions an attachment, but nothing is attached.');
    }
    return warnings;
}

/** Strips markup for plain-text mode. */
export function htmlToText(html: string): string {
    const el = document.createElement('div');
    el.innerHTML = html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|blockquote)>/gi, '\n');
    return (el.textContent ?? '').replace(/\n{3,}/g, '\n\n').trim();
}

export { textToHtml };

import type { MailAccount, MailThread, SystemFolder } from '@/types/mail';

/**
 * Gmail-style search query, parsed for matching against locally available threads.
 * The same query string is what the real app will send to the Gmail API `q` parameter (Phase 07),
 * so the UI only ever builds Gmail-compatible syntax.
 */
export interface ParsedQuery {
    from: string[];
    to: string[];
    subject: string[];
    words: string[];
    hasAttachment: boolean;
    unread: boolean | null;
    starred: boolean;
    folder: SystemFolder | null;
    after: Date | null;
    before: Date | null;
    account: string[];
}

const TOKEN = /(-?\w+):("[^"]*"|\S+)|"([^"]*)"|(\S+)/g;

export function parseQuery(query: string): ParsedQuery {
    const q: ParsedQuery = {
        from: [],
        to: [],
        subject: [],
        words: [],
        hasAttachment: false,
        unread: null,
        starred: false,
        folder: null,
        after: null,
        before: null,
        account: [],
    };
    for (const m of query.matchAll(TOKEN)) {
        const [, op, rawValue, phrase, word] = m;
        if (phrase !== undefined) {
            if (phrase.trim()) q.words.push(phrase.toLowerCase());
            continue;
        }
        if (word !== undefined) {
            q.words.push(word.toLowerCase());
            continue;
        }
        const value = rawValue.replace(/^"|"$/g, '').toLowerCase();
        switch (op.toLowerCase()) {
            case 'from':
                q.from.push(value);
                break;
            case 'to':
                q.to.push(value);
                break;
            case 'subject':
                q.subject.push(value);
                break;
            case 'has':
                if (value === 'attachment') q.hasAttachment = true;
                break;
            case 'is':
                if (value === 'unread') q.unread = true;
                else if (value === 'read') q.unread = false;
                else if (value === 'starred') q.starred = true;
                break;
            case 'in':
                if (['inbox', 'sent', 'drafts', 'spam', 'trash', 'starred', 'all', 'anywhere'].includes(value)) {
                    q.folder = value === 'anywhere' ? 'all' : (value as SystemFolder);
                }
                break;
            case 'after':
            case 'before': {
                const d = new Date(value.replace(/\//g, '-'));
                if (!Number.isNaN(d.getTime())) q[op.toLowerCase() as 'after' | 'before'] = d;
                break;
            }
            case 'account':
                q.account.push(value);
                break;
            default:
                q.words.push(`${op}:${value}`.toLowerCase());
        }
    }
    return q;
}

const contains = (haystack: string, needle: string) => haystack.toLowerCase().includes(needle);

export function matchesQuery(thread: MailThread, q: ParsedQuery, account?: MailAccount): boolean {
    const people = thread.messages.flatMap((m) => [m.from]);
    const recipients = thread.messages.flatMap((m) => [...m.to, ...m.cc]);
    const personText = (p: { name: string; email: string }) => `${p.name} ${p.email}`;

    if (q.from.length && !q.from.every((f) => people.some((p) => contains(personText(p), f)))) return false;
    if (q.to.length && !q.to.every((t) => recipients.some((p) => contains(personText(p), t)))) return false;
    if (q.subject.length && !q.subject.every((s) => contains(thread.subject, s))) return false;
    if (q.hasAttachment && !thread.hasAttachments) return false;
    if (q.unread !== null && thread.unread !== q.unread) return false;
    if (q.starred && !thread.starred) return false;
    if (q.after && new Date(thread.lastMessageAt) < q.after) return false;
    if (q.before && new Date(thread.lastMessageAt) >= q.before) return false;
    if (q.account.length && account && !q.account.some((a) => contains(`${account.nickname} ${account.email}`, a))) return false;
    if (q.words.length) {
        const text = [thread.subject, thread.participants, ...thread.messages.map((m) => `${personText(m.from)} ${m.body}`)].join(' ');
        if (!q.words.every((w) => contains(text, w))) return false;
    }
    return true;
}

export interface AdvancedSearch {
    from: string;
    to: string;
    subject: string;
    words: string;
    after: string;
    before: string;
    hasAttachment: boolean;
    unread: boolean;
    starred: boolean;
    exclude?: string;
    read?: boolean;
    folders?: string[];
}

export const emptyAdvancedSearch: AdvancedSearch = {
    from: '',
    to: '',
    subject: '',
    words: '',
    after: '',
    before: '',
    hasAttachment: false,
    unread: false,
    starred: false,
};

const quote = (v: string) => (/\s/.test(v) ? `"${v.replace(/"/g, '')}"` : v);

/** Builds a Gmail-compatible query string from the advanced search form. */
export function buildQuery(s: AdvancedSearch): string {
    const parts: string[] = [];
    if (s.from.trim()) parts.push(`from:${quote(s.from.trim())}`);
    if (s.to.trim()) parts.push(`to:${quote(s.to.trim())}`);
    if (s.subject.trim()) parts.push(`subject:${quote(s.subject.trim())}`);
    if (s.after) parts.push(`after:${s.after.replace(/-/g, '/')}`);
    if (s.before) parts.push(`before:${s.before.replace(/-/g, '/')}`);
    if (s.hasAttachment) parts.push('has:attachment');
    if (s.unread) parts.push('is:unread');
    if (s.read) parts.push('is:read');
    if (s.starred) parts.push('is:starred');
    if (s.words.trim()) parts.push(s.words.trim());
    if (s.exclude?.trim()) parts.push(`-${quote(s.exclude.trim())}`);
    if (s.folders?.length) parts.push(`{${s.folders.map((f) => `in:${f}`).join(' ')}}`);
    return parts.join(' ');
}

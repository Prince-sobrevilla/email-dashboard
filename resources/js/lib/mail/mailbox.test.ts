import type { MailboxState } from '@/types/mail';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { blankDraft, draftFromThread, parseRecipient, validateDraft } from './compose';
import { createDemoState, createScaledDemoState } from './demo-data';
import { createController, createMailboxStore } from './demo-store';
import { formatListDate, setDisplayTimeZone } from './format';
import { buildQuery, emptyAdvancedSearch, parseQuery } from './search';
import { categoryCounts, filterAccounts, folderCounts, threadsForView } from './selectors';
import { createServerController, fromHash, toHash, viewKey } from './server-mailbox';

const view = (s: MailboxState, patch: Partial<MailboxState['view']>) => threadsForView(s, { ...s.view, ...patch });

function setup(state = createDemoState()) {
    const store = createMailboxStore(state);
    return { store, c: createController(store, store.getState(), 0) };
}

describe('view filtering', () => {
    it('shows only the selected account in an account inbox', () => {
        const s = createDemoState();
        const threads = view(s, { accountId: 'acc-personal' });
        expect(threads.length).toBeGreaterThan(0);
        expect(threads.every((t) => t.accountId === 'acc-personal')).toBe(true);
    });

    it('unified view combines every account, newest first', () => {
        const s = createDemoState();
        const threads = view(s, { accountId: null });
        expect(new Set(threads.map((t) => t.accountId)).size).toBeGreaterThanOrEqual(3);
        const dates = threads.map((t) => t.lastMessageAt);
        expect([...dates].sort().reverse()).toEqual(dates);
    });

    it('filters inbox by category and hides spam/trash from All Mail', () => {
        const s = createDemoState();
        const promos = view(s, { category: 'promotions' });
        expect(promos.length).toBeGreaterThan(0);
        expect(promos.every((t) => t.category === 'promotions')).toBe(true);
        const all = view(s, { folder: 'all' });
        expect(all.some((t) => t.folders.includes('spam') || t.folders.includes('trash'))).toBe(false);
        expect(view(s, { folder: 'spam' }).length).toBe(1);
    });

    it('counts unread per account and per category', () => {
        const s = createDemoState();
        const work = s.accounts.find((a) => a.id === 'acc-work')!;
        const inboxUnread = s.threads.filter((t) => t.accountId === 'acc-work' && t.unread && t.folders.includes('inbox')).length;
        expect(work.unreadCount).toBe(inboxUnread);
        const cats = categoryCounts(s, 'acc-work');
        expect(Object.values(cats).reduce((a, b) => a + b, 0)).toBe(inboxUnread);
        expect(folderCounts(s, 'acc-work').inbox).toBe(cats.primary);
    });

    it('scaled demos create exactly N accounts with no upper limit', () => {
        for (const n of [0, 1, 5, 10, 25, 50, 120]) {
            const s = createScaledDemoState(n);
            expect(s.accounts).toHaveLength(n);
            expect(new Set(s.accounts.map((a) => a.id)).size).toBe(n);
        }
    });

    it('finds accounts by nickname or email', () => {
        const s = createScaledDemoState(50);
        expect(filterAccounts(s.accounts, 'Account 37').map((a) => a.nickname)).toEqual(['Account 37']);
        expect(filterAccounts(s.accounts, 'demo.account4@')).toHaveLength(1);
    });
});

describe('search', () => {
    it('builds real read, excluded-phrase, date and multiple-folder filters', () => {
        expect(
            buildQuery({
                ...emptyAdvancedSearch,
                read: true,
                exclude: 'private phrase',
                after: '2026-11-01',
                before: '2026-12-01',
                folders: ['inbox', 'sent'],
            }),
        ).toBe('after:2026/11/01 before:2026/12/01 is:read -"private phrase" {in:inbox in:sent}');
    });
    it('parses Gmail-style operators', () => {
        const q = parseQuery('from:olivia subject:"website refresh" has:attachment is:unread design');
        expect(q).toMatchObject({ from: ['olivia'], subject: ['website refresh'], hasAttachment: true, unread: true, words: ['design'] });
    });

    it('searches all mail across accounts in the unified view', () => {
        const s = createDemoState();
        const hits = view(s, { accountId: null, query: 'has:attachment' });
        expect(hits.length).toBeGreaterThan(2);
        expect(hits.every((t) => t.hasAttachments)).toBe(true);
        expect(new Set(hits.map((t) => t.accountId)).size).toBeGreaterThan(1);
        const olivia = view(s, { accountId: null, query: 'from:olivia' });
        expect(olivia.length).toBe(2);
        expect(olivia.every((t) => t.messages.some((m) => m.from.name === 'Olivia Chen'))).toBe(true);
    });

    it('filters by account and respects in:', () => {
        const s = createDemoState();
        const studio = view(s, { accountId: null, query: 'account:studio' });
        expect(studio.length).toBeGreaterThan(0);
        expect(studio.every((t) => t.accountId === 'acc-studio')).toBe(true);
        const spam = view(s, { query: 'in:spam' });
        expect(spam).toHaveLength(1);
        expect(spam[0].folders).toContain('spam');
    });

    it('builds queries from the advanced form', () => {
        expect(buildQuery({ ...emptyAdvancedSearch, from: 'Olivia Chen', hasAttachment: true, after: '2026-11-01' })).toBe(
            'from:"Olivia Chen" after:2026/11/01 has:attachment',
        );
    });
});

describe('demo store', () => {
    it('adds accounts without a limit and rejects duplicates', () => {
        const { store, c } = setup(createScaledDemoState(0));
        for (let i = 0; i < 60; i++) c.addAccount({ email: `user${i}@gmail.example`, nickname: '' });
        expect(store.getState().accounts).toHaveLength(60);
        expect(store.getState().accounts.filter((a) => a.isDefault)).toHaveLength(1);
        expect(() => c.addAccount({ email: 'USER3@gmail.example', nickname: 'dup' })).toThrow(/already connected/);
        expect(() => c.addAccount({ email: 'not-an-email', nickname: '' })).toThrow(/valid email/);
    });

    it('disconnecting drops only that account’s cached mail and moves the default', () => {
        const { store, c } = setup();
        const before = store.getState().threads.filter((t) => t.accountId !== 'acc-work').length;
        c.disconnectAccount('acc-work');
        const s = store.getState();
        expect(s.threads.some((t) => t.accountId === 'acc-work')).toBe(false);
        expect(s.threads).toHaveLength(before);
        expect(s.accounts.find((a) => a.id === 'acc-work')!.status).toBe('disconnected');
        expect(s.accounts.find((a) => a.isDefault)!.id).not.toBe('acc-work');
    });

    it('reorders and edits accounts', () => {
        const { store, c } = setup();
        c.moveAccount('acc-personal', -1);
        expect(store.getState().accounts[0].id).toBe('acc-personal');
        c.updateAccount('acc-studio', { nickname: '  North ', color: 'teal' });
        expect(store.getState().accounts.find((a) => a.id === 'acc-studio')).toMatchObject({ nickname: 'North', color: 'teal' });
        expect(() => c.updateAccount('acc-studio', { nickname: ' ' })).toThrow();
    });

    it('does not modify threads of accounts that need reauthorization', () => {
        const { store, c } = setup();
        const locked = store.getState().threads.find((t) => t.accountId === 'acc-side')!;
        const ok = store.getState().threads.find((t) => t.accountId === 'acc-work')!;
        c.applyToThreads([locked.id, ok.id], 'trash');
        const s = store.getState();
        expect(s.threads.find((t) => t.id === locked.id)!.folders).not.toContain('trash');
        expect(s.threads.find((t) => t.id === ok.id)!.folders).toContain('trash');
    });

    it('labels only threads that belong to the label’s account', () => {
        const { store, c } = setup();
        const work = store.getState().threads.find((t) => t.accountId === 'acc-work' && t.labelIds.length === 0)!;
        const personal = store.getState().threads.find((t) => t.accountId === 'acc-personal' && t.labelIds.length === 0)!;
        c.toggleLabel([work.id, personal.id], 'acc-work-finance');
        const s = store.getState();
        expect(s.threads.find((t) => t.id === work.id)!.labelIds).toContain('acc-work-finance');
        expect(s.threads.find((t) => t.id === personal.id)!.labelIds).toEqual([]);
    });

    it('sends once even when Send is clicked repeatedly, and replies stay in the original thread', async () => {
        const { store, c } = setup();
        const thread = store.getState().threads.find((t) => t.subject.startsWith('Website refresh'))!;
        const draft = draftFromThread(thread, 'reply', store.getState().accounts);
        await Promise.all([c.send(draft), c.send(draft), c.send(draft)]);
        await c.send(draft);
        const updated = store.getState().threads.find((t) => t.id === thread.id)!;
        expect(updated.messages).toHaveLength(thread.messages.length + 1);
        expect(updated.folders).toContain('sent');
        expect(updated.messages.at(-1)!.from.email).toBe('alex.morgan@gmail.example');
    });

    it('refuses to send from an account that needs reconnecting, and without recipients', async () => {
        const { store, c } = setup();
        const draft = { ...blankDraft(store.getState().accounts.find((a) => a.id === 'acc-side')!), to: [{ name: '', email: 'a@b.example' }] };
        await expect(c.send(draft)).rejects.toThrow(/reconnected/);
        await expect(c.send({ ...draft, fromAccountId: 'acc-work', to: [] })).rejects.toThrow(/recipient/);
    });

    it('saves and discards drafts in the sending account', () => {
        const { store, c } = setup();
        const draft = { ...blankDraft(store.getState().accounts[1]), subject: 'Hello' };
        c.saveDraft(draft);
        const saved = store.getState().threads.find((t) => t.id === draft.id)!;
        expect(saved).toMatchObject({ accountId: store.getState().accounts[1].id, folders: ['drafts'], subject: 'Hello' });
        c.discardDraft(draft.id);
        expect(store.getState().threads.some((t) => t.id === draft.id)).toBe(false);
    });
});

describe('compose', () => {
    const s = createDemoState();
    const thread = s.threads.find((t) => t.accountId === 'acc-personal')!;

    it('replies from the account that received the thread, not the active or default one', () => {
        expect(s.accounts.find((a) => a.isDefault)!.id).toBe('acc-work');
        for (const mode of ['reply', 'replyAll', 'forward'] as const) {
            expect(draftFromThread(thread, mode, s.accounts).fromAccountId).toBe('acc-personal');
        }
    });

    it('addresses reply, reply all and forward correctly', () => {
        const reply = draftFromThread(thread, 'reply', s.accounts);
        expect(reply.to.map((c) => c.email)).toEqual([thread.messages[0].from.email]);
        expect(reply.subject).toBe(`Re: ${thread.subject}`);
        const fwd = draftFromThread(thread, 'forward', s.accounts);
        expect(fwd.to).toEqual([]);
        expect(fwd.subject).toBe(`Fwd: ${thread.subject}`);
        expect(fwd.attachments).toEqual(thread.messages.at(-1)!.attachments.map((a) => ({ ...a, id: `att:${a.id}` })));
        expect(fwd.source).toBe(thread.messages.at(-1)!.id);
        const all = draftFromThread(thread, 'replyAll', s.accounts);
        const own = s.accounts.find((a) => a.id === 'acc-personal')!.email;
        expect([...all.to, ...all.cc].some((c) => c.email === own)).toBe(false);
    });

    it('validates recipients', () => {
        expect(parseRecipient('Olivia Chen <olivia@x.example>')).toEqual({ name: 'Olivia Chen', email: 'olivia@x.example' });
        expect(parseRecipient('nope')).toBeNull();
        expect(validateDraft({ ...blankDraft(null), to: [{ name: '', email: 'bad' }] })).toMatch(/not a valid/);
    });

    it('escapes quoted content so message text cannot inject markup', () => {
        const evil = { ...thread, messages: [{ ...thread.messages[0], body: '<img src=x onerror=alert(1)>' }] };
        expect(draftFromThread(evil, 'reply', s.accounts).bodyHtml).not.toContain('<img');
    });
});

describe('browser history and display timezone (Phase 05)', () => {
    const view = { accountId: '4', folder: 'inbox' as const, category: 'social' as const, labelId: null, query: '' };

    it('round-trips views and open conversations through the URL hash', () => {
        expect(toHash(view, null)).toBe('#/4/inbox/social');
        expect(toHash({ ...view, folder: 'sent' }, '4:18c0ffee')).toBe('#/4/sent/t/18c0ffee');
        expect(toHash({ ...view, query: 'from:a b/c' }, null)).toBe('#/4/search/from%3Aa%20b%2Fc');
        expect(fromHash('#/4/search/from%3Aa%20b%2Fc')?.view.query).toBe('from:a b/c');
        expect(fromHash('#/4/label/12/t/abc')).toEqual({ view: { ...view, category: 'primary', labelId: '12' }, threadId: '4:abc' });
        expect(fromHash('#/4/inbox/promotions')?.view.category).toBe('promotions');
        expect(fromHash('#/4/<script>')).toBeNull();
        expect(fromHash('#/4/label/x')).toBeNull();
        expect(viewKey(view)).not.toBe(viewKey({ ...view, category: 'primary' }));
    });

    it('formats dates in the saved timezone', () => {
        const now = new Date('2026-12-03T12:00:00Z');
        setDisplayTimeZone('Asia/Manila'); // UTC+8: 23:30 UTC on Dec 2 is 7:30 AM on Dec 3
        expect(formatListDate('2026-12-02T23:30:00Z', now)).toBe('7:30 AM');
        setDisplayTimeZone('America/Los_Angeles'); // UTC-8: same instant is Dec 2, the day before "now" (Dec 3 04:00)
        expect(formatListDate('2026-12-02T23:30:00Z', now)).toBe('Yesterday');
        setDisplayTimeZone('Not/AZone');
        expect(formatListDate('2025-01-05T12:00:00Z', now)).toBe('Jan 5, 2025');
        setDisplayTimeZone(null);
    });
});

it('ignores malformed escapes in the URL hash', () => {
    expect(fromHash('#/1/search/%E0%A4%A')).toBeNull();
});

describe('opening a conversation marks it read (real mode)', () => {
    async function open(patch: { canModify?: boolean; unread?: boolean; actionOk?: boolean } = {}) {
        const state = createDemoState();
        const thread = { ...state.threads[0], id: `${state.threads[0].accountId}:t1`, unread: patch.unread ?? true };
        const account = { ...state.accounts.find((a) => a.id === thread.accountId)!, status: 'connected' as const, canModify: patch.canModify };
        const store = createMailboxStore({ ...state, accounts: [account], threads: [thread] });
        const calls: { url: string; body?: { action: string } }[] = [];
        vi.stubGlobal(
            'fetch',
            vi.fn(async (url: string, init?: RequestInit) => {
                calls.push({ url, body: init?.body ? JSON.parse(init.body as string) : undefined });
                if (url.includes('/threads/actions')) {
                    const ok = patch.actionOk ?? true;
                    return new Response(
                        JSON.stringify({
                            results: [{ id: thread.id, ok, unread: !ok, folders: ['inbox'] }],
                            succeeded: ok ? 1 : 0,
                            failed: ok ? 0 : 1,
                        }),
                    );
                }
                if (url.includes('/threads/')) return new Response(JSON.stringify({ ...thread, messages: [] }));
                return new Response('{}', { status: 500 }); // labels refresh: not under test
            }),
        );
        const c = createServerController(store);
        c.openThread(thread.id);
        await vi.waitFor(() => expect(store.getState().remote?.reader.status).toBe('ready'));
        await new Promise((r) => setTimeout(r, 0));
        await new Promise((r) => setTimeout(r, 0));
        return { store, c, thread, actions: () => calls.filter((x) => x.url.includes('/threads/actions')), calls };
    }

    afterEach(() => vi.unstubAllGlobals());

    it('removes UNREAD through the normal action, updates the row and reader, and stays quiet', async () => {
        const { store, thread, actions } = await open();
        expect(actions()).toHaveLength(1);
        expect(actions()[0].body?.action).toBe('read');
        expect(store.getState().threads.find((t) => t.id === thread.id)?.unread).toBe(false);
        expect(store.getState().remote?.reader.thread?.unread).toBe(false);
        expect(store.getState().remote?.notice).toBeNull();
    });

    it('reopening the read conversation sends no second change', async () => {
        const { c, thread, actions } = await open();
        c.openThread(null);
        c.openThread(thread.id);
        await new Promise((r) => setTimeout(r, 0));
        expect(actions()).toHaveLength(1);
    });

    it('sends nothing for already-read mail or read-only accounts', async () => {
        expect((await open({ unread: false })).actions()).toHaveLength(0);
        expect((await open({ canModify: false })).actions()).toHaveLength(0);
    });

    it('restores unread and reports when Gmail refuses', async () => {
        const { store, thread } = await open({ actionOk: false });
        expect(store.getState().threads.find((t) => t.id === thread.id)?.unread).toBe(true);
        expect(store.getState().remote?.notice?.kind).toBe('error');
    });
});

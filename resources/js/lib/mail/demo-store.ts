/**
 * DEMONSTRATION MAILBOX (Phase 02).
 * Implements MailboxController against in-memory fixtures. Nothing is sent, synced or stored on a server;
 * state lives only in this browser tab and resets on reload.
 */
import type { BulkAction, MailAccount, MailThread, MailboxController, MailboxState } from '@/types/mail';
import { useMemo, useSyncExternalStore } from 'react';
import { validateDraft } from './compose';
import { createDemoState, nextAppearance, withCounts } from './demo-data';
import { canModify, canSendFrom, defaultAccount } from './selectors';

export interface MailboxStore {
    getState(): MailboxState;
    subscribe(listener: () => void): () => void;
    update(fn: (s: MailboxState) => MailboxState): void;
}

export function createMailboxStore(initial: MailboxState): MailboxStore {
    let state = initial;
    const listeners = new Set<() => void>();
    return {
        getState: () => state,
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        update(fn) {
            state = withCounts(fn(state));
            listeners.forEach((l) => l());
        },
    };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function applyAction(t: MailThread, action: BulkAction): MailThread {
    const without = (...f: string[]) => t.folders.filter((x) => !f.includes(x));
    const add = (folders: MailThread['folders'], f: MailThread['folders'][number]) => (folders.includes(f) ? folders : [...folders, f]);
    switch (action) {
        case 'archive':
            return { ...t, folders: without('inbox') };
        case 'unarchive':
            return { ...t, folders: add(t.folders, 'inbox') };
        case 'trash':
            return { ...t, folders: add(without('inbox', 'spam'), 'trash') };
        case 'restore':
            return { ...t, folders: add(without('trash'), 'inbox') };
        case 'spam':
            return { ...t, folders: add(without('inbox', 'trash'), 'spam') };
        case 'notSpam':
            return { ...t, folders: add(without('spam'), 'inbox') };
        case 'read':
            return { ...t, unread: false };
        case 'unread':
            return { ...t, unread: true };
        case 'star':
            return { ...t, starred: true };
        case 'unstar':
            return { ...t, starred: false };
    }
}

export function createController(store: MailboxStore, state: MailboxState, delayMs = 700): MailboxController {
    const sending = new Map<string, Promise<void>>();
    const sent = new Set<string>();

    const modifiable = (s: MailboxState) => new Set(s.accounts.filter(canModify).map((a) => a.id));

    return {
        state,
        isDemo: true,

        setView(patch) {
            store.update((s) => {
                const view = { ...s.view, ...patch };
                if (patch.accountId !== undefined && patch.accountId !== s.view.accountId) view.labelId = patch.labelId ?? null;
                if (patch.folder !== undefined) {
                    view.labelId = patch.labelId ?? null;
                    if (patch.category === undefined) view.category = 'primary';
                }
                return { ...s, view, openThreadId: null };
            });
        },

        openThread(threadId) {
            store.update((s) => ({
                ...s,
                openThreadId: threadId,
                // Opening a thread marks it read, like Gmail; only for accounts we can modify.
                threads: threadId
                    ? s.threads.map((t) => (t.id === threadId && modifiable(s).has(t.accountId) ? { ...t, unread: false } : t))
                    : s.threads,
            }));
        },

        refresh() {
            store.update((s) => ({ ...s, loading: true }));
            setTimeout(() => store.update((s) => ({ ...s, loading: false })), 400);
        },

        applyToThreads(threadIds, action) {
            const ids = new Set(threadIds);
            store.update((s) => {
                const allowed = modifiable(s);
                return { ...s, threads: s.threads.map((t) => (ids.has(t.id) && allowed.has(t.accountId) ? applyAction(t, action) : t)) };
            });
        },

        toggleLabel(threadIds, labelId) {
            store.update((s) => {
                const label = s.labels.find((l) => l.id === labelId);
                if (!label || !modifiable(s).has(label.accountId)) return s;
                // A label belongs to one account: only that account's threads can carry it.
                const targets = s.threads.filter((t) => threadIds.includes(t.id) && t.accountId === label.accountId);
                const remove = targets.length > 0 && targets.every((t) => t.labelIds.includes(labelId));
                const targetIds = new Set(targets.map((t) => t.id));
                return {
                    ...s,
                    threads: s.threads.map((t) =>
                        targetIds.has(t.id)
                            ? { ...t, labelIds: remove ? t.labelIds.filter((l) => l !== labelId) : [...new Set([...t.labelIds, labelId])] }
                            : t,
                    ),
                };
            });
        },

        createLabel(accountId, name) {
            const clean = name.trim();
            if (!clean) throw new Error('Enter a label name.');
            const s = store.getState();
            if (s.labels.some((l) => l.accountId === accountId && l.name.toLowerCase() === clean.toLowerCase())) {
                throw new Error('This account already has a label with that name.');
            }
            store.update((st) => ({
                ...st,
                labels: [
                    ...st.labels,
                    { id: `${accountId}-label-${Date.now()}`, accountId, name: clean, color: nextAppearance(st.labels.length).color },
                ],
            }));
        },

        addAccount({ email, nickname }) {
            const clean = email.trim().toLowerCase();
            if (!EMAIL.test(clean)) throw new Error('Enter a valid email address.');
            const s = store.getState();
            if (s.accounts.some((a) => a.email.toLowerCase() === clean)) throw new Error('This account is already connected.');
            const account: MailAccount = {
                id: `acc-${Date.now()}-${s.accounts.length}`,
                provider: 'gmail',
                email: clean,
                name: clean.split('@')[0],
                nickname: nickname.trim() || clean.split('@')[0],
                ...nextAppearance(s.accounts.length),
                avatarUrl: null,
                status: 'connected',
                statusMessage: null,
                unreadCount: 0,
                lastSyncedAt: null,
                isDefault: !defaultAccount(s.accounts),
                signature: '',
            };
            store.update((st) => ({ ...st, accounts: [...st.accounts, account] }));
            return account;
        },

        updateAccount(accountId, patch) {
            if (patch.nickname !== undefined && !patch.nickname.trim()) throw new Error('Nickname cannot be empty.');
            store.update((s) => ({
                ...s,
                accounts: s.accounts.map((a) => (a.id === accountId ? { ...a, ...patch, nickname: (patch.nickname ?? a.nickname).trim() } : a)),
            }));
        },

        moveAccount(accountId, direction) {
            store.update((s) => {
                const i = s.accounts.findIndex((a) => a.id === accountId);
                const j = i + direction;
                if (i < 0 || j < 0 || j >= s.accounts.length) return s;
                const accounts = [...s.accounts];
                [accounts[i], accounts[j]] = [accounts[j], accounts[i]];
                return { ...s, accounts };
            });
        },

        setDefaultAccount(accountId) {
            store.update((s) => {
                const target = s.accounts.find((a) => a.id === accountId);
                if (!canSendFrom(target)) return s;
                return { ...s, accounts: s.accounts.map((a) => ({ ...a, isDefault: a.id === accountId })) };
            });
        },

        disconnectAccount(accountId) {
            // Local only: drops cached mail for this account. Never deletes anything in Gmail.
            store.update((s) => {
                const accounts = s.accounts.map((a) =>
                    a.id === accountId ? { ...a, status: 'disconnected' as const, statusMessage: null, isDefault: false, lastSyncedAt: null } : a,
                );
                const fallback = defaultAccount(accounts);
                return {
                    ...s,
                    accounts: accounts.map((a) => ({
                        ...a,
                        isDefault: a.isDefault || (!accounts.some((x) => x.isDefault) && a.id === fallback?.id),
                    })),
                    threads: s.threads.filter((t) => t.accountId !== accountId),
                    openThreadId: null,
                };
            });
        },

        reconnectAccount(accountId) {
            store.update((s) => ({
                ...s,
                accounts: s.accounts.map((a) => (a.id === accountId ? { ...a, status: 'connected' as const, statusMessage: null } : a)),
            }));
        },

        removeAccount(accountId) {
            store.update((s) => {
                const accounts = s.accounts.filter((a) => a.id !== accountId);
                const fallback = defaultAccount(accounts);
                return {
                    ...s,
                    accounts: accounts.map((a) => ({ ...a, isDefault: accounts.some((x) => x.isDefault) ? a.isDefault : a.id === fallback?.id })),
                    labels: s.labels.filter((l) => l.accountId !== accountId),
                    threads: s.threads.filter((t) => t.accountId !== accountId),
                    view: s.view.accountId === accountId ? { ...s.view, accountId: null, labelId: null } : s.view,
                    openThreadId: null,
                };
            });
        },

        saveDraft(draft) {
            store.update((s) => {
                const account = s.accounts.find((a) => a.id === draft.fromAccountId);
                if (!account) return s;
                const draftThread: MailThread = {
                    id: draft.id,
                    accountId: account.id,
                    subject: draft.subject || '(no subject)',
                    snippet: draft.bodyHtml
                        .replace(/<[^>]*>/g, ' ')
                        .replace(/\s+/g, ' ')
                        .trim()
                        .slice(0, 140),
                    participants: 'Draft',
                    lastMessageAt: new Date().toISOString(),
                    unread: false,
                    starred: false,
                    folders: ['drafts'],
                    category: null,
                    labelIds: [],
                    hasAttachments: draft.attachments.length > 0,
                    messages: [],
                    draft,
                };
                const exists = s.threads.some((t) => t.id === draft.id);
                return { ...s, threads: exists ? s.threads.map((t) => (t.id === draft.id ? draftThread : t)) : [draftThread, ...s.threads] };
            });
        },

        discardDraft(draftId) {
            store.update((s) => ({ ...s, threads: s.threads.filter((t) => t.id !== draftId || !t.folders.includes('drafts')) }));
        },

        send(draft) {
            if (sent.has(draft.id)) return Promise.resolve();
            const inFlight = sending.get(draft.id);
            if (inFlight) return inFlight; // repeated clicks share one send

            const s = store.getState();
            const account = s.accounts.find((a) => a.id === draft.fromAccountId);
            const error = validateDraft(draft) ?? (!canSendFrom(account) ? 'This account needs to be reconnected before it can send.' : null);
            if (error) return Promise.reject(new Error(error));

            const promise = new Promise<void>((resolve) => setTimeout(resolve, delayMs)).then(() => {
                sent.add(draft.id);
                sending.delete(draft.id);
                const now = new Date().toISOString();
                const message = {
                    id: `${draft.id}-sent`,
                    threadId: draft.threadId ?? draft.id,
                    accountId: account!.id,
                    from: { name: account!.name, email: account!.email },
                    to: draft.to,
                    cc: draft.cc,
                    date: now,
                    body: draft.bodyHtml
                        .replace(/<br\s*\/?>/gi, '\n')
                        .replace(/<\/(p|div|li)>/gi, '\n')
                        .replace(/<[^>]*>/g, '')
                        .trim(),
                    attachments: draft.attachments,
                };
                store.update((st) => {
                    const threads = st.threads.filter((t) => !(t.id === draft.id && t.folders.includes('drafts')));
                    // Replies stay in their thread, inside the account that received the original.
                    const replyTo =
                        draft.mode !== 'forward' && draft.threadId
                            ? threads.find((t) => t.id === draft.threadId && t.accountId === account!.id)
                            : undefined;
                    if (replyTo) {
                        return {
                            ...st,
                            threads: threads.map((t) =>
                                t === replyTo
                                    ? {
                                          ...t,
                                          messages: [...t.messages, { ...message, threadId: t.id }],
                                          folders: t.folders.includes('sent') ? t.folders : [...t.folders, 'sent' as const],
                                          lastMessageAt: now,
                                          snippet: message.body.slice(0, 140),
                                      }
                                    : t,
                            ),
                        };
                    }
                    const newThread: MailThread = {
                        id: draft.id,
                        accountId: account!.id,
                        subject: draft.subject || '(no subject)',
                        snippet: message.body.slice(0, 140),
                        participants: `To: ${draft.to.map((c) => c.name || c.email).join(', ')}`,
                        lastMessageAt: now,
                        unread: false,
                        starred: false,
                        folders: ['sent'],
                        category: null,
                        labelIds: [],
                        hasAttachments: draft.attachments.length > 0,
                        messages: [{ ...message, threadId: draft.id }],
                    };
                    return { ...st, threads: [newThread, ...threads] };
                });
            });
            sending.set(draft.id, promise);
            return promise;
        },
    };
}

let demoStore: MailboxStore | null = null;

/** `?demo_accounts=N` seeds N simulated accounts for scalability checks. */
function initialDemoState(): MailboxState {
    const param = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('demo_accounts') : null;
    const n = param === null ? undefined : Math.max(0, Math.min(500, Number.parseInt(param, 10) || 0));
    return createDemoState(n);
}

export function getDemoStore(): MailboxStore {
    demoStore ??= createMailboxStore(initialDemoState());
    return demoStore;
}

/** Test helper: replace the shared demo store. */
export function setDemoStore(store: MailboxStore | null) {
    demoStore = store;
}

export function useDemoMailbox(store: MailboxStore = getDemoStore()): MailboxController {
    const state = useSyncExternalStore(store.subscribe, store.getState);
    // Controller identity is per store so send() de-duplication survives re-renders.
    const controller = useMemo(() => createController(store, store.getState()), [store]);
    return useMemo(() => ({ ...controller, state }), [controller, state]);
}

import { createDemoState } from '@/lib/mail/demo-data';
import { createMailboxStore, setDemoStore } from '@/lib/mail/demo-store';
import { resetServerMailbox } from '@/lib/mail/server-mailbox';
import Mail from '@/pages/mail';
import AccountsSettings from '@/pages/settings/accounts';
import MailSettings from '@/pages/settings/mail';
import type { ConnectionResult, Preferences } from '@/types';
import type { MailAccount, MailboxState, MailThread } from '@/types/mail';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountAvatar } from './account-avatar';

// Page props the server would share; tests switch between explicit demo mode and the real (server) mailbox.
const inertia = vi.hoisted(() => ({
    props: {} as Record<string, unknown>,
    router: { visit: vi.fn(), patch: vi.fn(), put: vi.fn(), post: vi.fn(), delete: vi.fn(), reload: vi.fn(), on: vi.fn() },
}));

vi.mock('@inertiajs/react', () => ({
    Head: () => null,
    usePage: () => ({ props: inertia.props }),
    useForm: (initial: Record<string, unknown>) => ({
        data: initial,
        setData: vi.fn(),
        patch: vi.fn(),
        processing: false,
        isDirty: false,
        recentlySuccessful: false,
        errors: {},
    }),
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- strip Inertia-only props before rendering <a>
    Link: ({ href, children, method: _m, as: _a, prefetch: _p, ...rest }: { href: string; children: ReactNode; [k: string]: unknown }) => (
        <a href={href} {...rest}>
            {children}
        </a>
    ),
    router: inertia.router,
}));

function setPageProps(props: {
    demo: boolean;
    accounts: MailAccount[];
    googleConfigured?: boolean;
    connection?: ConnectionResult | null;
    backgroundSync?: boolean;
    preferences?: Preferences | null;
}) {
    const { preferences = null, ...rest } = props;
    const mailbox = { googleConfigured: true, connection: null, ...rest };
    inertia.props = { mailbox, auth: { user: { id: 1, name: 'Alex Morgan', email: 'alex@example.com', role: 'member' } }, preferences };
}

function renderMail(state: MailboxState = createDemoState()) {
    const store = createMailboxStore(state);
    setDemoStore(store);
    const user = userEvent.setup();
    render(<Mail />);
    return { store, user };
}

const accountsNav = () => screen.getAllByRole('navigation', { name: 'Accounts' })[0];
const messageList = () => screen.getByRole('list', { name: 'Messages' });

beforeEach(() => {
    sessionStorage.clear();
    window.localStorage.clear();
    window.history.pushState({}, '', '/dashboard');
    setPageProps({ demo: true, accounts: [] });
    Object.values(inertia.router).forEach((fn) => fn.mockClear());
    resetServerMailbox();
    mockGmail(() => ({ body: EMPTY }));
});

/* ---- A synthetic Gmail-backed API (the browser only ever talks to the Laravel endpoints). ---- */

const COUNTS = { inbox: 3, drafts: 0, spam: 0, categories: { primary: 3, promotions: 0, social: 0, updates: 0, forums: 0 }, categoriesEnabled: true };
const EMPTY = { threads: [], nextPageToken: null, estimate: 0, partial: false, labels: [], counts: COUNTS };

type Answer = { status?: number; body: unknown; delay?: number };

function mockGmail(handler: (url: URL, init?: RequestInit) => Answer) {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), 'http://127.0.0.1');
        const answer = handler(url, init);
        if (answer.delay) await new Promise((r) => setTimeout(r, answer.delay));
        if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { 'Content-Type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
}

const row = (accountId: string, n: number, extra: Partial<MailThread> = {}): MailThread => ({
    id: `${accountId}:t${n}`,
    accountId,
    subject: `Synthetic subject ${accountId}-${n}`,
    snippet: `Synthetic snippet ${n}`,
    participants: `Sender ${n}`,
    lastMessageAt: '2026-11-30T10:00:00Z',
    unread: n % 2 === 1,
    starred: false,
    folders: ['inbox'],
    category: 'primary',
    labelIds: [],
    hasAttachments: false,
    messages: [],
    ...extra,
});

describe('mail dashboard', () => {
    it('collapses only rail accounts, preserves selection/order and saves the user preference', async () => {
        const { store, user } = renderMail();
        const nav = accountsNav();
        await user.click(within(nav).getByRole('button', { name: /^Personal ·/ }));
        const selected = store.getState().view.accountId;
        const order = store.getState().accounts.map((a) => a.id);
        const toggle = within(nav).getByRole('button', { name: 'Hide accounts' });
        const svg = toggle.querySelector('svg')!;
        expect(svg).toHaveAttribute('width', '24');
        expect(svg).toHaveAttribute('height', '24');
        expect(svg).toHaveAttribute('stroke-width', '2');
        expect(svg).toHaveAttribute('stroke-linecap', 'round');
        expect(
            [...svg.querySelectorAll('line')].map((l) => [l.getAttribute('x1'), l.getAttribute('x2'), l.getAttribute('y1'), l.getAttribute('y2')]),
        ).toEqual([
            ['4', '20', '6', '6'],
            ['4', '20', '12', '12'],
            ['4', '20', '18', '18'],
        ]);
        const request = mockGmail(() => ({ body: { saved: true } }));
        toggle.focus();
        await user.keyboard('{Enter}');
        expect(toggle).toHaveAttribute('aria-expanded', 'false');
        expect(toggle).toHaveAttribute('title', 'Show accounts');
        expect(within(nav).queryByRole('button', { name: /^Personal ·/ })).not.toBeInTheDocument();
        expect(within(nav).getByRole('button', { name: 'Add another Google account' })).toBeEnabled();
        expect(store.getState().view.accountId).toBe(selected);
        expect(store.getState().accounts.map((a) => a.id)).toEqual(order);
        expect(request).toHaveBeenCalledWith(
            '/settings/preferences',
            expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ accountRailCollapsed: true }) }),
        );
        expect(inertia.router.visit).not.toHaveBeenCalled();
        await user.click(toggle);
        expect(toggle).toHaveAttribute('aria-expanded', 'true');
        expect(within(nav).getByRole('button', { name: /^Personal ·/ })).toHaveAttribute('aria-current', 'true');
        expect(store.getState().accounts.map((a) => a.id)).toEqual(order);
    });

    it('starts collapsed from the server preference', () => {
        inertia.props.preferences = { accountRailCollapsed: true, privacy: { blockRemoteImages: true, loadAccountAvatars: false } };
        renderMail();
        expect(within(accountsNav()).getByRole('button', { name: 'Show accounts' })).toHaveAttribute('aria-expanded', 'false');
        expect(within(accountsNav()).queryByRole('button', { name: /^Work ·/ })).not.toBeInTheDocument();
    });

    it('restores the rail and reports a failed preference save', async () => {
        const { user } = renderMail();
        mockGmail(() => ({ status: 500, body: { message: 'Synthetic failure' } }));
        await user.click(within(accountsNav()).getByRole('button', { name: 'Hide accounts' }));
        await waitFor(() => expect(within(accountsNav()).getByRole('button', { name: 'Hide accounts' })).toBeEnabled());
        expect(screen.getByRole('alert')).toHaveTextContent('Could not save the account sidebar preference');
    });

    it('changes advanced account filters without submitting or closing the search form', async () => {
        const { user } = renderMail();
        await user.click(screen.getByRole('button', { name: 'Advanced search' }));
        const dialog = screen.getByRole('dialog', { name: 'Advanced search' });
        await user.type(within(dialog).getByLabelText('From'), 'sender@example.test');
        await user.click(within(dialog).getByRole('button', { name: 'Clear selections' }));
        expect(dialog).toBeInTheDocument();
        expect(within(dialog).getByLabelText('From')).toHaveValue('sender@example.test');
        await user.click(within(dialog).getByRole('button', { name: 'All accounts' }));
        expect(dialog).toBeInTheDocument();
        await user.click(within(dialog).getByRole('button', { name: 'Reset' }));
        expect(within(dialog).getByLabelText('From')).toHaveValue('');
    });
    it('shows the Work inbox first and switches accounts from the rail', async () => {
        const { user } = renderMail();
        expect(within(messageList()).getByText('Website refresh — ready for your eyes')).toBeInTheDocument();

        await user.click(within(accountsNav()).getByRole('button', { name: /^Personal ·/ }));

        const list = messageList();
        expect(within(list).getByText('Sunday dinner at ours?')).toBeInTheDocument();
        expect(within(list).queryByText('Website refresh — ready for your eyes')).not.toBeInTheDocument();
        expect(within(accountsNav()).getByRole('button', { name: /^Personal ·/ })).toHaveAttribute('aria-current', 'true');
    });

    it('unified view mixes accounts and labels each row with its account', async () => {
        const { user } = renderMail();
        await user.click(within(accountsNav()).getByRole('button', { name: /^All accounts/ }));
        const list = messageList();
        expect(within(list).getByText('Website refresh — ready for your eyes')).toBeInTheDocument();
        expect(within(list).getByText('Sunday dinner at ours?')).toBeInTheDocument();
        expect(within(list).getAllByText(/Work · .*gmail.example/).length).toBeGreaterThan(0);
        expect(within(list).getAllByText(/Personal · .*gmail.example/).length).toBeGreaterThan(0);
    });

    it('opens the switcher, filters a long account list and closes with Escape', async () => {
        const state = createDemoState(50);
        const { user } = renderMail(state);
        expect(within(accountsNav()).getAllByRole('button', { name: /^Account \d+ ·/ })).toHaveLength(50);

        await user.click(screen.getByRole('button', { name: /^Switch account/ }));
        const dialog = screen.getByRole('dialog', { name: 'Your accounts' });
        await user.type(within(dialog).getByRole('textbox', { name: 'Search accounts' }), 'Account 37');
        const options = within(dialog).getAllByRole('button', { name: /Account 37/ });
        expect(options).toHaveLength(1);

        await user.click(options[0]);
        expect(screen.queryByRole('dialog', { name: 'Your accounts' })).not.toBeInTheDocument();
        expect(screen.getAllByText('demo.account37@gmail.example').length).toBeGreaterThan(0);

        await user.click(screen.getByRole('button', { name: /^Switch account/ }));
        await user.keyboard('{Escape}');
        expect(screen.queryByRole('dialog', { name: 'Your accounts' })).not.toBeInTheDocument();
        await waitFor(() => expect(screen.getByRole('button', { name: /^Switch account/ })).toHaveFocus());
    });

    it('replies from the account that received the message, even from the unified view', async () => {
        const { user } = renderMail();
        await user.click(within(accountsNav()).getByRole('button', { name: /^All accounts/ }));
        await user.click(within(messageList()).getByText('Sunday dinner at ours?'));

        expect(screen.getByRole('heading', { level: 1, name: 'Sunday dinner at ours?' })).toBeInTheDocument();
        expect(screen.getByText(/Received in Personal/)).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'Reply' }));
        const compose = screen.getByRole('dialog');
        expect(within(compose).getByRole('combobox', { name: 'Sending account' })).toHaveTextContent('alex.personal@gmail.example');
        expect(within(compose).getByText('Emma Williams')).toBeInTheDocument();
    });

    it('composes from the selected account and simulates sending', async () => {
        const { user } = renderMail();
        await user.click(within(accountsNav()).getByRole('button', { name: /^Studio ·/ }));
        await user.click(screen.getAllByRole('button', { name: 'Compose' })[0]);

        const compose = screen.getByRole('dialog', { name: 'New message' });
        expect(within(compose).getByRole('combobox', { name: 'Sending account' })).toHaveTextContent('hello.northstudio@gmail.example');

        await user.click(within(compose).getByRole('button', { name: /^Send/ }));
        expect(within(compose).getByRole('alert')).toHaveTextContent('Add at least one recipient.');

        await user.type(within(compose).getByLabelText('To'), 'not an email{Enter}');
        expect(within(compose).getByText(/is not a valid email address/)).toBeInTheDocument();
        await user.clear(within(compose).getByLabelText('To'));
        await user.type(within(compose).getByLabelText('To'), 'Priya <priya@clientco.example>{Enter}');
        await user.type(within(compose).getByLabelText('Subject'), 'Moodboard');
        await user.click(within(compose).getByRole('button', { name: /^Send/ }));
        // A summary to confirm before anything is sent.
        const confirm = within(compose).getByRole('alertdialog', { name: 'Send this message?' });
        expect(confirm).toHaveTextContent('hello.northstudio@gmail.example');
        expect(confirm).toHaveTextContent('priya@clientco.example');
        await user.click(within(confirm).getByRole('button', { name: 'Send now' }));

        const sent = await screen.findByRole('dialog', { name: 'Message sent' }, { timeout: 3000 });
        expect(within(sent).getByText('Demo mode · No email was sent.')).toBeInTheDocument();
    });

    it('adds a demo account and blocks duplicates', async () => {
        const { user, store } = renderMail();
        await user.click(within(accountsNav()).getByRole('button', { name: 'Add another Google account' }));
        await user.click(screen.getByRole('button', { name: 'Continue with Google' }));
        await user.type(screen.getByLabelText('Gmail address'), 'alex.personal@gmail.example');
        await user.click(screen.getByRole('button', { name: 'Add demo account' }));
        expect(screen.getByRole('alert')).toHaveTextContent('already connected');

        await user.clear(screen.getByLabelText('Gmail address'));
        await user.type(screen.getByLabelText('Gmail address'), 'new.inbox@gmail.example');
        await user.type(screen.getByLabelText('Nickname (optional)'), 'Newsletters');
        await user.click(screen.getByRole('button', { name: 'Add demo account' }));

        expect(store.getState().accounts).toHaveLength(6);
        expect(within(accountsNav()).getByRole('button', { name: /^Newsletters ·/ })).toHaveAttribute('aria-current', 'true');
    });

    it('navigates folders and category tabs by keyboard', async () => {
        const { user } = renderMail();
        const primary = screen.getByRole('tab', { name: /Primary/ });
        primary.focus();
        await user.keyboard('{ArrowRight}');
        expect(screen.getByRole('tab', { name: /Promotions/ })).toHaveAttribute('aria-selected', 'true');
        expect(within(messageList()).getByText('10 layout ideas for calmer dashboards')).toBeInTheDocument();

        await user.click(within(screen.getByRole('navigation', { name: 'Folders' })).getByRole('button', { name: /Spam/ }));
        expect(screen.getByRole('heading', { level: 1, name: 'Spam' })).toBeInTheDocument();
        expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    });

    it('debounces search and shows results across accounts', async () => {
        const { user, store } = renderMail();
        await user.click(within(accountsNav()).getByRole('button', { name: /^All accounts/ }));
        const box = screen.getAllByRole('searchbox', { name: 'Search mail' })[0];
        await user.type(box, 'has:attachment');
        expect(store.getState().view.query).toBe('');
        await act(() => new Promise((r) => setTimeout(r, 350)));
        expect(store.getState().view.query).toBe('has:attachment');
        expect(screen.getByRole('heading', { level: 1, name: 'Search results' })).toBeInTheDocument();
        expect(within(messageList()).getByText('Proofs for the poster series')).toBeInTheDocument();
    });

    it('shows the onboarding state when no accounts are connected', () => {
        renderMail(createDemoState(0));
        expect(screen.getByRole('heading', { name: 'Connect your first Gmail account' })).toBeInTheDocument();
    });

    it('flags accounts with expired authorization', async () => {
        const { user } = renderMail();
        await user.click(within(accountsNav()).getByRole('button', { name: /^Side project ·.*Reconnect required/ }));
        expect(screen.getByRole('alert')).toHaveTextContent('Google authorization expired');
    });
});

const serverAccount = (id: string, nickname: string, extra: Partial<MailAccount> = {}): MailAccount => ({
    id,
    provider: 'gmail',
    email: `${nickname.toLowerCase()}@gmail.example`,
    name: 'Alex Morgan',
    nickname,
    color: 'violet',
    icon: 'briefcase',
    avatarUrl: null,
    status: 'connected',
    statusMessage: null,
    unreadCount: 0,
    lastSyncedAt: null,
    isDefault: false,
    signature: '',
    ...extra,
});

describe('real mailbox (demo mode off)', () => {
    it('does not revalidate provider endpoints on a timer or focus while server synchronization is disabled', async () => {
        vi.useFakeTimers();
        try {
            let reads = 0;
            setPageProps({ demo: false, backgroundSync: false, accounts: [serverAccount('1', 'Work')] });
            mockGmail((url) => {
                if (url.pathname === '/mail/sync-status')
                    return { body: { accounts: [], notifications: [], unseen: 0, latestId: 0, quiet: false, available: false } };
                reads++;
                return { body: { ...EMPTY, threads: [row('1', 1)] } };
            });
            render(<Mail />);
            await act(async () => {
                await vi.advanceTimersByTimeAsync(100);
            });
            const initial = reads;
            expect(initial).toBeGreaterThan(0);
            await act(async () => {
                await vi.advanceTimersByTimeAsync(61_000);
                window.dispatchEvent(new Event('focus'));
                await vi.advanceTimersByTimeAsync(100);
            });
            expect(reads).toBe(initial);
        } finally {
            vi.useRealTimers();
        }
    });
    it('uses the chosen icon without rendering a Google image when account photos are disabled', () => {
        setPageProps({ demo: false, accounts: [] });
        inertia.props.preferences = { privacy: { loadAccountAvatars: false } };
        const account = serverAccount('1', 'Work', { avatarUrl: 'https://example.test/synthetic-avatar.png' });
        const { container, rerender } = render(<AccountAvatar account={account} />);
        expect(container.querySelector('img')).toBeNull();
        expect(container.querySelector('svg')).not.toBeNull();
        inertia.props.preferences = { privacy: { loadAccountAvatars: true } };
        rerender(<AccountAvatar account={account} />);
        expect(container.querySelector('img')).toHaveAttribute('referrerpolicy', 'no-referrer');
    });
    it('reports signature success only after the server confirms and exposes validation failures', async () => {
        setPageProps({
            demo: false,
            accounts: [serverAccount('1', 'Work', { isDefault: true })],
            preferences: {
                theme: 'light',
                timezone: 'UTC',
                notifications: {
                    newMail: true,
                    onlyPrimary: true,
                    sound: false,
                    desktop: false,
                    hideSender: false,
                    hideSubject: false,
                    quietHours: false,
                    quietStart: '22:00',
                    quietEnd: '07:00',
                },
                privacy: { blockRemoteImages: true },
                sync: { enabled: false, seconds: 60 },
            },
        });
        mockGmail(() => ({ body: EMPTY }));
        const user = userEvent.setup();
        render(<MailSettings />);
        await user.type(screen.getByRole('textbox', { name: 'Signature' }), 'Synthetic signature');
        await user.click(screen.getByRole('button', { name: 'Save signature' }));
        expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
        expect(screen.queryByText('Saved.')).not.toBeInTheDocument();
        let options = inertia.router.patch.mock.calls.at(-1)![2] as { onError(e: Record<string, string>): void; onSuccess(): void; onFinish(): void };
        act(() => {
            options.onError({ signature: 'Signature rejected.' });
            options.onFinish();
        });
        expect(screen.getByRole('alert')).toHaveTextContent('Signature rejected.');
        expect(screen.queryByText('Saved.')).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Save signature' }));
        options = inertia.router.patch.mock.calls.at(-1)![2];
        act(() => {
            options.onSuccess();
            options.onFinish();
        });
        expect(screen.getByText('Saved.')).toBeInTheDocument();
    });
    it('shows the read-only default account and an actionable sending warning', () => {
        setPageProps({
            demo: false,
            accounts: [serverAccount('1', 'Work', { isDefault: true, canModify: false })],
            preferences: {
                theme: 'light',
                timezone: 'UTC',
                notifications: {
                    newMail: true,
                    onlyPrimary: true,
                    sound: false,
                    desktop: false,
                    hideSender: false,
                    hideSubject: false,
                    quietHours: false,
                    quietStart: '22:00',
                    quietEnd: '07:00',
                },
                privacy: { blockRemoteImages: true },
                sync: { enabled: false, seconds: 60 },
            },
        });
        mockGmail(() => ({ body: EMPTY }));
        render(<MailSettings />);
        expect(screen.getByRole('combobox', { name: 'Default sending account' })).toHaveTextContent('Work');
        expect(screen.getByText(/The default account cannot send yet/)).toBeInTheDocument();
        expect(screen.getByRole('combobox', { name: 'Timezone' })).toHaveTextContent('UTC');
    });

    it('requires cache confirmation and keeps server cleanup errors visible', async () => {
        setPageProps({ demo: false, accounts: [serverAccount('1', 'Work')] });
        mockGmail(() => ({ body: EMPTY }));
        const user = userEvent.setup();
        render(<AccountsSettings />);
        await user.click(within(screen.getByRole('list', { name: 'Connected accounts' })).getByRole('button', { name: 'Edit' }));
        expect(screen.getByLabelText('Connection diagnostics for Work')).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Clear local cache' }));
        const dialog = screen.getByRole('dialog', { name: 'Clear local cache for Work?' });
        expect(within(dialog).getByText(/Credentials, settings, drafts/)).toBeInTheDocument();
        await user.click(within(dialog).getByRole('button', { name: 'Clear local cache' }));
        expect(inertia.router.post).toHaveBeenCalledWith('/email-accounts/1/cache', { confirm: true }, expect.anything());
        const options = inertia.router.post.mock.calls.at(-1)![2] as { onError(e: Record<string, string>): void; onFinish(): void };
        act(() => {
            options.onError({ cache: 'This account is syncing. Try again shortly.' });
            options.onFinish();
        });
        expect(within(dialog).getByRole('alert')).toHaveTextContent('This account is syncing.');
        await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('renders database bootstrap rows immediately without a skeleton while checking stale data', async () => {
        setPageProps({ demo: false, accounts: [serverAccount('1', 'Work')] });
        (inertia.props.mailbox as Record<string, unknown>).cached = {
            pages: { '1': { threads: [row('1', 1)], lastSyncedAt: '2026-12-03T10:00:00Z' } },
            counts: { '1': COUNTS },
            health: [{ id: '1', status: 'ready' }],
        };
        mockGmail((url) =>
            url.pathname.endsWith('/labels')
                ? { body: { labels: [], counts: COUNTS } }
                : { delay: 80, body: { threads: [row('1', 1)], nextPageToken: null, estimate: 1, partial: false } },
        );
        window.history.replaceState({}, '', '/dashboard#/all');
        render(<Mail />);
        expect(screen.getByText('Synthetic subject 1-1')).toBeInTheDocument();
        expect(screen.queryByRole('status', { name: 'Loading messages' })).not.toBeInTheDocument();
        await waitFor(() => expect(screen.getByText('Syncing…')).toBeInTheDocument());
        await waitFor(() => expect(screen.queryByText('Syncing…')).not.toBeInTheDocument());
    });
    it('rebuilds unified membership and clears the reader when its account is removed or disconnected', async () => {
        mockGmail((url) => {
            const id = url.pathname.split('/')[3];
            if (url.pathname.endsWith('/labels')) return { body: { labels: [], counts: COUNTS } };
            if (url.pathname.endsWith('/threads/t1')) return { body: row(id, 1) };
            return { body: { threads: [row(id, 1)], nextPageToken: null, estimate: 1, partial: false } };
        });
        const first = serverAccount('1', 'Work');
        setPageProps({ demo: false, accounts: [first, serverAccount('2', 'Personal')] });
        window.history.replaceState({}, '', '/dashboard#/all');
        const user = userEvent.setup();
        const mounted = render(<Mail />);
        await waitFor(() => expect(within(messageList()).getAllByRole('listitem')).toHaveLength(2));
        await user.click(within(messageList()).getByText('Synthetic subject 2-1'));
        await screen.findByRole('heading', { name: 'Synthetic subject 2-1' });
        setPageProps({ demo: false, accounts: [first] });
        mounted.rerender(<Mail />);
        await waitFor(() => expect(within(messageList()).getAllByRole('listitem')).toHaveLength(1));
        expect(screen.queryByRole('heading', { name: 'Synthetic subject 2-1' })).not.toBeInTheDocument();
        setPageProps({ demo: false, accounts: [{ ...first, status: 'disconnected' }, serverAccount('3', 'Studio')] });
        mounted.rerender(<Mail />);
        expect(await screen.findByText('Synthetic subject 3-1')).toBeInTheDocument();
        expect(within(messageList()).queryByText('Synthetic subject 1-1')).not.toBeInTheDocument();
    });
    it('offers reconnect for a unified account whose authorization expired on the server', async () => {
        mockGmail((url) => {
            if (url.pathname.endsWith('/labels')) return { body: { labels: [], counts: COUNTS } };
            const id = url.pathname.split('/')[3];
            return id === '2'
                ? { status: 409, body: { message: 'Reconnect required', reason: 'reauth_required' } }
                : { body: { threads: [row(id, 1)], nextPageToken: null, estimate: 1, partial: false } };
        });
        setPageProps({ demo: false, accounts: [serverAccount('1', 'Work'), serverAccount('2', 'Personal')] });
        window.history.replaceState({}, '', '/dashboard#/all');
        const user = userEvent.setup();
        render(<Mail />);
        await user.click(await screen.findByRole('button', { name: 'Reconnect account' }));
        expect(inertia.router.post).toHaveBeenCalledWith('/email-accounts/2/reconnect', {}, expect.anything());
        expect(within(messageList()).getAllByRole('listitem')).toHaveLength(1);
    });
    it('keeps a directly loaded unified search hash instead of replacing it with the initial account', async () => {
        mockGmail((url) => {
            const id = url.pathname.split('/')[3];
            return url.pathname.endsWith('/labels')
                ? { body: { labels: [], counts: COUNTS } }
                : { delay: 30, body: { threads: [row(id, 1)], nextPageToken: null, estimate: 1, partial: false } };
        });
        setPageProps({ demo: false, accounts: [serverAccount('1', 'Work', { isDefault: true }), serverAccount('2', 'Personal')] });
        window.history.replaceState({}, '', '/dashboard#/all/search/is%3Aunread');
        render(<Mail />);
        await waitFor(() => expect(within(messageList()).getAllByRole('listitem')).toHaveLength(2));
        expect(window.location.hash).toBe('#/all/search/is%3Aunread');
        expect(screen.getByRole('heading', { name: 'Search results' })).toBeInTheDocument();
    });

    it('merges real account streams, sums counters and filters accounts without losing identity', async () => {
        const calls = mockGmail((url, init) => {
            const id = url.pathname.split('/')[3];
            if (url.pathname.endsWith('/labels')) return { body: { labels: [], counts: COUNTS } };
            const request = JSON.parse(String(init?.body ?? '{}'));
            const start = Number(request.pageToken ?? 0);
            return {
                body: {
                    threads: Array.from({ length: 20 }, (_, n) =>
                        row(id, start + n, { lastMessageAt: new Date(1800000000000 - ((start + n) * 2 + Number(id)) * 1000).toISOString() }),
                    ),
                    nextPageToken: start < 40 ? String(start + 20) : null,
                    estimate: 60,
                    partial: false,
                },
            };
        });
        setPageProps({ demo: false, accounts: [serverAccount('1', 'Work', { isDefault: true }), serverAccount('2', 'Personal')] });
        window.location.hash = '#/all';
        const user = userEvent.setup();
        render(<Mail />);
        await waitFor(() => expect(within(messageList()).getAllByRole('listitem')).toHaveLength(50));
        expect(screen.getByText('6 unread in this view')).toBeInTheDocument();
        expect(within(messageList()).getAllByText(/Personal · personal@gmail.example/).length).toBeGreaterThan(0);
        await user.click(screen.getByRole('button', { name: 'Older' }));
        await waitFor(() => expect(screen.getByText(/51–100 of/)).toBeInTheDocument());
        expect(calls.mock.calls.some(([url]) => String(url).endsWith('/threads/search'))).toBe(true);
        await user.click(screen.getByRole('button', { name: 'Accounts · All' }));
        await user.click(screen.getByRole('checkbox', { name: 'Include Personal' }));
        await user.click(screen.getByRole('button', { name: 'Done' }));
        await waitFor(() => expect(within(messageList()).queryByText(/Personal · personal@gmail.example/)).not.toBeInTheDocument());
        expect(JSON.parse(window.localStorage.getItem('mail.account-filter.1')!)).toEqual(['1']);
    });

    it('shows independent failures, retries one account and keeps newer query results', async () => {
        let fail = true;
        const calls = mockGmail((url, init) => {
            const id = url.pathname.split('/')[3];
            if (url.pathname.endsWith('/labels')) return { body: { labels: [], counts: COUNTS } };
            const request = JSON.parse(String(init?.body ?? '{}'));
            if (id === '2' && fail) return { status: 503, body: { message: 'Synthetic rate limit', reason: 'temporary' } };
            return {
                delay: request.q === 'old' ? 100 : 0,
                body: { threads: [row(id, 1, { subject: request.q ?? 'Synthetic unified' })], nextPageToken: null, estimate: 1, partial: false },
            };
        });
        setPageProps({ demo: false, accounts: [serverAccount('1', 'Work'), serverAccount('2', 'Personal')] });
        window.location.hash = '#/all/search/is%3Aunread';
        const user = userEvent.setup();
        render(<Mail />);
        expect(await screen.findByText('Personal: Synthetic rate limit')).toBeInTheDocument();
        expect(screen.getByText(/Results and unread counts may be incomplete/)).toBeInTheDocument();
        const before = calls.mock.calls.filter(([u]) => String(u).includes('/1/threads/search')).length;
        fail = false;
        await user.click(screen.getByRole('button', { name: 'Retry account' }));
        await waitFor(() => expect(within(messageList()).getAllByRole('listitem')).toHaveLength(2));
        expect(calls.mock.calls.filter(([u]) => String(u).includes('/1/threads/search'))).toHaveLength(before);
        await act(async () => {
            window.location.hash = '#/all/search/old';
            await new Promise((r) => setTimeout(r, 20));
        });
        expect(calls.mock.calls.some(([, init]) => String(init?.body).includes('"q":"old"'))).toBe(true);
        await act(async () => {
            window.location.hash = '#/all/search/new';
            await new Promise((r) => setTimeout(r, 20));
        });
        await waitFor(() => expect(within(messageList()).getAllByText('new')).toHaveLength(2));
        await act(() => new Promise((r) => setTimeout(r, 150)));
        expect(within(messageList()).queryByText('old')).not.toBeInTheDocument();
    });

    it('groups mixed-account actions, preserves read-only rows and rolls back provider failures', async () => {
        const calls = mockGmail((url) => {
            const id = url.pathname.split('/')[3];
            if (url.pathname.endsWith('/labels')) return { body: { labels: [], counts: COUNTS } };
            if (url.pathname.endsWith('/actions'))
                return id === '2'
                    ? { status: 503, body: { message: 'Synthetic failure' } }
                    : { body: { results: [{ id: `${id}:t1`, ok: true, folders: [] }], succeeded: 1, failed: 0 } };
            return { body: { threads: [row(id, 1)], nextPageToken: null, estimate: 1, partial: false } };
        });
        setPageProps({
            demo: false,
            accounts: [
                serverAccount('1', 'Work', { canModify: true }),
                serverAccount('2', 'Personal', { canModify: true }),
                serverAccount('3', 'Read only', { canModify: false }),
            ],
        });
        window.location.hash = '#/all';
        const user = userEvent.setup();
        render(<Mail />);
        await waitFor(() => expect(within(messageList()).getAllByRole('listitem')).toHaveLength(3));
        await user.click(screen.getByRole('button', { name: 'Select all on this page' }));
        await user.click(screen.getByRole('button', { name: 'Archive' }));
        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Read only'));
        expect(within(messageList()).queryByText('Synthetic subject 1-1')).not.toBeInTheDocument();
        expect(within(messageList()).getByText('Synthetic subject 2-1')).toBeInTheDocument();
        expect(within(messageList()).getByText('Synthetic subject 3-1')).toBeInTheDocument();
        const writes = calls.mock.calls.filter(([u]) => String(u).endsWith('/actions'));
        expect(writes).toHaveLength(2);
        expect(writes.every(([, init]) => JSON.parse(String(init?.body)).threadIds[0] === 't1')).toBe(true);
    });

    it('shows the genuine empty state with no sample data when no Gmail account is connected', () => {
        setPageProps({ demo: false, accounts: [] });
        render(<Mail />);

        expect(screen.getByRole('heading', { name: 'Connect your first Gmail account' })).toBeInTheDocument();
        expect(screen.queryByText('Website refresh — ready for your eyes')).not.toBeInTheDocument();
        expect(screen.queryByText(/Demo/)).not.toBeInTheDocument();
    });

    it('explains the permissions and hands off to Google from the Add account dialog', async () => {
        setPageProps({ demo: false, accounts: [] });
        const user = userEvent.setup();
        render(<Mail />);

        await user.click(within(accountsNav()).getByRole('button', { name: 'Add another Google account' }));
        expect(screen.getByText('Read, send and organize your Gmail messages (labels, archive, trash)')).toBeInTheDocument();
        expect(screen.getByText(/never deletes mail permanently/)).toBeInTheDocument();
        expect(screen.queryByLabelText('Gmail address')).not.toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'Continue with Google' }));
        expect(inertia.router.post).toHaveBeenCalledWith('/email-accounts/google', {}, expect.anything());
        expect(screen.getByRole('button', { name: 'Opening Google…' })).toBeDisabled();
    });

    it('shows a configuration-required state when Google is not set up', async () => {
        setPageProps({ demo: false, accounts: [], googleConfigured: false });
        const user = userEvent.setup();
        render(<Mail />);

        await user.click(screen.getByRole('button', { name: 'Connect a Gmail account' }));
        expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeDisabled();
        expect(screen.getByText(/not set up on this server/)).toBeInTheDocument();
        expect(inertia.router.post).not.toHaveBeenCalled();
    });

    it('reports a failed connection without adding anything', () => {
        const message = 'Gmail access was not granted. On the Google screen, keep the Gmail permission checked to connect this account.';
        setPageProps({ demo: false, accounts: [], connection: { status: 'error', reason: 'insufficient_scope', message } });
        render(<Mail />);

        expect(screen.getByRole('alert')).toHaveTextContent(message);
        expect(screen.getByRole('heading', { name: 'Connect your first Gmail account' })).toBeInTheDocument();
    });

    it('loads the selected account from Gmail page by page, read-only, with no fake mail', async () => {
        const fetchMock = mockGmail((url) => {
            if (url.pathname.endsWith('/labels')) return { body: { labels: [], counts: COUNTS } };
            const account = url.pathname.split('/')[3];
            const page = url.searchParams.get('pageToken') ? 2 : 1;
            const rows = Array.from({ length: page === 1 ? 50 : 10 }, (_, i) => row(account, (page - 1) * 50 + i + 1));
            return { body: { threads: rows, nextPageToken: page === 1 ? 'next' : null, estimate: 60, partial: false } };
        });
        setPageProps({
            demo: false,
            accounts: [
                serverAccount('1', 'Work', { isDefault: true, avatarUrl: 'https://lh3.googleusercontent.example/a/w', canModify: false }),
                serverAccount('2', 'Personal', { canModify: false }),
            ],
            connection: { status: 'connected', accountId: '2', message: 'personal@gmail.example is connected.' },
        });
        const user = userEvent.setup();
        render(<Mail />);

        // The newly connected account is selected, and only its mail is requested.
        expect(within(accountsNav()).getByRole('button', { name: /^Personal ·/ })).toHaveAttribute('aria-current', 'true');
        expect(await screen.findByText('Synthetic subject 2-1')).toBeInTheDocument();
        expect(within(messageList()).getAllByRole('listitem')).toHaveLength(50);
        const listCalls = fetchMock.mock.calls.map(([u]) => String(u)).filter((u) => u.includes('/threads'));
        expect(listCalls.at(-1)).toBe('/mail/accounts/2/threads?folder=inbox&category=primary');
        expect(screen.getByText(/1–50 of about 60/)).toBeInTheDocument();
        expect(screen.queryByText('Website refresh — ready for your eyes')).not.toBeInTheDocument();
        // Gmail's own unread counter, not a count of loaded rows (25 of the 50 rows are unread).
        expect(screen.getByText('3 unread in this view')).toBeInTheDocument();
        // Mailbox changes are disabled with the reason, not faked.
        expect(within(messageList()).getAllByRole('button', { name: 'Star' })[0]).toBeDisabled();

        await user.click(screen.getByRole('button', { name: 'Older' }));
        expect(await screen.findByText('Synthetic subject 2-60')).toBeInTheDocument();
        expect(fetchMock.mock.calls.some(([u]) => String(u).includes('pageToken=next'))).toBe(true);

        await user.click(within(accountsNav()).getByRole('button', { name: /^Work ·/ }));
        expect(await screen.findByText('Synthetic subject 1-1')).toBeInTheDocument();
        expect(screen.queryByText('Synthetic subject 2-1')).not.toBeInTheDocument();
    });

    it('drops a slow answer for an account the user already left', async () => {
        mockGmail((url) => {
            if (url.pathname.endsWith('/labels')) return { body: { labels: [], counts: COUNTS } };
            const account = url.pathname.split('/')[3];
            return { body: { threads: [row(account, 1)], nextPageToken: null, estimate: 1, partial: false }, delay: account === '1' ? 80 : 0 };
        });
        setPageProps({ demo: false, accounts: [serverAccount('1', 'Work', { isDefault: true }), serverAccount('2', 'Personal')] });
        const user = userEvent.setup();
        render(<Mail />);

        await user.click(within(accountsNav()).getByRole('button', { name: /^Personal ·/ }));
        expect(await screen.findByText('Synthetic subject 2-1')).toBeInTheDocument();
        await act(() => new Promise((r) => setTimeout(r, 120)));
        expect(screen.getByText('Synthetic subject 2-1')).toBeInTheDocument();
        expect(screen.queryByText('Synthetic subject 1-1')).not.toBeInTheDocument();
    });

    it('opens a conversation in a sandboxed frame, keeps images blocked until asked, and goes back with history', async () => {
        const thread = (images: boolean) => ({
            ...row('1', 1),
            messages: [
                {
                    id: '1:m1',
                    threadId: '1:t1',
                    accountId: '1',
                    from: { name: 'Sender 1', email: 'sender@example.test' },
                    to: [{ name: '', email: 'work@gmail.example' }],
                    cc: [],
                    date: '2026-11-30T10:00:00Z',
                    body: 'Plain version',
                    html: images ? '<p>Hello</p><img src="https://img.example/a.png">' : '<p>Hello</p><img>',
                    remoteImages: images ? 0 : 1,
                    attachments: [{ id: '77', filename: 'report.pdf', mimeType: 'application/pdf', size: 2048 }],
                },
            ],
        });
        const fetchMock = mockGmail((url) => {
            if (url.pathname.endsWith('/labels')) return { body: { labels: [], counts: COUNTS } };
            if (url.pathname.endsWith('/threads/t1')) return { body: thread(url.searchParams.get('images') === '1') };
            return { body: { threads: [row('1', 1)], nextPageToken: null, estimate: 1, partial: false } };
        });
        setPageProps({ demo: false, accounts: [serverAccount('1', 'Work', { isDefault: true, canModify: false })] });
        const user = userEvent.setup();
        render(<Mail />);

        await user.click(await screen.findByText('Synthetic subject 1-1'));
        const frame = await screen.findByTitle('Message from Sender 1');
        expect(frame).toHaveAttribute('sandbox', 'allow-same-origin allow-popups allow-popups-to-escape-sandbox');
        expect(frame.getAttribute('srcdoc')).toContain('img-src data:;');
        expect(frame.getAttribute('srcdoc')).not.toContain('img.example');
        expect(window.location.hash).toBe('#/1/inbox/primary/t/t1');
        expect(screen.getByText(/Opening this conversation did not mark it as read/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Reply' })).toBeDisabled();

        await user.click(screen.getByRole('button', { name: 'Load images' }));
        await screen.findByText((_, el) => el?.tagName === 'IFRAME' && (el.getAttribute('srcdoc') ?? '').includes('img.example'));
        expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/threads/t1?images=1'))).toBe(true);

        await user.click(screen.getByRole('button', { name: /report\.pdf/ }));
        expect(screen.getByRole('link', { name: 'Download' })).toHaveAttribute('href', '/mail/accounts/1/attachments/77');

        // Browser Back returns to the list without reloading it.
        await user.keyboard('{Escape}');
        act(() => {
            window.location.hash = '#/1/inbox/primary';
            window.dispatchEvent(new HashChangeEvent('hashchange'));
        });
        expect(await screen.findByRole('list', { name: 'Messages' })).toBeInTheDocument();
        expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('/threads?'))).toHaveLength(1);
    });

    it('shows a Gmail failure with a retry and keeps other accounts usable', async () => {
        mockGmail((url) => {
            if (url.pathname.endsWith('/labels')) return { body: { labels: [], counts: COUNTS } };
            return url.pathname.includes('/accounts/1/')
                ? { status: 503, body: { message: 'Gmail is busy or unreachable right now. Please try again in a moment.', reason: 'temporary' } }
                : { body: { threads: [row('2', 1)], nextPageToken: null, estimate: 1, partial: false } };
        });
        setPageProps({ demo: false, accounts: [serverAccount('1', 'Work', { isDefault: true }), serverAccount('2', 'Personal')] });
        const user = userEvent.setup();
        render(<Mail />);

        expect(await screen.findByText("Couldn't load Work")).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
        await user.click(within(accountsNav()).getByRole('button', { name: /^Personal ·/ }));
        expect(await screen.findByText('Synthetic subject 2-1')).toBeInTheDocument();
    });

    it('reconnects an account that needs it through Google', async () => {
        setPageProps({
            demo: false,
            accounts: [
                serverAccount('1', 'Work', { isDefault: true }),
                serverAccount('2', 'Side', { status: 'reauth_required', statusMessage: 'Expired.' }),
            ],
        });
        const user = userEvent.setup();
        render(<Mail />);

        await user.click(within(accountsNav()).getByRole('button', { name: /^Side ·/ }));
        await user.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Reconnect' }));
        expect(inertia.router.post).toHaveBeenCalledWith('/email-accounts/2/reconnect', {}, expect.anything());
    });

    it('lists the server accounts, saves order and default, and confirms before disconnecting', async () => {
        setPageProps({ demo: false, accounts: [serverAccount('1', 'Work', { isDefault: true }), serverAccount('2', 'Personal')] });
        const user = userEvent.setup();
        render(<AccountsSettings />);

        const list = screen.getByRole('list', { name: 'Connected accounts' });
        expect(within(list).getByText('work@gmail.example · Gmail')).toBeInTheDocument();
        expect(within(list).getAllByText('Connected · Mailbox not synchronized yet')).toHaveLength(2);

        await user.click(within(list).getByRole('button', { name: 'Move Personal up' }));
        expect(inertia.router.put).toHaveBeenCalledWith('/email-accounts/order', { ids: ['2', '1'] }, expect.anything());

        await user.click(within(list).getAllByRole('button', { name: /^Edit/ })[0]);
        await user.click(screen.getByRole('button', { name: 'Make default' }));
        expect(inertia.router.post).toHaveBeenCalledWith('/email-accounts/2/default', {}, expect.anything());

        await user.click(screen.getByRole('button', { name: 'Disconnect' }));
        const dialog = screen.getByRole('dialog', { name: 'Disconnect Personal?' });
        expect(dialog).toHaveTextContent('Nothing is deleted from your Gmail mailbox.');
        expect(dialog).toHaveTextContent('does not revoke it for you');
        expect(inertia.router.post).not.toHaveBeenCalledWith('/email-accounts/2/disconnect', {}, expect.anything());
        await user.click(within(dialog).getByRole('button', { name: 'Disconnect' }));
        expect(inertia.router.post).toHaveBeenCalledWith('/email-accounts/2/disconnect', {}, expect.anything());

        await user.click(screen.getByRole('button', { name: 'Remove from app' }));
        await user.click(within(screen.getByRole('dialog', { name: 'Remove Personal?' })).getByRole('button', { name: 'Remove' }));
        expect(inertia.router.delete).toHaveBeenCalledWith('/email-accounts/2', expect.anything());
    });

    it('shows Upgrade permissions on a read-only account row without opening Edit', async () => {
        setPageProps({
            demo: false,
            accounts: [serverAccount('1', 'Work', { isDefault: true, canModify: false }), serverAccount('2', 'Personal', { canModify: true })],
        });
        const user = userEvent.setup();
        render(<AccountsSettings />);

        const list = screen.getByRole('list', { name: 'Connected accounts' });
        expect(within(list).getAllByRole('button', { name: 'Upgrade permissions' })).toHaveLength(1);
        expect(within(list).getByText(/Read-only Gmail access/)).toBeInTheDocument();
        await user.click(within(list).getByRole('button', { name: 'Upgrade permissions' }));
        await user.click(
            within(screen.getByRole('dialog', { name: 'Upgrade Gmail permissions' })).getByRole('button', { name: 'Continue with Google' }),
        );
        expect(inertia.router.post).toHaveBeenCalledWith('/email-accounts/1/upgrade', {}, expect.anything());
    });

    it('does not let a read-only account send, and offers the permission upgrade', async () => {
        mockGmail((url) =>
            url.pathname.endsWith('/labels')
                ? { body: { labels: [], counts: COUNTS } }
                : { body: { threads: [row('1', 1)], nextPageToken: null, estimate: 1, partial: false } },
        );
        setPageProps({ demo: false, accounts: [serverAccount('1', 'Work', { isDefault: true, canModify: false })] });
        const user = userEvent.setup();
        render(<Mail />);

        expect(await screen.findByText(/Read-only access: Work can be read here/)).toBeInTheDocument();
        await user.click(screen.getAllByRole('button', { name: 'Compose' })[0]);
        const compose = screen.getByRole('dialog', { name: 'New message' });
        await user.type(within(compose).getByLabelText('To'), 'priya@clientco.example{Enter}');
        await user.click(within(compose).getByRole('button', { name: /^Send/ }));
        expect(within(compose).getByRole('alert')).toHaveTextContent('read-only Gmail access');
        expect(screen.queryByRole('dialog', { name: 'Message sent' })).not.toBeInTheDocument();

        // The composer's own warning offers the upgrade directly.
        await user.click(within(compose).getByRole('button', { name: 'Upgrade permissions' }));
        const dialog = screen.getByRole('dialog', { name: 'Upgrade Gmail permissions' });
        expect(dialog).toHaveTextContent('read, send and organize');
        expect(dialog).toHaveTextContent('never deletes mail permanently');
        await user.click(within(dialog).getByRole('button', { name: 'Continue with Google' }));
        expect(inertia.router.post).toHaveBeenCalledWith('/email-accounts/1/upgrade', {}, expect.anything());
    });

    it('archives on screen at once, and puts back what Gmail refused', async () => {
        let refuse = false;
        const fetchMock = mockGmail((url, init) => {
            if (url.pathname.endsWith('/labels')) return { body: { labels: [], counts: COUNTS } };
            if (url.pathname.endsWith('/threads/actions')) {
                const body = JSON.parse(String(init?.body));
                return {
                    body: {
                        results: body.threadIds.map((t: string) =>
                            refuse && t === 't2'
                                ? { id: `1:${t}`, ok: false, error: 'Gmail refused this change.' }
                                : { id: `1:${t}`, ok: true, unread: false, starred: false, folders: [], labelIds: [] },
                        ),
                        succeeded: refuse ? body.threadIds.length - 1 : body.threadIds.length,
                        failed: refuse ? 1 : 0,
                    },
                };
            }
            return { body: { threads: [row('1', 1), row('1', 2), row('1', 3)], nextPageToken: null, estimate: 3, partial: false } };
        });
        setPageProps({ demo: false, accounts: [serverAccount('1', 'Work', { isDefault: true, canModify: true })] });
        const user = userEvent.setup();
        render(<Mail />);

        await user.click(await screen.findByRole('button', { name: /Select message from Sender 1/ }));
        await user.click(screen.getByRole('button', { name: 'Archive' }));
        expect(await screen.findByText('Archived.')).toBeInTheDocument();
        expect(screen.queryByText('Synthetic subject 1-1')).not.toBeInTheDocument();
        const call = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/mail/accounts/1/threads/actions'))!;
        expect(JSON.parse(String(call[1]!.body))).toMatchObject({ threadIds: ['t1'], action: 'archive' });
        expect((call[1]!.headers as Record<string, string>)['X-XSRF-TOKEN']).toBeDefined();

        refuse = true;
        await user.click(screen.getByRole('button', { name: /Select message from Sender 2/ }));
        await user.click(screen.getByRole('button', { name: /Select message from Sender 3/ }));
        await user.click(screen.getByRole('button', { name: 'Archive' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('1 of 2 conversations could not be changed');
        expect(screen.getByText('Synthetic subject 1-2')).toBeInTheDocument();
        expect(screen.queryByText('Synthetic subject 1-3')).not.toBeInTheDocument();
    });

    it('confirms, sends once per submission, and never re-sends an uncertain message', async () => {
        const sends: { submissionId: string }[] = [];
        let answer: 'uncertain' | 'sent' = 'uncertain';
        mockGmail((url, init) => {
            if (url.pathname.endsWith('/labels')) return { body: { labels: [], counts: COUNTS } };
            if (url.pathname.endsWith('/send')) {
                sends.push(JSON.parse(String(init?.body)));
                return { status: answer === 'sent' ? 200 : 202, body: { status: answer } };
            }
            return { body: { threads: [row('1', 1)], nextPageToken: null, estimate: 1, partial: false } };
        });
        setPageProps({ demo: false, accounts: [serverAccount('1', 'Work', { isDefault: true, canModify: true })] });
        const user = userEvent.setup();
        render(<Mail />);

        await user.click(screen.getAllByRole('button', { name: 'Compose' })[0]);
        const compose = screen.getByRole('dialog', { name: 'New message' });
        expect(compose).toHaveTextContent('Sending as work@gmail.example');
        await user.type(within(compose).getByLabelText('To'), 'priya@clientco.example{Enter}');
        await user.type(within(compose).getByLabelText('Subject'), 'Report attached');
        await user.click(within(compose).getByRole('button', { name: /^Send/ }));
        await user.click(within(compose).getByRole('button', { name: 'Send now' }));

        expect(await within(compose).findByRole('alert')).toHaveTextContent('Gmail did not confirm');
        expect(screen.queryByRole('dialog', { name: 'Message sent' })).not.toBeInTheDocument();
        answer = 'sent';
        await user.click(within(compose).getByRole('button', { name: 'Check again' }));

        const sent = await screen.findByRole('dialog', { name: 'Message sent' });
        expect(sent).toHaveTextContent('Gmail accepted your message');
        expect(sends).toHaveLength(2);
        expect(sends[1].submissionId).toBe(sends[0].submissionId);
        expect(sends[0]).toMatchObject({ mode: 'new', to: [{ email: 'priya@clientco.example' }], subject: 'Report attached' });
        expect(sends[0]).not.toHaveProperty('from');
    });

    it('autosaves to Gmail Drafts with increasing revisions and shows the save state', async () => {
        const saves: { revision: number; clientKey: string }[] = [];
        mockGmail((url, init) => {
            if (url.pathname.endsWith('/labels')) return { body: { labels: [], counts: COUNTS } };
            if (url.pathname.endsWith('/drafts')) {
                const body = JSON.parse(String(init?.body));
                saves.push(body);
                return { body: { status: 'saved', revision: body.revision, draftId: 'r1' }, delay: 50 };
            }
            return { body: { threads: [row('1', 1)], nextPageToken: null, estimate: 1, partial: false } };
        });
        setPageProps({ demo: false, accounts: [serverAccount('1', 'Work', { isDefault: true, canModify: true })] });
        const user = userEvent.setup();
        render(<Mail />);

        await user.click(screen.getAllByRole('button', { name: 'Compose' })[0]);
        const compose = screen.getByRole('dialog', { name: 'New message' });
        await user.type(within(compose).getByLabelText('Subject'), 'Plan');
        expect(within(compose).getByText('Unsaved changes')).toBeInTheDocument();
        expect(await within(compose).findByText('Saved to Gmail Drafts', {}, { timeout: 4000 })).toBeInTheDocument();
        await user.type(within(compose).getByLabelText('Subject'), ' B');
        await waitFor(() => expect(saves).toHaveLength(2), { timeout: 4000 });
        expect(saves.map((x) => x.revision)).toEqual([1, 2]);
        expect(saves[0].clientKey).toBe(saves[1].clientKey);
        expect(JSON.parse(sessionStorage.getItem('mail.compose')!).subject).toBe('Plan B');

        await user.click(within(compose).getByRole('button', { name: 'Discard draft' }));
        expect(within(compose).getByRole('alertdialog', { name: 'Discard draft' })).toHaveTextContent('removed from Gmail Drafts');
    });

    it('shows the server safety-switch notice and disables Sync now when background sync is off', () => {
        const prefs: Preferences = {
            theme: 'light',
            timezone: 'UTC',
            notifications: {
                newMail: true,
                onlyPrimary: true,
                sound: false,
                desktop: false,
                hideSender: false,
                hideSubject: false,
                quietHours: false,
                quietStart: '22:00',
                quietEnd: '07:00',
            },
            privacy: { blockRemoteImages: true },
            sync: { enabled: true, seconds: 60 },
        };
        setPageProps({ demo: false, backgroundSync: false, accounts: [serverAccount('1', 'Work', { isDefault: true })], preferences: prefs });
        render(<MailSettings />);

        expect(screen.getByRole('status')).toHaveTextContent('EMAIL_BACKGROUND_SYNC_ENABLED=false');
        expect(screen.getByRole('button', { name: 'Sync now' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Retry failed accounts' })).toBeDisabled();
    });

    it('shows account sync health, lets the user mute an account, and triggers Sync now / Retry failed when enabled', async () => {
        const prefs: Preferences = {
            theme: 'light',
            timezone: 'UTC',
            notifications: {
                newMail: true,
                onlyPrimary: true,
                sound: false,
                desktop: false,
                hideSender: false,
                hideSubject: false,
                quietHours: true,
                quietStart: '22:00',
                quietEnd: '07:00',
            },
            privacy: { blockRemoteImages: true },
            sync: { enabled: true, seconds: 60 },
        };
        const syncPosts: unknown[] = [];
        mockGmail((url, init) => {
            if (url.pathname === '/mail/sync') {
                const body = JSON.parse(String(init?.body ?? '{}'));
                syncPosts.push(body);
                return { body: { queued: body.failed ? 1 : 2 } };
            }
            if (url.pathname === '/mail/sync-status') {
                return {
                    body: {
                        sync: prefs.sync,
                        available: true,
                        accounts: [
                            {
                                id: '1',
                                health: 'up_to_date',
                                lastSyncedAt: '2026-12-03T10:00:00Z',
                                error: null,
                                unread: 3,
                                muted: false,
                                version: 'a1',
                            },
                            {
                                id: '2',
                                health: 'rate_limited',
                                lastSyncedAt: '2026-12-03T09:50:00Z',
                                error: 'Gmail is busy right now.',
                                unread: 1,
                                muted: false,
                                version: 'b1',
                            },
                        ],
                        notifications: [],
                        unseen: 0,
                        latestId: 0,
                        quiet: false,
                    },
                };
            }
            return { body: EMPTY };
        });
        setPageProps({
            demo: false,
            backgroundSync: true,
            accounts: [serverAccount('1', 'Work', { isDefault: true }), serverAccount('2', 'Personal')],
            preferences: prefs,
        });
        const user = userEvent.setup();
        render(<MailSettings />);

        const statusList = await within(screen.getByLabelText('Account sync status')).findByRole('list');
        await waitFor(() => {
            expect(within(statusList).getByText(/Up to date/)).toBeInTheDocument();
            expect(within(statusList).getByText(/Rate limited/)).toBeInTheDocument();
        });
        expect(within(statusList).getByText('Gmail is busy right now.')).toBeInTheDocument();

        await user.click(within(statusList).getByRole('checkbox', { name: 'Mute notifications for Personal' }));
        expect(inertia.router.patch).toHaveBeenCalledWith('/email-accounts/2', { notificationsMuted: true }, expect.anything());

        const retry = screen.getByRole('button', { name: 'Retry failed accounts' });
        await waitFor(() => expect(retry).toBeEnabled());
        await user.click(screen.getByRole('button', { name: 'Sync now' }));
        expect(await screen.findByRole('status')).toHaveTextContent('Queued 2 accounts');
        await user.click(retry);
        expect(await screen.findByRole('status')).toHaveTextContent('Queued 1 account.');
        expect(syncPosts).toEqual([{}, { failed: true }]);
    });

    it('surfaces in-app new-mail notifications from the local status poll and lets the user dismiss them', async () => {
        const prefs: Preferences = {
            theme: 'light',
            timezone: 'UTC',
            notifications: {
                newMail: true,
                onlyPrimary: true,
                sound: false,
                desktop: false,
                hideSender: false,
                hideSubject: false,
                quietHours: false,
                quietStart: '22:00',
                quietEnd: '07:00',
            },
            privacy: { blockRemoteImages: true },
            sync: { enabled: true, seconds: 60 },
        };
        window.localStorage.setItem('mail.notified.1', '4');
        mockGmail((url) => {
            if (url.pathname === '/mail/sync-status') {
                return {
                    body: {
                        sync: prefs.sync,
                        available: true,
                        accounts: [
                            {
                                id: '1',
                                health: 'up_to_date',
                                lastSyncedAt: '2026-12-03T10:01:00Z',
                                error: null,
                                unread: 2,
                                muted: false,
                                version: 'v1',
                            },
                        ],
                        notifications: [
                            {
                                id: 5,
                                accountId: '1',
                                threadId: '1:t5',
                                sender: 'Lena Ortiz',
                                subject: 'Phase 08 status',
                                silent: false,
                                read: false,
                                at: '2026-12-03T10:01:00Z',
                            },
                        ],
                        unseen: 1,
                        latestId: 5,
                        quiet: false,
                    },
                };
            }
            if (url.pathname === '/mail/notifications/read') return { body: { updated: 1 } };
            if (url.pathname.endsWith('/labels')) return { body: { labels: [], counts: COUNTS } };
            return { body: { threads: [row('1', 1)], nextPageToken: null, estimate: 1, partial: false } };
        });
        setPageProps({
            demo: false,
            backgroundSync: true,
            accounts: [serverAccount('1', 'Work', { isDefault: true })],
            preferences: prefs,
        });
        const user = userEvent.setup();
        render(<Mail />);

        const banner = await screen.findByText(/New mail · Work: Lena Ortiz — Phase 08 status/);
        expect(banner).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Dismiss' }));
        expect(screen.queryByText(/New mail · Work/)).not.toBeInTheDocument();
    });
});

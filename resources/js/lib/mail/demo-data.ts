/**
 * DEMONSTRATION DATA ONLY (Phase 02).
 * Fictional accounts and messages used to exercise the UI. Nothing here comes from or goes to Gmail.
 * Addresses use the reserved `.example` domain on purpose.
 */
import type { AccountColor, AccountIcon, Attachment, Contact, MailAccount, MailCategory, MailLabel, MailThread, MailboxState } from '@/types/mail';

export const ME: Contact = { name: 'Alex Morgan', email: 'alex.morgan@gmail.example' };

const PALETTE: AccountColor[] = ['violet', 'sage', 'clay', 'sky', 'amber', 'teal', 'rose', 'slate'];
const ICONS: AccountIcon[] = ['briefcase', 'home', 'grid', 'user', 'globe', 'book', 'heart', 'bag'];

export const nextAppearance = (index: number) => ({ color: PALETTE[index % PALETTE.length], icon: ICONS[index % ICONS.length] });

function at(daysAgo: number, hour: number, minute: number): string {
    const d = new Date();
    d.setDate(d.getDate() - daysAgo);
    d.setHours(hour, minute, 0, 0);
    return d.toISOString();
}

function account(id: string, nickname: string, email: string, index: number, extra: Partial<MailAccount> = {}): MailAccount {
    return {
        id,
        provider: 'gmail',
        email,
        name: 'Alex Morgan',
        nickname,
        ...nextAppearance(index),
        avatarUrl: null,
        status: 'connected',
        statusMessage: null,
        unreadCount: 0,
        lastSyncedAt: null,
        isDefault: false,
        signature: `Best,\nAlex`,
        ...extra,
    };
}

const contact = (name: string, email: string): Contact => ({ name, email });

interface ThreadSeed {
    from: Contact;
    subject: string;
    body: string;
    at: string;
    unread?: boolean;
    starred?: boolean;
    category?: MailCategory | null;
    labels?: string[];
    attachments?: Attachment[];
    folders?: MailThread['folders'];
    replies?: { from: Contact; body: string; at: string }[];
    participants?: string;
}

let seq = 0;
function thread(accountId: string, owner: Contact, seed: ThreadSeed): MailThread {
    const id = `${accountId}-t${++seq}`;
    const first = {
        id: `${id}-m1`,
        threadId: id,
        accountId,
        from: seed.from,
        to: [owner],
        cc: [],
        date: seed.at,
        body: seed.body,
        attachments: seed.attachments ?? [],
    };
    const replies = (seed.replies ?? []).map((r, i) => ({
        id: `${id}-m${i + 2}`,
        threadId: id,
        accountId,
        from: r.from,
        to: [r.from.email === owner.email ? seed.from : owner],
        cc: [],
        date: r.at,
        body: r.body,
        attachments: [],
    }));
    const messages = [first, ...replies];
    const last = messages[messages.length - 1];
    return {
        id,
        accountId,
        subject: seed.subject,
        snippet: last.body.replace(/\s+/g, ' ').slice(0, 140),
        participants: seed.participants ?? seed.from.name,
        lastMessageAt: last.date,
        unread: seed.unread ?? false,
        starred: seed.starred ?? false,
        folders: seed.folders ?? ['inbox'],
        category: seed.category === undefined ? 'primary' : seed.category,
        labelIds: (seed.labels ?? []).map((l) => `${accountId}-${l}`),
        hasAttachments: messages.some((m) => m.attachments.length > 0),
        messages,
    };
}

const file = (id: string, filename: string, mimeType: string, size: number): Attachment => ({ id, filename, mimeType, size });

function labelsFor(accountId: string): MailLabel[] {
    return [
        { id: `${accountId}-projects`, accountId, name: 'Projects', color: 'violet' },
        { id: `${accountId}-personal`, accountId, name: 'Personal', color: 'sage' },
        { id: `${accountId}-finance`, accountId, name: 'Finance', color: 'amber' },
    ];
}

const olivia = contact('Olivia Chen', 'olivia.chen@gmail.example');

function workThreads(id: string, me: Contact): MailThread[] {
    return [
        thread(id, me, {
            from: olivia,
            subject: 'Website refresh — ready for your eyes',
            body: "Hi Alex,\n\nThe final website designs are ready! I've incorporated the feedback from our last review and explored a warmer, more approachable direction.\n\nA few highlights:\n•  Simplified navigation to make the important things easier to find\n•  A softer color palette and a more consistent type scale\n•  Updated mobile layouts for the key pages\n\nI've attached a quick overview below. Would love your thoughts before we share this with the wider team tomorrow.\n\nThanks!\nOlivia",
            at: at(0, 10, 42),
            unread: true,
            starred: true,
            labels: ['projects'],
            attachments: [file('a1', 'Website overview.pdf', 'application/pdf', 2_400_000)],
        }),
        thread(id, me, {
            from: contact('Daniel Kim', 'daniel.kim@company.example'),
            subject: 'Quick sync this afternoon?',
            body: 'Hey Alex, do you have 15 minutes to catch up on the launch? Anytime after 2 works for me.',
            at: at(0, 10, 18),
            unread: true,
        }),
        thread(id, me, {
            from: contact('Notion', 'team@notion.example'),
            subject: 'Your weekly workspace digest',
            body: "Here's what happened in your workspace this week.",
            at: at(0, 9, 54),
            unread: true,
        }),
        thread(id, me, {
            from: contact('Sophie Williams', 'sophie.w@company.example'),
            subject: 'Brand assets for the new campaign',
            body: 'Sharing everything you need for Monday. Let me know if anything is missing.',
            at: at(0, 9, 30),
            unread: true,
            starred: true,
            labels: ['projects'],
            attachments: [file('a2', 'Campaign assets.zip', 'application/zip', 18_200_000), file('a3', 'Hero.png', 'image/png', 1_100_000)],
        }),
        thread(id, me, {
            from: contact('Figma', 'no-reply@figma.example'),
            subject: 'Your team has been busy',
            body: "12 new comments in Website exploration. See what's new.",
            at: at(0, 9, 12),
            unread: true,
        }),
        thread(id, me, {
            from: contact('Marcus Lee', 'marcus.lee@company.example'),
            subject: 'Friday lunch plans',
            body: "There's a new place around the corner. Are you in?",
            at: at(0, 8, 45),
            labels: ['personal'],
        }),
        thread(id, me, {
            from: contact('Stripe', 'receipts@stripe.example'),
            subject: 'Your November invoice is ready',
            body: 'Your invoice for November is now available to download.',
            at: at(0, 8, 20),
            labels: ['finance'],
            attachments: [file('a4', 'Invoice-November.pdf', 'application/pdf', 220_000)],
        }),
        thread(id, me, {
            from: olivia,
            participants: 'Olivia Chen, me',
            subject: 'Re: Product launch checklist',
            body: "Here's the checklist for launch week. Can you confirm the timeline section?",
            at: at(1, 15, 5),
            labels: ['projects'],
            folders: ['inbox', 'sent'],
            replies: [
                { from: me, body: 'Thanks Olivia, the timeline looks right. One question about the QA window.', at: at(1, 16, 20) },
                { from: olivia, body: "Good catch, I've extended QA by a day.", at: at(1, 17, 2) },
                { from: me, body: "Looks good! I'll update the timeline and share it with the team.", at: at(1, 17, 40) },
            ],
        }),
        thread(id, me, {
            from: contact('Linear', 'updates@linear.example'),
            subject: 'Your weekly team update',
            body: "A little progress, every day. Here's your team's week.",
            at: at(1, 12, 0),
        }),
        thread(id, me, {
            from: contact('Emma Thompson', 'emma.t@company.example'),
            subject: 'A few ideas for next quarter',
            body: "I've been putting together some thoughts on how we could simplify onboarding next quarter.",
            at: at(1, 11, 10),
        }),
        thread(id, me, {
            from: contact('Google Calendar', 'calendar-notification@google.example'),
            subject: 'Reminder: Design team standup',
            body: 'Tomorrow, 9:30 – 10:00 AM · Video call',
            at: at(1, 9, 0),
            category: 'updates',
        }),
        thread(id, me, {
            from: contact('Airbnb', 'news@airbnb.example'),
            subject: 'Your next adventure is waiting',
            body: "Places you'll love, picked just for you.",
            at: at(2, 18, 0),
            category: 'promotions',
            labels: ['personal'],
        }),
        thread(id, me, {
            from: contact('James Wilson', 'james.wilson@client.example'),
            subject: 'Updated proposal attached',
            body: "Thanks again for the conversation. Here's the revised proposal with the new scope.",
            at: at(2, 14, 30),
            attachments: [file('a5', 'Proposal v2.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 640_000)],
        }),
        thread(id, me, {
            from: contact('Dropbox', 'no-reply@dropbox.example'),
            subject: 'All your files, right where you need them',
            body: 'Your shared folder has been updated. Take a look.',
            at: at(3, 10, 0),
            category: 'updates',
        }),
        thread(id, me, {
            from: contact('Design Weekly', 'hello@designweekly.example'),
            subject: '10 layout ideas for calmer dashboards',
            body: 'This week: whitespace, rhythm, and fewer borders.',
            at: at(0, 7, 30),
            category: 'promotions',
            unread: true,
        }),
        thread(id, me, {
            from: contact('Team Forum', 'digest@forum.example'),
            subject: 'New replies in "Release notes format"',
            body: '4 new replies since your last visit.',
            at: at(1, 8, 15),
            category: 'forums',
            unread: true,
        }),
        thread(id, me, {
            from: contact('Meetup', 'events@meetup.example'),
            subject: 'Alex, 3 people want to connect',
            body: 'See who wants to connect with you this week.',
            at: at(0, 6, 50),
            category: 'social',
            unread: true,
        }),
        thread(id, me, {
            from: me,
            participants: 'To: Daniel Kim',
            subject: 'Launch notes',
            body: 'Sharing the draft launch notes for review.',
            at: at(2, 9, 40),
            folders: ['sent'],
            category: null,
        }),
        thread(id, me, {
            from: contact('Prize Desk', 'winner@prizes.example'),
            subject: 'You have been selected!!!',
            body: 'Claim your reward now by confirming your details.',
            at: at(1, 3, 12),
            folders: ['spam'],
            category: null,
        }),
        thread(id, me, {
            from: contact('Old Vendor', 'billing@vendor.example'),
            subject: 'Account closed',
            body: 'Your vendor account has been closed.',
            at: at(6, 10, 0),
            folders: ['trash'],
            category: null,
        }),
    ];
}

function personalThreads(id: string, me: Contact): MailThread[] {
    return [
        thread(id, me, {
            from: contact('Emma Williams', 'emma.williams@mail.example'),
            subject: 'Sunday dinner at ours?',
            body: 'A little update, just for you. We are cooking on Sunday, come by around 6!',
            at: at(0, 10, 42),
            unread: true,
            starred: true,
            labels: ['projects'],
            attachments: [file('p1', 'Recipe.pdf', 'application/pdf', 90_000)],
        }),
        thread(id, me, {
            from: contact('Airbnb', 'news@airbnb.example'),
            subject: 'Your next adventure is waiting',
            body: 'A little update, just for you.',
            at: at(0, 10, 18),
            unread: true,
        }),
        thread(id, me, {
            from: contact('Google Photos', 'photos@google.example'),
            subject: 'A look back at your November',
            body: 'A little update, just for you.',
            at: at(0, 9, 54),
            unread: true,
        }),
        thread(id, me, {
            from: contact('James Wilson', 'jamesw@mail.example'),
            subject: 'The photos from our trip',
            body: 'A little update, just for you. Here are the photos!',
            at: at(0, 9, 30),
            unread: true,
            starred: true,
            labels: ['projects'],
            attachments: [file('p2', 'Trip-01.jpg', 'image/jpeg', 3_400_000)],
        }),
        thread(id, me, {
            from: contact('Spotify', 'no-reply@spotify.example'),
            subject: 'Your weekly soundtrack is ready',
            body: 'A little update, just for you.',
            at: at(0, 9, 12),
            unread: true,
            category: 'promotions',
        }),
    ];
}

function studioThreads(id: string, me: Contact): MailThread[] {
    return [
        thread(id, me, {
            from: contact('Priya Nair', 'priya@clientco.example'),
            subject: 'Brand workshop — next steps',
            body: 'Thanks for running the workshop! Sharing our notes and the moodboard we liked most.',
            at: at(0, 11, 5),
            unread: true,
            labels: ['projects'],
            attachments: [file('s1', 'Moodboard.png', 'image/png', 4_800_000)],
        }),
        thread(id, me, {
            from: contact('Tom Becker', 'tom@printshop.example'),
            subject: 'Proofs for the poster series',
            body: 'Proofs attached. Please approve by Thursday so we can print on Friday.',
            at: at(0, 9, 48),
            unread: true,
            attachments: [file('s2', 'Poster-proofs.pdf', 'application/pdf', 7_900_000)],
        }),
        thread(id, me, {
            from: contact('Invoices', 'billing@studio-tools.example'),
            subject: 'Receipt for your subscription',
            body: 'Thanks for your payment. Your receipt is attached.',
            at: at(1, 8, 30),
            labels: ['finance'],
        }),
        thread(id, me, {
            from: contact('Lena Ortiz', 'lena@agency.example'),
            subject: 'Freelance availability in January?',
            body: 'We have a two-week identity project in January. Are you available?',
            at: at(1, 14, 0),
            unread: true,
            starred: true,
        }),
        thread(id, me, {
            from: contact('Behance', 'digest@behance.example'),
            subject: 'Projects you might like',
            body: 'Fresh work from designers you follow.',
            at: at(2, 7, 0),
            category: 'social',
        }),
    ];
}

function genericThreads(id: string, me: Contact, n: number): MailThread[] {
    const subjects = ['Welcome to your new inbox', 'Weekly summary', 'Meeting notes', 'Invoice reminder', 'Quick question'];
    return subjects.slice(0, n).map((subject, i) =>
        thread(id, me, {
            from: contact(`Sender ${i + 1}`, `sender${i + 1}@mail.example`),
            subject,
            body: `${subject} — sample message for scalability testing.`,
            at: at(i, 9 + i, 0),
            unread: i % 2 === 0,
        }),
    );
}

/** Default demo: the three Figma accounts plus two that demonstrate error and expired-authorization states. */
export function createDemoState(accountCount?: number): MailboxState {
    seq = 0;
    if (accountCount !== undefined) return createScaledDemoState(accountCount);

    const work = account('acc-work', 'Work', ME.email, 0, { isDefault: true, signature: 'Best,\nAlex Morgan\nProduct Design Lead' });
    const personal = account('acc-personal', 'Personal', 'alex.personal@gmail.example', 1);
    const studio = account('acc-studio', 'Studio', 'hello.northstudio@gmail.example', 2, { name: 'North Studio' });
    const freelance = account('acc-freelance', 'Freelance', 'alex.freelance@gmail.example', 3, {
        status: 'error',
        statusMessage: 'Gmail did not respond. Showing the last cached messages.',
    });
    const side = account('acc-side', 'Side project', 'hello@sideproject.example', 4, {
        status: 'reauth_required',
        statusMessage: 'Google access expired. Reconnect to keep this inbox up to date.',
    });
    const accounts = [work, personal, studio, freelance, side];
    const as = (a: MailAccount): Contact => ({ name: a.name, email: a.email });

    const threads = [
        ...workThreads(work.id, as(work)),
        ...personalThreads(personal.id, as(personal)),
        ...studioThreads(studio.id, as(studio)),
        ...genericThreads(freelance.id, as(freelance), 2),
        ...genericThreads(side.id, as(side), 1),
    ];

    return withCounts({
        accounts,
        labels: accounts.flatMap((a) => labelsFor(a.id)),
        threads,
        view: { accountId: work.id, folder: 'inbox', category: 'primary', labelId: null, query: '' },
        openThreadId: null,
        loading: false,
    });
}

/** N simulated accounts (scalability scenarios 0/1/5/10/25/50 — test inputs, not limits). */
export function createScaledDemoState(n: number): MailboxState {
    const accounts = Array.from({ length: n }, (_, i) =>
        account(`acc-${i + 1}`, `Account ${i + 1}`, `demo.account${i + 1}@gmail.example`, i, { isDefault: i === 0 }),
    );
    const threads = accounts.flatMap((a, i) => genericThreads(a.id, { name: a.name, email: a.email }, (i % 5) + 1));
    return withCounts({
        accounts,
        labels: accounts.flatMap((a) => labelsFor(a.id)),
        threads,
        view: { accountId: accounts[0]?.id ?? null, folder: 'inbox', category: 'primary', labelId: null, query: '' },
        openThreadId: null,
        loading: false,
    });
}

/** Unread count per account = unread threads in its Inbox (cached count in the real app). */
export function withCounts(state: MailboxState): MailboxState {
    // Real mailbox: badges show Gmail's own inbox counters (labels and the background poll), never a count of loaded rows.
    if (state.remote) {
        const counts = state.remote.counts;
        return {
            ...state,
            accounts: state.accounts.map((a) =>
                counts[a.id] && counts[a.id].inbox !== a.unreadCount ? { ...a, unreadCount: counts[a.id].inbox } : a,
            ),
        };
    }
    const unread = new Map<string, number>();
    for (const t of state.threads) {
        if (t.unread && t.folders.includes('inbox')) unread.set(t.accountId, (unread.get(t.accountId) ?? 0) + 1);
    }
    return { ...state, accounts: state.accounts.map((a) => ({ ...a, unreadCount: unread.get(a.id) ?? 0 })) };
}

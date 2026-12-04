/* global process, Buffer */
/**
 * Responsive UI verification with headless Chrome over the DevTools protocol (no extra npm packages).
 *
 * Run against an isolated database (e.g. email_dashboard_testing), never the development data:
 *   UI_MODE=demo  (server started with EMAIL_DEMO_MODE=true)  UI_EMAIL=... UI_PASSWORD=...
 *   UI_MODE=real  (EMAIL_DEMO_MODE=false) UI_OWNER_EMAIL/UI_OWNER_PASSWORD (owner without accounts),
 *                 UI_MEMBER_EMAIL/UI_MEMBER_PASSWORD (member with synthetic accounts), UI_INVITEE_PASSWORD
 *   UI_MODE=unified uses the same synthetic member and runs only Phase 07 scenarios.
 *   UI_MODE=sync    uses the same synthetic member and runs only Phase 08 sync/notification scenarios.
 *   UI_MODE=settings uses UI_ACCOUNT_COUNT=50 fixtures for Phase 09 local settings (no provider requests).
 *   UI_MODE=rail checks persisted visual collapse at UI_ACCOUNT_COUNT=10|50|100 (isolated fixtures only).
 *   node tests/browser/ui-screenshots.mjs [chromePath]
 *
 * Writes PNGs to docs/design/verification/, prints a horizontal-overflow report and, in real mode,
 * functional checks. Exits 1 on any overflow or failed check. It never touches a real mailbox.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:8000';
const MODE = process.env.UI_MODE ?? 'demo';
const env = (name) => {
    if (!process.env[name]) throw new Error(`Set ${name}.`);
    return process.env[name];
};
const CHROME = process.argv[2] ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const OUT = 'docs/design/verification';
const PORT = 9334;
let externalRequestsBlocked = 0;

mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chrome = spawn(
    CHROME,
    [
        '--headless=new',
        `--remote-debugging-port=${PORT}`,
        `--user-data-dir=${mkdtempSync(join(tmpdir(), 'ui-check-'))}`,
        '--hide-scrollbars',
        '--no-first-run',
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-sync',
        '--disable-default-apps',
        'about:blank',
    ],
    { stdio: 'ignore' },
);

let targets;
for (let i = 0; i < 50 && !targets; i++) {
    await sleep(200);
    targets = await fetch(`http://127.0.0.1:${PORT}/json/list`)
        .then((r) => r.json())
        .catch(() => undefined);
}
const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));

let id = 0;
const pending = new Map();
const waiters = [];
ws.addEventListener('message', (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
    } else if (msg.method === 'Fetch.requestPaused') void guardedBrowserRequest(msg.params);
    else if (msg.method) waiters.filter((w) => w.method === msg.method).forEach((w) => w.resolve(msg));
});
const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
        const n = ++id;
        pending.set(n, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
        ws.send(JSON.stringify({ id: n, method, params }));
    });
const once = (method) => new Promise((resolve) => waiters.push({ method, resolve }));
const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result.value;

await send('Page.enable');
await send('Runtime.enable');
// Figma is light-themed; don't inherit the OS colour scheme. The dark shot opts in explicitly below.
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });

async function open(path, { width, height }) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 768 });
    // Leave the old React page before navigating to a hash URL; its effects must not rewrite the target.
    if ((await evaluate('location.href')) !== 'about:blank') {
        const left = once('Page.loadEventFired');
        await send('Page.navigate', { url: 'about:blank' });
        await left;
    }
    const loaded = once('Page.loadEventFired');
    await send('Page.navigate', { url: APP + path });
    await loaded;
    await evaluate('document.fonts.ready.then(() => true)');
    await sleep(350);
}

// Helpers injected into the page: click by accessible name/text, type into React inputs.
const helpers = `
window.__click = (selector, text) => {
  const el = [...document.querySelectorAll(selector)].find((e) => !text || (e.getAttribute('aria-label') || e.textContent || '').trim().startsWith(text));
  if (!el) throw new Error('No element ' + selector + ' ' + text);
  el.click();
};
window.__type = (selector, value) => {
  const el = document.querySelector(selector);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
window.__clickExact = (selector, text) => {
  const el = [...document.querySelectorAll(selector)].find((e) => e.textContent.trim() === text);
  if (!el) throw new Error('No element ' + selector + ' with text ' + text);
  el.click();
};
window.__byLabel = (text) => {
  const label = [...document.querySelectorAll('label')].find((l) => l.textContent.trim() === text);
  return label && (document.getElementById(label.htmlFor) || label.querySelector('input,textarea,button'));
};`;

async function act(script) {
    await evaluate(`${helpers};(async () => { ${script} })()`);
    await sleep(450);
}

async function ready(expression) {
    for (let i = 0; i < 40; i++) { if (await evaluate(expression)) return true; await sleep(150); }
    return false;
}

const report = [];
async function shot(name, viewport) {
    const metrics = await evaluate(`({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth })`);
    const overflow = metrics.scroll > metrics.inner;
    report.push({ name, width: viewport.width, overflow, scrollWidth: metrics.scroll });
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
}

/*
 * Synthetic Gmail (Phase 05). The browser's calls to the app's /mail/accounts/* endpoints are answered here, so
 * real mode never reaches Google with the testing database's placeholder accounts. Every value is invented.
 */
const gmail = { fail: false, failAccount: null, sendFail: false, writes: [], reads: 0, syncPoll: null, notifReads: 0 };
const syntheticNow = Date.now();
const COUNTS = {
    inbox: 12,
    drafts: 1,
    spam: 2,
    categories: { primary: 12, promotions: 4, social: 0, updates: 7, forums: 0 },
    categoriesEnabled: true,
};
const SENDERS = ['Northwind Studio', 'Priya Natarajan', 'Field Notes Weekly', 'Harbor Credit Union', 'Lena Ortiz', 'Build Status'];
const syntheticRow = (account, n) => ({
    id: `${account}:t${n}`,
    accountId: account,
    subject:
        [
            'Quarterly planning notes',
            'Your statement is ready',
            'Design review — round two',
            'Weekend reading list',
            'Invoice 2041 paid',
            'Nightly build passed',
        ][n % 6] + (n > 5 ? ` #${n}` : ''),
    snippet: 'Synthetic preview text for the browser check. No real mail is involved.',
    participants: SENDERS[n % SENDERS.length],
    from: { name: SENDERS[n % SENDERS.length], email: `sender${n}@example.test` },
    lastMessageAt: new Date(syntheticNow - n * 3_600_000 * 5).toISOString(),
    unread: n % 3 === 0,
    starred: n % 7 === 0,
    folders: ['inbox'],
    category: 'primary',
    labelIds: n % 4 === 0 ? ['901'] : [],
    hasAttachments: n % 5 === 0,
    messages: [],
});
const syntheticThread = (account, n, images) => ({
    ...syntheticRow(account, n),
    messages: [
        {
            id: `${account}:m${n}`,
            threadId: `${account}:t${n}`,
            accountId: account,
            from: { name: SENDERS[n % SENDERS.length], email: `sender${n}@example.test` },
            to: [{ name: 'Alex Morgan', email: 'work@gmail.example' }],
            cc: [],
            date: new Date(Date.now() - n * 3_600_000 * 5).toISOString(),
            body: 'Synthetic plain text.',
            html:
                '<table width="100%" style="font-family:Arial"><tr><td style="padding:12px;background:#f4f1ff;border-radius:8px"><h2 style="margin:0 0 8px">Quarterly planning notes</h2><p>Hi Alex, here are the synthetic notes for the browser check. <a href="https://example.test/notes">Open the notes</a>.</p>' +
                (images ? '<img alt="banner" style="width:100%;height:60px;background:#ddd">' : '<img alt="banner">') +
                '</td></tr></table>',
            remoteImages: images ? 0 : 2,
            attachments: [{ id: '501', filename: 'planning-notes.pdf', mimeType: 'application/pdf', size: 184_320 }],
        },
    ],
});
async function guardedBrowserRequest(params, respond = send) {
    const url = new URL(params.request.url);
    if (url.origin !== new URL(APP).origin) {
        externalRequestsBlocked++;
        return respond('Fetch.failRequest', { requestId: params.requestId, errorReason: 'BlockedByClient' });
    }
    if (url.pathname.startsWith('/mail/accounts/') || ['/mail/sync-status', '/mail/notifications/read'].includes(url.pathname)) {
        return fakeGmailApi(params, respond);
    }
    return respond('Fetch.continueRequest', { requestId: params.requestId });
}

async function fakeGmailApi({ requestId, request }, respond = send) {
    const url = new URL(request.url);
    if (url.pathname === '/mail/sync-status') {
        if (!gmail.syncPoll) return respond('Fetch.continueRequest', { requestId });
        const body = gmail.syncPoll();
        return respond('Fetch.fulfillRequest', {
            requestId,
            responseCode: 200,
            responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
            body: Buffer.from(JSON.stringify(body)).toString('base64'),
        });
    }
    if (url.pathname === '/mail/notifications/read') {
        if (!gmail.syncPoll) return respond('Fetch.continueRequest', { requestId });
        gmail.notifReads++;
        return respond('Fetch.fulfillRequest', {
            requestId,
            responseCode: 200,
            responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
            body: Buffer.from(JSON.stringify({ updated: 1 })).toString('base64'),
        });
    }
    const account = url.pathname.split('/')[3];
    let status = 200;
    let body;
    const post = request.method === 'POST' ? JSON.parse(request.postData ?? '{}') : null;
    if (post && !url.pathname.endsWith('/threads/search')) gmail.writes.push({ path: url.pathname, ...post });
    else gmail.reads++;
    if (url.pathname.endsWith('/labels')) body = { labels: [{ id: '901', accountId: account, name: 'Clients', unread: 2 }], counts: { ...COUNTS, inbox: gmail.syncPoll?.().accounts.find((a) => a.id === account)?.unread ?? COUNTS.inbox } };
    // Phase 06 writes (synthetic): Gmail's answer is echoed so the UI reconciles from it.
    else if (url.pathname.endsWith('/threads/actions'))
        body = {
            results: post.threadIds.map((id) => ({
                id,
                ok: true,
                unread: false,
                starred: false,
                folders: post.action === 'archive' ? [] : ['inbox'],
                labelIds: [],
            })),
        };
    else if (url.pathname.endsWith('/drafts')) body = { status: 'saved', revision: post.revision, draftId: 'r-synthetic' };
    else if (url.pathname.endsWith('/send') && gmail.sendFail)
        [status, body] = [502, { message: 'Gmail did not accept the message. Nothing was sent.', reason: 'gmail_unavailable' }];
    else if (url.pathname.endsWith('/send')) body = { status: 'sent', id: 'sent-1', threadId: 'sent-t1' };
    else if (gmail.fail || gmail.failAccount === account)
        [status, body] = [503, { message: 'Gmail is busy or unreachable right now. Please try again in a moment.', reason: 'temporary' }];
    else if (/\/threads\/t\d+$/.test(url.pathname))
        body = syntheticThread(account, Number(url.pathname.split('/t').pop()), url.searchParams.get('images') === '1');
    else if (url.pathname.endsWith('/threads/search')) {
        let rows = Array.from({ length: 120 }, (_, i) => syntheticRow(account, i + 1));
        if (post.q?.includes('is:unread')) rows = rows.filter((r) => r.unread);
        if (post.q?.includes('has:attachment')) rows = rows.filter((r) => r.hasAttachments);
        const start = Number(post.pageToken ?? 0);
        body = {
            threads: rows.slice(start, start + 20),
            nextPageToken: start + 20 < rows.length ? String(start + 20) : null,
            estimate: rows.length,
            partial: false,
        };
    } else
        body = { threads: Array.from({ length: 50 }, (_, i) => syntheticRow(account, i + 1)), nextPageToken: 'next', estimate: 1260, partial: false };
    if (gmail.delayMs) await sleep(gmail.delayMs);
    await respond('Fetch.fulfillRequest', {
        requestId,
        responseCode: status,
        responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
        body: Buffer.from(JSON.stringify(body)).toString('base64'),
    });
}

const DESKTOP = { width: 1440, height: 960 };
const MOBILE = { width: 390, height: 844 };

const checks = [];
const benchmarks = [];
const check = (name, ok, detail = '') => checks.push({ check: name, result: ok ? 'pass' : 'FAIL', detail });

async function waitForPath(path, tries = 40) {
    for (let i = 0; i < tries && (await evaluate('location.pathname')) !== path; i++) await sleep(200);
    return (await evaluate('location.pathname')) === path;
}

async function login(email, password) {
    await open('/login', DESKTOP);
    await act(`__type('#email', ${JSON.stringify(email)}); __type('#password', ${JSON.stringify(password)}); __click('form button[type=submit]');`);
    if (!(await waitForPath('/dashboard'))) throw new Error(`Login failed for ${email}`);
    await sleep(400);
}

async function signOut() {
    await send('Network.clearBrowserCookies');
    await evaluate('localStorage.clear()');
}

/** Real key events, for inputs that commit on Enter (recipient chips). Waits for the dialog's own autofocus first. */
async function typeInto(selector, text) {
    await sleep(300);
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
    if ((await evaluate(`document.activeElement?.matches(${JSON.stringify(selector)})`)) !== true) throw new Error(`Could not focus ${selector}`);
    await send('Input.insertText', { text });
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await sleep(200);
}

async function demoScenarios() {
    const EMAIL = env('UI_EMAIL');
    const PASSWORD = env('UI_PASSWORD');

    // Signed-out screens.
    await open('/login', DESKTOP);
    await shot('login-1440', DESKTOP);
    await open('/register', MOBILE);
    await shot('register-390', MOBILE);

    // Sign in.
    await open('/login', DESKTOP);
    await act(`__type('#email', ${JSON.stringify(EMAIL)}); __type('#password', ${JSON.stringify(PASSWORD)}); __click('form button[type=submit]');`);
    for (let i = 0; i < 30 && (await evaluate('location.pathname')) !== '/dashboard'; i++) await sleep(200);
    if ((await evaluate('location.pathname')) !== '/dashboard') throw new Error('Login failed');

    // Inbox at every required width.
    for (const width of [360, 390, 768, 1024, 1440, 1920]) {
        const vp = { width, height: width < 768 ? 844 : width < 1440 ? 900 : width === 1440 ? 960 : 1080 };
        await open('/dashboard', vp);
        await shot(`inbox-${width}`, vp);
    }

    // Desktop screens.
    await open('/dashboard', DESKTOP);
    await act(`__click('ul[aria-label=Messages] button', 'Olivia Chen')`);
    await shot('reader-1440', DESKTOP);
    await act(`__click('button', 'Reply')`);
    await shot('reply-1440', DESKTOP);

    await open('/dashboard', DESKTOP);
    await act(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }))`);
    await shot('compose-1440', DESKTOP);

    await open('/dashboard', DESKTOP);
    await act(`__click('button', 'Switch account')`);
    await shot('switcher-1440', DESKTOP);
    await act(`__click('button', 'Add another Google account')`);
    await shot('add-account-1440', DESKTOP);

    // Remaining Figma frames: Personal (4:694) and Studio (4:1022) inboxes, Message sent (4:1441).
    await open('/dashboard', DESKTOP);
    await act(`__click('nav[aria-label=Accounts] button', 'Personal')`);
    await shot('inbox-personal-1440', DESKTOP);
    await act(`__click('nav[aria-label=Accounts] button', 'Studio')`);
    await shot('inbox-studio-1440', DESKTOP);
    await act(`__click('button', 'Compose')`);
    await typeInto('#compose-to', 'Priya Shah <priya@clientco.example>');
    await act(`__type('[role=dialog] input[name=subject], [role=dialog] #compose-subject', 'Moodboard for the spring campaign')`).catch(() => {});
    await act(`__clickExact('[role=dialog] button', 'Send')`);
    await sleep(1200);
    await shot('message-sent-1440', DESKTOP);

    await open('/dashboard', DESKTOP);
    await act(`__click('nav[aria-label=Accounts] button', 'All accounts')`);
    await shot('unified-1440', DESKTOP);
    await act(`__type('header input[type=search]', 'has:attachment')`);
    await sleep(400);
    await shot('search-1440', DESKTOP);

    await open('/dashboard', DESKTOP);
    await act(`__click('nav[aria-label=Folders] button', 'Drafts')`);
    await shot('empty-drafts-1440', DESKTOP);
    await act(`__click('nav[aria-label=Folders] button', 'Inbox'); await new Promise(r => setTimeout(r, 50)); __click('button', 'Refresh')`);
    await shot('loading-1440', DESKTOP);

    await open('/dashboard', DESKTOP);
    await act(`__click('nav[aria-label=Accounts] button', 'Freelance')`);
    await shot('error-account-1440', DESKTOP);
    await act(`__click('nav[aria-label=Accounts] button', 'Side project')`);
    await shot('reauth-account-1440', DESKTOP);

    await open('/settings/accounts', DESKTOP);
    await act(`__click('button', 'Edit')`);
    await shot('settings-accounts-1440', DESKTOP);
    await act(
        `__click('button', 'Disconnect'); await new Promise(r => setTimeout(r, 300)); __click('[role=dialog] button', 'Disconnect'); await new Promise(r => setTimeout(r, 300)); __click('a', 'Back to mail')`,
    );
    await sleep(500);
    await shot('disconnected-account-1440', DESKTOP);

    await open('/settings/mail', DESKTOP);
    await shot('settings-mail-1440', DESKTOP);

    await open('/dashboard?demo_accounts=0', DESKTOP);
    await shot('no-accounts-1440', DESKTOP);

    // Scalability scenarios (not limits).
    for (const n of [1, 5, 10, 25, 50]) {
        await open(`/dashboard?demo_accounts=${n}`, DESKTOP);
        await shot(`accounts-${n}-1440`, DESKTOP);
    }
    await open('/dashboard?demo_accounts=50', DESKTOP);
    await act(`__click('button', 'Switch account'); await new Promise(r => setTimeout(r, 200)); __type('[role=dialog] input', 'Account 4')`);
    await shot('accounts-50-switcher-search-1440', DESKTOP);
    await open('/dashboard?demo_accounts=50', MOBILE);
    await act(`__click('button', 'Open navigation')`);
    await shot('accounts-50-drawer-390', MOBILE);

    // Mobile and tablet interactions.
    await open('/dashboard', MOBILE);
    await act(`__click('button', 'Open navigation')`);
    await shot('nav-drawer-390', MOBILE);
    await open('/dashboard', MOBILE);
    await act(`__click('ul[aria-label=Messages] button', 'Olivia Chen')`);
    await shot('reader-390', MOBILE);
    await act(`__click('button', 'Reply')`);
    await shot('reply-390', MOBILE);
    await open('/dashboard', { width: 768, height: 1024 });
    await act(`__click('ul[aria-label=Messages] button', 'Olivia Chen')`);
    await shot('reader-768', { width: 768, height: 1024 });

    // Dark theme.
    await open('/dashboard', DESKTOP);
    await evaluate(`localStorage.setItem('appearance', 'dark')`);
    await open('/dashboard', DESKTOP);
    await shot('inbox-dark-1440', DESKTOP);
    await evaluate(`localStorage.setItem('appearance', 'light')`);
}

async function realScenarios() {
    const owner = [env('UI_OWNER_EMAIL'), env('UI_OWNER_PASSWORD')];
    const member = [env('UI_MEMBER_EMAIL'), env('UI_MEMBER_PASSWORD')];
    const invitee = { email: 'invited.person@example.test', password: env('UI_INVITEE_PASSWORD') };
    const text = () => evaluate('document.body.innerText');

    // Invite-only sign-up, signed out.
    await open('/login', DESKTOP);
    check('login page has no public sign-up link', !(await evaluate(`!!document.querySelector('a[href$="/register"]')`)));
    await shot('real-login-1440', DESKTOP);
    await open('/register', MOBILE);
    check('/register without invitation explains invite-only', (await text()).includes('Sign-up is by invitation'));
    check('/register without invitation shows no form', !(await evaluate(`!!document.querySelector('#password')`)));
    await shot('real-register-closed-390', MOBILE);
    await open('/register/' + 'a'.repeat(64), DESKTOP);
    check('invalid invitation link is refused', (await text()).includes('can’t be used'));
    await shot('real-register-invalid-1440', DESKTOP);
    await open('/forgot-password', DESKTOP);
    check('forgot-password admits email is not configured', (await text()).includes('Email delivery is not set up'));
    await shot('real-forgot-password-1440', DESKTOP);

    // Owner: genuine empty state and invitations.
    await login(...owner);
    check('no demo data without demo mode', !(await text()).includes('Website refresh') && !(await text()).includes('Demo'));
    check('genuine empty state invites connecting Gmail', (await text()).includes('Connect your first Gmail account'));
    await shot('real-dashboard-empty-1440', DESKTOP);
    await open('/dashboard', MOBILE);
    await shot('real-dashboard-empty-390', MOBILE);

    // Phase 04: the Add account dialog explains Google's permissions (the server runs with a placeholder
    // client ID, so nothing here ever reaches Google; the hand-off itself is covered by backend tests).
    await open('/dashboard', DESKTOP);
    await act(`__click('button', 'Connect a Gmail account')`);
    await sleep(300);
    check('add account dialog lists the requested permissions', (await text()).includes('Read, send and organize your Gmail messages'));
    check(
        'add account dialog offers Continue with Google',
        await evaluate(
            `!![...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === 'Continue with Google' && !b.disabled)`,
        ),
    );
    await shot('real-add-account-1440', DESKTOP);
    await open('/dashboard', MOBILE);
    await act(`__click('button', 'Connect a Gmail account')`);
    await sleep(300);
    await shot('real-add-account-390', MOBILE);

    // A forged or replayed OAuth callback is refused with a clear message and stores nothing.
    await open('/oauth/google/callback?state=forged&code=nothing', DESKTOP);
    check(
        'forged OAuth callback is refused',
        (await text()).includes('no longer valid') && (await text()).includes('Connect your first Gmail account'),
    );
    await shot('real-oauth-refused-1440', DESKTOP);

    await open('/settings/access', DESKTOP);
    await act(`__type('#invite-email', ${JSON.stringify(invitee.email)}); __click('button[type=submit]', 'Create invitation')`);
    for (let i = 0; i < 60 && !(await evaluate(`document.querySelector('input[aria-label="Invitation link"]')?.value`)); i++) await sleep(150);
    const link = await evaluate(`document.querySelector('input[aria-label="Invitation link"]')?.value ?? ''`);
    check('owner sees a one-time invitation link', /\/register\/[0-9a-f]{64}$/.test(link), link ? 'link shown' : 'missing');
    await shot('real-access-invite-created-1440', DESKTOP);

    // Invited person registers through the link.
    await signOut();
    await open(new URL(link).pathname, DESKTOP);
    check('invitation page prefills the invited address', (await evaluate(`document.querySelector('#email')?.value`)) === invitee.email);
    await shot('real-register-invited-1440', DESKTOP);
    await act(
        `__type('#name', 'Invited Person'); __type('#password', ${JSON.stringify(invitee.password)}); __type('#password_confirmation', ${JSON.stringify(invitee.password)}); __click('form button[type=submit]')`,
    );
    check('invited person lands on the dashboard', await waitForPath('/dashboard'));
    await sleep(400);
    await shot('real-new-member-dashboard-1440', DESKTOP);

    // Preferences persist across reload and a new login.
    await open('/settings/mail', DESKTOP);
    await act(`[...document.querySelectorAll('label')].find((l) => l.textContent.includes('Play a sound')).querySelector('button').click()`);
    await act(`__click('button', 'Save preferences')`);
    await sleep(600);
    await open('/settings/mail', DESKTOP);
    const soundOn = `[...document.querySelectorAll('label')].find((l) => l.textContent.includes('Play a sound')).querySelector('button').getAttribute('aria-checked')`;
    check('preference survives reload', (await evaluate(soundOn)) === 'true');
    await shot('real-settings-mail-saved-1440', DESKTOP);
    await open('/settings/appearance', DESKTOP);
    await act(`__click('button', 'Dark')`);
    await sleep(600);
    await signOut();
    await open(new URL(link).pathname, DESKTOP);
    check('a used invitation link is refused (signed out)', (await text()).includes('can’t be used'));
    await shot('real-register-used-1440', DESKTOP);
    await login(invitee.email, invitee.password);
    await open('/settings/mail', DESKTOP);
    check('preference survives sign-out and sign-in', (await evaluate(soundOn)) === 'true');
    check('theme follows the user to a fresh browser session', await evaluate(`document.documentElement.classList.contains('dark')`));
    await shot('real-theme-after-login-1440', DESKTOP);
    check('members cannot open the owner Access page', (await evaluate(`fetch('/settings/access').then((r) => r.status)`)) === 403);

    // Member with synthetic accounts: real metadata, no mail, persistent order, honest compose.
    await signOut();
    await login(...member);
    check('connected accounts show their (synthetic) Gmail list', (await text()).includes('Quarterly planning notes'));
    check('no demo mail for real accounts', !(await text()).includes('Website refresh'));
    await shot('real-member-accounts-1440', DESKTOP);
    await gmailScenarios(text);
    await phase06Scenarios(text);
    await phase07Scenarios(text);
    await open('/dashboard', DESKTOP);
    await act(`__click('nav[aria-label=Accounts] button', 'Side project')`);
    await sleep(300);
    check(
        'expired account offers an enabled Reconnect',
        await evaluate(`!![...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Reconnect' && !b.disabled)`),
    );
    await shot('real-reconnect-required-1440', DESKTOP);
    await open('/settings/accounts', DESKTOP);
    const order = `[...document.querySelectorAll('ul[aria-label="Connected accounts"] > li p span.truncate')].map((e) => e.textContent).join(',')`;
    const before = await evaluate(order);
    await act(`__click('button', 'Move Personal up')`);
    await sleep(800);
    await open('/settings/accounts', DESKTOP);
    const after = await evaluate(order);
    check('account order persists after reload', before.startsWith('Work,Personal') && after.startsWith('Personal,Work'), `${before} → ${after}`);
    await act(`__click('button', 'Edit')`);
    await shot('real-settings-accounts-1440', DESKTOP);
    await act(`__clickExact('button', 'Disconnect')`);
    await sleep(300);
    check('disconnect asks for confirmation and explains Gmail is untouched', (await text()).includes('Nothing is deleted from your Gmail mailbox'));
    await shot('real-disconnect-confirm-1440', DESKTOP);
    await act(`__clickExact('[role=dialog] button', 'Cancel')`);
    await sleep(200);
    await act(`__click('button', 'Move Work up')`);
    await sleep(600);

    await open('/dashboard', DESKTOP);
    await act(`__click('button', 'Compose')`);
    await typeInto('#compose-to', 'priya@clientco.example');
    await act(`__clickExact('[role=dialog] button', 'Send')`);
    await sleep(500);
    check(
        'read-only account cannot send, nothing is simulated',
        (await text()).includes('has read-only Gmail access') && !(await text()).includes('Message sent'),
    );
    await shot('real-compose-refused-1440', DESKTOP);

    // Owner sees the new member but never their mail.
    await signOut();
    await login(...owner);
    await open('/settings/access', DESKTOP);
    check('owner sees the new member in Access', (await text()).includes(invitee.email));
    check('Access page shows no mail account data', !(await text()).includes('@gmail.example'));
    await shot('real-access-1440', DESKTOP);
}

/** Phase 05 screens at every breakpoint, with the synthetic Gmail above. */
async function gmailScenarios(text) {
    const WIDTHS = [360, 390, 768, 1024, 1440, 1920];
    for (const width of WIDTHS) {
        const viewport = { width, height: width < 768 ? 844 : width < 1440 ? 900 : 1000 };
        await open('/dashboard', viewport);
        await sleep(300);
        await shot(`gmail-inbox-${width}`, viewport);
        await act(
            `[...document.querySelectorAll('ul[aria-label=Messages] li button')].find((b) => b.textContent.includes('Quarterly planning notes')).click()`,
        );
        await sleep(500);
        await shot(`gmail-reader-${width}`, viewport);
    }
    check(
        'reader shows the sandboxed frame',
        await evaluate(
            `document.querySelector('iframe[sandbox]')?.getAttribute('sandbox') === 'allow-same-origin allow-popups allow-popups-to-escape-sandbox'`,
        ),
    );
    check(
        'frame CSP blocks remote images by default',
        await evaluate(`(document.querySelector('iframe[sandbox]')?.getAttribute('srcdoc') ?? '').includes("img-src data:;")`),
    );
    check('remote images notice offers Load images', (await text()).includes('Load images'));
    check('reader says opening did not mark as read', (await text()).includes('did not mark it as read'));
    check(
        'reply is disabled while read-only',
        await evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Reply')?.disabled === true`),
    );
    check('URL hash records the open conversation', (await evaluate('location.hash')).includes('/t/t6'));
    await act(`__clickExact('button', 'Load images')`);
    await sleep(500);
    await shot('gmail-reader-images-1920', { width: 1920 });
    await evaluate('history.back(), true');
    await sleep(700);
    check('Back returns to the list', await evaluate(`!!document.querySelector('ul[aria-label=Messages]')`));
    check(
        'row star is disabled while read-only',
        await evaluate(`[...document.querySelectorAll('ul[aria-label=Messages] button[aria-label=Star]')].every((b) => b.disabled)`),
    );
    check('pagination shows Gmail’s estimate', (await text()).includes('of about 1260'));
    gmail.fail = true;
    await act(`__click('nav[aria-label=Accounts] button', 'Personal')`);
    await sleep(600);
    check('a Gmail failure shows a retry', (await text()).includes('Try again'));
    await shot('gmail-error-1920', { width: 1920 });
    gmail.fail = false;
}

/** Phase 06: actions, compose, reply, forward, drafts, upgrade and errors, with synthetic Gmail only. */
async function phase06Scenarios(text) {
    const WIDTHS = [360, 390, 768, 1024, 1440, 1920];
    const button = (label) =>
        `[...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent.trim()) === ${JSON.stringify(label)})`;
    const pick = async (nickname) => {
        await act(`__click('nav[aria-label=Accounts] button', ${JSON.stringify(nickname)})`);
        await sleep(600);
    };

    // Read-only account (Work): banner and upgrade dialog; the dialog is never confirmed (it would go to Google).
    await open('/dashboard', DESKTOP);
    await pick('Work');
    check('read-only account shows the upgrade banner', (await text()).includes('Upgrade permissions') && (await text()).includes('read-only'));
    await act(`${button('Upgrade permissions')}.click()`);
    await sleep(300);
    check('upgrade dialog explains what is asked', await evaluate(`!!document.querySelector('[role=dialog]')`));
    await shot('p06-upgrade-dialog-1440', DESKTOP);
    await open('/dashboard', MOBILE);
    await pick('Work');
    await act(`${button('Upgrade permissions')}?.click()`);
    await sleep(300);
    await shot('p06-upgrade-dialog-390', MOBILE);

    // Settings: read-only rows show Upgrade permissions without opening Edit (Work and Studio; Personal can modify).
    for (const viewport of [DESKTOP, { width: 360, height: 844 }]) {
        await open('/settings/accounts', viewport);
        await sleep(300);
        await shot(`p06-accounts-upgrade-${viewport.width}`, viewport);
    }
    check(
        'account rows offer Upgrade permissions only where needed',
        (await evaluate(
            `[...document.querySelectorAll('ul[aria-label="Connected accounts"] button')].filter((b) => b.textContent.trim() === 'Upgrade permissions').length`,
        )) === 2,
    );

    // Account with gmail.modify (Personal): bulk selection and actions at every width.
    for (const width of WIDTHS) {
        const viewport = { width, height: width < 768 ? 844 : width < 1440 ? 900 : 1000 };
        await open('/dashboard', viewport);
        await pick('Personal');
        await act(`${button('Select all on this page')}.click()`);
        await sleep(200);
        await shot(`p06-bulk-toolbar-${width}`, viewport);
    }
    check(
        'modify account shows Live from Gmail without read-only',
        (await text()).includes('Live from Gmail') && !(await text()).includes('· read-only'),
    );
    check('bulk toolbar offers Archive, enabled', await evaluate(`${button('Archive')}?.disabled === false`));
    const rows = `document.querySelectorAll('ul[aria-label=Messages] > li').length`;
    const before = await evaluate(rows);
    gmail.writes = [];
    await act(`${button('Archive')}.click()`);
    await sleep(800);
    const archived = gmail.writes.find((w) => w.path.endsWith('/threads/actions'));
    check(
        'bulk archive sends one request for the selection',
        archived?.action === 'archive' && archived.threadIds.length === before,
        `${archived?.threadIds.length} of ${before}`,
    );
    check('archived rows leave the inbox', (await evaluate(rows)) < before);
    await shot('p06-after-archive-1440', DESKTOP);

    // Compose: sending account, autosave, attachments control, confirmation, sent.
    for (const width of WIDTHS) {
        const viewport = { width, height: width < 768 ? 844 : width < 1440 ? 900 : 1000 };
        await open('/dashboard', viewport);
        await pick('Personal');
        await evaluate('sessionStorage.clear(), true');
        await act(`${button('Compose')}.click()`);
        await sleep(300);
        await shot(`p06-compose-${width}`, viewport);
    }
    check('compose shows the sending account', (await text()).includes('Sending as alex.personal@gmail.example'));
    check('compose offers attachments', await evaluate(`!!${button('Attach files')}`));
    await typeInto('#compose-to', 'priya@clientco.example');
    await act(`__type('#compose-subject', 'Synthetic check')`);
    await sleep(2500);
    check('autosave reaches Gmail Drafts', (await text()).includes('Saved to Gmail Drafts'));
    await shot('p06-compose-saved-1920', { width: 1920 });
    await act(`[...document.querySelectorAll('[role=dialog] button')].find((b) => /^Send/.test(b.textContent.trim())).click()`);
    await sleep(300);
    check('send asks for confirmation with the account', (await text()).includes('Send this message?'));
    await shot('p06-send-confirm-1920', { width: 1920 });
    gmail.sendFail = true;
    await act(`__clickExact('button', 'Send now')`);
    await sleep(600);
    check('a refused send shows an error and no success', (await text()).includes('Nothing was sent') && !(await text()).includes('Message sent'));
    await shot('p06-send-error-1920', { width: 1920 });
    gmail.sendFail = false;
    await act(`[...document.querySelectorAll('[role=dialog] button')].find((b) => /^Send/.test(b.textContent.trim())).click()`);
    await sleep(300);
    await act(`__clickExact('button', 'Send now')`);
    await sleep(800);
    check('Message sent appears only after Gmail accepts', (await text()).includes('Gmail accepted'));
    const sent = gmail.writes.filter((w) => w.path.endsWith('/send'));
    check('the browser never sends a From address', sent.length === 2 && sent.every((w) => !('from' in w)));
    await shot('p06-sent-1920', { width: 1920 });

    // Reply and forward from the receiving account; the From selector marks accounts that cannot send.
    for (const [mode, width] of [
        ['Reply', 1440],
        ['Forward', 390],
    ]) {
        const viewport = width < 768 ? MOBILE : DESKTOP;
        await open('/dashboard', viewport);
        await pick('Personal');
        await evaluate('sessionStorage.clear(), true');
        await act(
            `[...document.querySelectorAll('ul[aria-label=Messages] li button')].find((b) => b.textContent.includes('Weekend reading list')).click()`,
        );
        await sleep(600);
        await act(`${button(mode)}.click()`);
        await sleep(400);
        check(`${mode.toLowerCase()} starts from the receiving account`, (await text()).includes('Sending as alex.personal@gmail.example'));
        if (mode === 'Forward') check('forward keeps the original attachment', (await text()).includes('planning-notes.pdf'));
        await shot(`p06-${mode.toLowerCase()}-${width}`, viewport);
    }
    await open('/dashboard', DESKTOP);
    await pick('Personal');
    await act(`${button('Compose')}.click()`);
    await sleep(300);
    await act(
        `(() => { const t = document.querySelector('#compose-from'); t.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })); t.click(); })()`,
    );
    await sleep(300);
    check(
        'From selector marks read-only and expired accounts',
        (await text()).includes('read-only, upgrade to send') && (await text()).includes('reconnect required'),
    );
    await shot('p06-from-selector-1440', DESKTOP);
}

/** Phase 07: real controller with synthetic, independently paginated Gmail account streams. */
async function phase07Scenarios(text) {
    console.info('Browser: Phase 07 unified scenarios');
    const rows = () =>
        evaluate(
            `[...document.querySelectorAll('ul[aria-label=Messages] > li')].map((e) => ({id:e.dataset.threadId, account:e.dataset.accountId, at:e.dataset.receivedAt}))`,
        );
    const waitRows = async () => {
        for (let i = 0; i < 40 && !(await rows()).length; i++) await sleep(150);
    };
    const timing = [];
    for (const width of [360, 390, 768, 1024, 1440, 1920]) {
        const viewport = { width, height: width < 768 ? 844 : 1000 };
        const before = gmail.reads;
        const start = performance.now();
        await open('/dashboard#/all', viewport);
        await waitRows();
        const first = await rows();
        timing.push({ synthetic: true, width, firstLoadMs: Math.round(performance.now() - start), appReadRequests: gmail.reads - before });
        check(
            `unified has fifty chronological unique rows at ${width}`,
            first.length === 50 && new Set(first.map((r) => r.id)).size === 50 && first.every((r, i) => !i || r.at <= first[i - 1].at),
        );
        check(`unified retains fresh and cached account identities at ${width}`, new Set(first.map((r) => r.account)).size === 4);
        await shot(`p07-unified-${width}`, viewport);
        console.info(`Browser: unified light/dark at ${width}`);
        await evaluate(`document.documentElement.classList.add('dark')`);
        await shot(`p07-unified-dark-${width}`, viewport);
        await evaluate(`document.documentElement.classList.remove('dark')`);
        if (width >= 1024) {
            await act(`__click('nav[aria-label=Accounts] button', 'Personal')`);
            const reads = gmail.reads;
            const cached = performance.now();
            await act(`__click('nav[aria-label=Accounts] button', 'All accounts')`);
            check(`unified memory cache is reused at ${width}`, gmail.reads === reads);
            timing.push({ synthetic: true, width, cachedSwitchMs: Math.round(performance.now() - cached) });
        }
    }
    const before = await rows();
    let start = performance.now();
    await act(`document.querySelector('button[aria-label=Older]').click()`);
    await sleep(500);
    const second = await rows();
    check(
        'unified Older retains independent cursors without overlap',
        second.length === 50 && second.every((r) => !before.some((b) => b.id === r.id)),
    );
    timing.push({ synthetic: true, paginationMs: Math.round(performance.now() - start) });
    await shot('p07-pagination-1920', { width: 1920, height: 1000 });
    await act(`document.querySelector('button[aria-label="Select all on this page"]').click()`);
    check('unified bulk selection identifies read-only account groups', (await text()).includes('read-only accounts'));
    await shot('p07-bulk-1920', { width: 1920, height: 1000 });
    await act(`document.querySelector('button[aria-label="Deselect all"]').click()`);

    await act(`__clickExact('button', 'Accounts · All')`);
    await shot('p07-account-filter-1920', { width: 1920, height: 1000 });
    await act(`__clickExact('button', 'Clear selections'); __clickExact('button', 'Done')`);
    check('clearing account selections shows honest empty scope', (await text()).includes('No accounts selected'));
    await act(`__clickExact('button', 'Accounts · 0')`);
    await act(`__clickExact('button', 'All accounts'); __clickExact('button', 'Done')`);
    for (const query of ['is:unread', 'has:attachment']) {
        start = performance.now();
        await act(`location.hash = '#/all/search/' + encodeURIComponent(${JSON.stringify(query)})`);
        await waitRows();
        check(`cross-account ${query} retains fresh and cached source accounts`, new Set((await rows()).map((r) => r.account)).size === 4);
        timing.push({ synthetic: true, search: query, ms: Math.round(performance.now() - start) });
        await shot(`p07-search-${query.split(':')[1]}-1920`, { width: 1920, height: 1000 });
    }
    for (const width of [360, 390, 768, 1024, 1440, 1920]) {
        const viewport = { width, height: width < 768 ? 844 : 1000 };
        await open('/dashboard#/all', viewport);
        await act(`document.querySelector('button[aria-label="Advanced search"]').click()`);
        check(`advanced real filters fit at ${width}`, (await text()).includes('Does not contain') && (await text()).includes('Clear selections'));
        await shot(`p07-advanced-${width}`, viewport);
    }
    await act(`__type('#adv-from', 'sender@example.test'); __clickExact('[role=dialog] button', 'Clear selections')`);
    check(
        'advanced account controls do not submit the form',
        await evaluate(`document.querySelector('[role=dialog] #adv-from')?.value === 'sender@example.test'`),
    );
    await act(`__clickExact('[role=dialog] button', 'All accounts'); __clickExact('[role=dialog] button', 'Reset')`);
    check('advanced reset clears fields and keeps the form open', await evaluate(`document.querySelector('[role=dialog] #adv-from')?.value === ''`));
    await open('/dashboard#/all', DESKTOP);
    await act(`__clickExact('button', 'Accounts · All')`);
    await act(`__clickExact('button', 'Clear selections')`);
    await act(`document.querySelector('button[aria-label="Include Personal"]').click(); __clickExact('button', 'Done')`);
    await waitRows();
    check('single account filter excludes other provider identities', new Set((await rows()).map((r) => r.account)).size === 1);
    await shot('p07-filtered-1440', DESKTOP);
    const selectedAccount = (await rows())[0].account;
    gmail.failAccount = selectedAccount;
    await act(`document.querySelector('button[aria-label=Refresh]').click()`);
    for (let i = 0; i < 40 && !(await text()).includes('Retry account'); i++) await sleep(150);
    check(
        'failed account reports partial result and independent retry',
        (await text()).includes('Retry account') && (await text()).includes('incomplete'),
    );
    await shot('p07-partial-1440', DESKTOP);
    check('temporary failure preserves cached messages', (await rows()).length > 0);
    gmail.failAccount = null;
    await act(`__clickExact('button', 'Retry account')`);
    for (let i = 0; i < 40 && (await text()).includes('Retry account'); i++) await sleep(150);
    await waitRows();
    check('independent retry restores selected account', (await rows()).length > 0);
    await open('/dashboard#/all', MOBILE);
    await act(`__clickExact('button', 'Open navigation')`);
    await shot('p07-mobile-navigation-390', MOBILE);
    console.table(timing);
    benchmarks.push(...timing);
}

/** Phase 08: sync settings, safety switch, status poll, unread badge and in-app notification across viewports. */
async function phase08Scenarios(text) {
    console.info('Browser: Phase 08 sync and notification scenarios');
    if (process.env.UI_CACHE_FIXTURES === 'true') {
        gmail.delayMs = 2500;
        for (const label of ['initial', 'browser reload']) {
            await open('/dashboard#/all', DESKTOP);
            check(`database cache visible during synchronization after ${label}`, (await text()).includes('Persisted synthetic inbox') &&
                !(await evaluate(`!!document.querySelector('[role="status"][aria-label="Loading messages"]')`)));
            check(`subtle syncing indicator preserves loaded rows after ${label}`, (await text()).includes('Syncing') &&
                (await evaluate(`document.querySelectorAll('ul[aria-label=Messages] > li').length`)) > 0);
        }
        gmail.delayMs = 0;
        await sleep(2700);
    }
    for (const width of [360, 390, 768, 1024, 1440, 1920]) {
        const viewport = { width, height: width < 768 ? 844 : 1000 };
        await open('/settings/mail', viewport);
        // The status poll is asynchronous; wait for its fixture response instead of sampling the loading state.
        for (let i = 0; i < 30 && !(await text()).includes('Reconnect required'); i++) await sleep(100);
        const pageText = await text();
        check(
            `sync settings show safety switch off at ${width}`,
            pageText.includes('EMAIL_BACKGROUND_SYNC_ENABLED=false') &&
                (await evaluate(`!![...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Sync now' && b.disabled)`)) &&
                (await evaluate(
                    `!![...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Retry failed accounts' && b.disabled)`,
                )),
        );
        check(
            `sync settings show account sync status and quiet hours at ${width}`,
            (await evaluate(`!!document.querySelector('[aria-label="Account sync status"]')`)) &&
                pageText.includes('Work') &&
                pageText.includes('Reconnect required') &&
                pageText.includes('Quiet hours') &&
                pageText.includes('Notification privacy'),
        );
        await shot(`p08-settings-mail-${width}`, viewport);
        if (width === 390 || width === 1440) {
            await evaluate(`document.querySelector('[aria-label="Account sync status"]').scrollIntoView({block:'center'})`);
            await shot(`p08-settings-sync-${width}`, viewport);
        }
    }

    // In-app notification + unread title update from local /mail/sync-status poll on desktop and mobile.
    let phase = 1;
    let workId = '1';
    gmail.notifReads = 0;
    gmail.syncPoll = () => ({
        sync: { enabled: true, seconds: 60 },
        available: true,
        accounts: [
            {
                id: workId,
                health: 'up_to_date',
                lastSyncedAt: '2026-12-03T10:01:00Z',
                error: null,
                unread: phase === 1 ? 12 : 15,
                muted: false,
                version: phase === 1 ? 'v1' : 'v2',
            },
        ],
        notifications:
            phase === 1
                ? []
                : [
                      {
                          id: 101,
                          accountId: workId,
                          threadId: `${workId}:t1`,
                          sender: 'Lena Ortiz',
                          subject: 'Phase 08 synthetic alert',
                          silent: false,
                          read: false,
                          at: '2026-12-03T10:01:00Z',
                      },
                  ],
        unseen: phase === 1 ? 0 : 1,
        latestId: phase === 1 ? 100 : 101,
        quiet: false,
    });

    await open('/dashboard#/all', DESKTOP);
    await sleep(450);
    workId =
        (await evaluate(
            `document.querySelector('ul[aria-label=Messages] > li')?.dataset.accountId ?? document.querySelector('[data-account-id]')?.dataset.accountId ?? '1'`,
        )) || '1';
    phase = 2;
    await act(`document.dispatchEvent(new Event('visibilitychange'))`);
    for (let i = 0; i < 30 && !(await text()).includes('Phase 08 synthetic alert'); i++) await sleep(150);
    check(
        'sync-status poll surfaces in-app new-mail notice and updates unread tab title',
        (await text()).includes('Phase 08 synthetic alert') && /^\(\d+\+?\)\s/.test(await evaluate('document.title')) && gmail.notifReads > 0,
    );
    await shot('p08-sync-notice-1440', DESKTOP);
    check('synthetic unread update reaches the account badge automatically', await evaluate(`!![...document.querySelectorAll('nav[aria-label=Accounts] button')].find(b => b.getAttribute('aria-label')?.startsWith('Work') && b.getAttribute('aria-label')?.includes('15 unread'))`));
    // A separate Chrome tab shares only cookies/storage, not React state or an in-memory watermark.
    const readsBeforeSecondTab = gmail.notifReads;
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const tab = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.id === targetId);
    const socket = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((resolve) => socket.addEventListener('open', resolve));
    let sequence = 0;
    const replies = new Map();
    const sendTab = (method, params = {}) => new Promise((resolve, reject) => {
        const id = ++sequence;
        replies.set(id, (m) => m.error ? reject(new Error(m.error.message)) : resolve(m.result));
        socket.send(JSON.stringify({ id, method, params }));
    });
    socket.addEventListener('message', (event) => {
        const message = JSON.parse(event.data);
        if (message.id) { replies.get(message.id)?.(message); replies.delete(message.id); }
        else if (message.method === 'Fetch.requestPaused') void guardedBrowserRequest(message.params, sendTab);
    });
    try {
        await sendTab('Fetch.enable', { patterns: [{ urlPattern: 'http://*', requestStage: 'Request' }, { urlPattern: 'https://*', requestStage: 'Request' }] });
        await sendTab('Page.navigate', { url: APP + '/dashboard#/all' });
        let secondText = '';
        for (let i = 0; i < 40; i++) {
            secondText = (await sendTab('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true })).result.value ?? '';
            if (secondText.includes('Primary') && !secondText.includes('Loading messages')) break;
            await sleep(150);
        }
        await sleep(600);
        secondText = (await sendTab('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true })).result.value ?? '';
        check('second real browser tab does not repeat the synthetic notification', secondText.includes('Primary') && !secondText.includes('Phase 08 synthetic alert') && gmail.notifReads === readsBeforeSecondTab);
    } finally {
        socket.close();
        await send('Target.closeTarget', { targetId });
    }
    await open('/dashboard#/all', MOBILE);
    await sleep(300);
    // Poll 2 already raised the watermark; test mobile layout with an active unread badge and notice by bumping id.
    phase = 2;
    gmail.syncPoll = () => ({
        sync: { enabled: true, seconds: 60 },
        available: true,
        accounts: [{ id: workId, health: 'up_to_date', lastSyncedAt: '2026-12-03T10:02:00Z', error: null, unread: 16, muted: false, version: 'v3' }],
        notifications: [
            {
                id: 102,
                accountId: workId,
                threadId: `${workId}:t1`,
                sender: 'Lena Ortiz',
                subject: 'Mobile synthetic alert',
                silent: false,
                read: false,
                at: '2026-12-03T10:02:00Z',
            },
        ],
        unseen: 1,
        latestId: 102,
        quiet: false,
    });
    await act(`document.dispatchEvent(new Event('visibilitychange'))`);
    for (let i = 0; i < 30 && !(await text()).includes('Mobile synthetic alert'); i++) await sleep(150);
    check('mobile view renders in-app sync notification without overflow', (await text()).includes('Mobile synthetic alert'));
    await shot('p08-sync-notice-390', MOBILE);
    await act(`document.querySelector('button[aria-label=Dismiss]')?.click()`);
    await sleep(200);
    check('dismissing sync notification clears the banner', !(await text()).includes('Mobile synthetic alert'));
    gmail.syncPoll = null;
}

async function phase09Scenarios() {
    const search = (name) => act(`__type('input[aria-label="Find an account"]', ${JSON.stringify(name)})`);
    for (const width of [360, 390, 768, 1024, 1440, 1920]) {
        const vp = { width, height: width < 768 ? 844 : 1000 };
        await open('/settings/accounts', vp);
        check(`fifty accounts render at ${width}`, await ready(`document.querySelectorAll('ul[aria-label="Connected accounts"] > li').length === 50`));
        await search('Work');
        await act(`__click('ul[aria-label="Connected accounts"] button', 'Edit')`);
        check(`account search and diagnostics at ${width}`, await evaluate(`document.querySelectorAll('ul[aria-label="Connected accounts"] > li').length === 1 && !!document.querySelector('[aria-label="Connection diagnostics for Work"]')`));
        await act(`__clickExact('button', 'Clear local cache')`);
        check(`cache cleanup needs explicit confirmation at ${width}`, await evaluate(`document.querySelector('[role=dialog]').innerText.includes('Credentials, settings, drafts')`));
        await act(`__clickExact('[role=dialog] button', 'Cancel')`);
        await shot(`p09-accounts-${width}`, vp);
        await act(`__click('button', 'Switch account')`);
        check(`switcher contains fifty accounts at ${width}`, await evaluate(`document.querySelectorAll('[role=dialog] ul[aria-label=Accounts] > li').length === 51`));
        await act(`__type('[role=dialog] input[aria-label="Search accounts"]', 'Mailbox 50')`);
        check(`switcher filters large account list at ${width}`, await evaluate(`document.querySelectorAll('[role=dialog] ul[aria-label=Accounts] > li').length === 1 && document.querySelector('[role=dialog]').innerText.includes('Mailbox 50')`));
        await shot(`p09-switcher-${width}`, vp);
        await open('/settings/mail', vp);
        check(`read-only default remains visible at ${width}`, await evaluate(`document.querySelector('[aria-label="Default sending account"]').textContent.includes('Work') && document.body.innerText.includes('The default account cannot send yet')`));
        await shot(`p09-preferences-${width}`, vp);
    }
    await open('/settings/accounts', DESKTOP);
    await search('Mailbox 50');
    const lastId = await evaluate(`document.querySelector('ul[aria-label="Connected accounts"] > li').dataset.accountId`);
    await act(`__click('button', 'Move Mailbox 50 up')`);
    await sleep(500);
    await open('/settings/accounts', DESKTOP);
    check('reordering persists across document reload', await evaluate(`[...document.querySelectorAll('ul[aria-label="Connected accounts"] > li')].findIndex(li => li.dataset.accountId === ${JSON.stringify(lastId)}) === 48`));
    await search('Mailbox 50');
    await act(`__click('ul[aria-label="Connected accounts"] button', 'Edit')`);
    await act(`__clickExact('button', 'Make default')`);
    await sleep(500);
    await open('/settings/mail', DESKTOP);
    check('default account change persists in mail preferences', await ready(`document.querySelector('[aria-label="Default sending account"]').textContent.includes('Mailbox 50')`));
    await act(`document.querySelector('#timezone').click()`);
    await act(`__clickExact('[role=option]', 'UTC')`);
    await act(`[...document.querySelectorAll('label')].find(l => l.textContent.trim().startsWith('Load Google account photos')).querySelector('[role=checkbox]').click()`);
    await act(`__clickExact('button', 'Save preferences')`);
    await sleep(500);
    await open('/settings/mail', DESKTOP);
    check('UTC preference persists and remains selectable', await evaluate(`document.querySelector('#timezone').textContent.includes('UTC')`));
    check('account-photo privacy persists without changing email-image privacy', await evaluate(`(() => { const field = text => [...document.querySelectorAll('label')].find(l => l.textContent.trim().startsWith(text))?.querySelector('[role=checkbox]'); return field('Load Google account photos')?.getAttribute('aria-checked') === 'false' && field('Block remote images until I allow them')?.getAttribute('aria-checked') === 'true'; })()`));
    check('server sync switch remains visibly off', await evaluate(`document.body.innerText.includes('EMAIL_BACKGROUND_SYNC_ENABLED=false') && [...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Sync now').disabled`));
    await open('/settings/accounts', DESKTOP);
    await search('Work');
    await act(`__click('ul[aria-label="Connected accounts"] button', 'Edit')`);
    await act(`__type('input[id$="-nick"]', 'Work reviewed')`);
    await act(`__clickExact('button', 'Save')`);
    check('account rename reaches rendered settings', await ready(`document.querySelector('[aria-label="Connection diagnostics for Work reviewed"]') !== null`));
    await act(`__click('button[aria-label=Sage]');`);
    await sleep(400);
    await act(`__click('button[aria-label=Globe]');`);
    await sleep(400);
    await open('/settings/accounts', DESKTOP);
    await search('Work reviewed');
    await act(`__click('ul[aria-label="Connected accounts"] button', 'Edit')`);
    check('nickname color and icon survive reload', await evaluate(`document.querySelector('button[aria-label=Sage]').getAttribute('aria-pressed') === 'true' && document.querySelector('button[aria-label=Globe]').getAttribute('aria-pressed') === 'true'`));
    await act(`__clickExact('button', 'Clear local cache')`);
    await act(`__clickExact('[role=dialog] button', 'Clear local cache')`);
    await sleep(1000);
    check('confirmed cache cleanup reloads without removing accounts', await ready(`document.querySelectorAll('ul[aria-label="Connected accounts"] > li').length === 50`));
    await shot('p09-cache-cleared-1440', DESKTOP);
}

async function phase10SecurityScenarios() {
    await open('/dashboard#/all', DESKTOP);
    for (let i = 0; i < 40 && !(await evaluate(`!!document.querySelector('li[data-thread-id] button:last-of-type')`)); i++) await sleep(150);
    await act(`document.querySelector('li[data-thread-id] button:last-of-type').click()`);
    for (let i = 0; i < 30 && !(await evaluate(`!!document.querySelector('iframe')`)); i++) await sleep(150);
    check('HTML reader has no script permission and keeps restrictive content policy', await evaluate(`(() => { const f=document.querySelector('iframe'); return !!f && !f.sandbox.contains('allow-scripts') && f.srcdoc.includes("default-src 'none'"); })()`));
    await evaluate(`window.__auditXssExecuted=false; document.querySelector('iframe').srcdoc='<script>parent.__auditXssExecuted=true</script><img src="data:image/png,broken" onerror="parent.__auditXssExecuted=true">';`);
    await sleep(300);
    check('sandbox blocks deliberately hostile synthetic reader HTML', await evaluate(`window.__auditXssExecuted === false`));
    await open('/dashboard#/all', DESKTOP);
    await act(`__clickExact('button', 'Compose')`);
    check('composer receives keyboard focus inside its dialog', await evaluate(`!!document.activeElement.closest('[role=dialog]')`));
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(250);
    check('Escape closes an untouched composer', await evaluate(`!document.querySelector('[role=dialog]')`));
    await phase10ContrastScenarios();
}

async function phase10ContrastScenarios() {
    await open('/dashboard#/all', DESKTOP);
    const luminance = hex => {
        let value = hex.trim().replace('#', '');
        if (value.length === 3) value = [...value].map(c => c + c).join('');
        if (!/^[0-9a-f]{6}$/i.test(value)) throw new Error('Unsupported contrast color token.');
        const rgb = value.match(/../g).map(v => parseInt(v,16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
        return .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2];
    };
    const ratio = (a,b) => {const x=luminance(a),y=luminance(b);return Math.round((Math.max(x,y)+.05)/(Math.min(x,y)+.05)*100)/100;};
    if (ratio('#000', '#fff') !== 21) throw new Error('Contrast calculation self-check failed.');
    for (const theme of ['light','dark']) {
        await evaluate(`document.documentElement.classList.toggle('dark', ${theme === 'dark'})`);
        const colors = await evaluate(`Object.fromEntries(['--warning','--surface','--primary','--primary-foreground','--brand'].map(k=>[k,getComputedStyle(document.documentElement).getPropertyValue(k).trim()]))`);
        benchmarks.push({synthetic:true, contrastTheme:theme, warningOnSurface:ratio(colors['--warning'],colors['--surface']), primaryButton:ratio(colors['--primary'],colors['--primary-foreground']), whiteOnBrand:ratio(colors['--brand'],'#ffffff')});
        await shot(`p10-contrast-${theme}-1440`,DESKTOP);
    }
    await evaluate(`document.documentElement.classList.remove('dark')`);
}

async function accountRailScenarios() {
    const count = Number(process.env.UI_ACCOUNT_COUNT);
    await open('/dashboard#/all', DESKTOP);
    const ids = await evaluate(`JSON.parse(document.getElementById('app').dataset.page).props.mailbox.accounts.map(a=>a.id)`);
    gmail.syncPoll = () => ({available:false, sync:{enabled:true,seconds:60}, accounts:ids.map(id=>({id,health:'connected',lastSyncedAt:null,error:null,unread:12,muted:false,version:'rail-stable'})),notifications:[],unseen:0,latestId:0,quiet:false});
    await act(`document.querySelector('nav[aria-label=Accounts] ul button').click()`);
    const selectedHash = await evaluate('location.hash');
    const order = await evaluate(`[...document.querySelectorAll('nav[aria-label=Accounts] ul button')].map(b=>b.getAttribute('aria-label').split(' · ').slice(0,2).join(' · '))`);
    check(`${count} rail accounts default expanded`, order.length === count && await evaluate(`document.querySelector('button[aria-label="Hide accounts"]').getAttribute('aria-expanded') === 'true'`));
    check(`${count} hamburger geometry is exact`, await evaluate(`(() => { const s=document.querySelector('button[aria-label="Hide accounts"] svg'), l=[...s.querySelectorAll('line')]; return s.getAttribute('width')==='24' && s.getAttribute('height')==='24' && s.getAttribute('stroke-width')==='2' && s.getAttribute('stroke-linecap')==='round' && l.length===3 && l.every((n,i)=>n.getAttribute('x1')==='4' && n.getAttribute('x2')==='20' && Number(n.getAttribute('y1'))===6+i*6 && n.getAttribute('y1')===n.getAttribute('y2')); })()`));
    await act(`document.querySelector('button[aria-label="Hide accounts"]').click()`);
    await ready(`!!document.querySelector('button[aria-label="Show accounts"]:not(:disabled)')`);
    await open('/dashboard' + selectedHash, DESKTOP);
    check(`${count} collapsed preference survives refresh`, await evaluate(`document.querySelector('button[aria-label="Show accounts"]')?.getAttribute('aria-expanded') === 'false'`));
    check(`${count} synthetic logout succeeds`, await evaluate(`fetch('/logout', { method:'POST', headers:{'X-XSRF-TOKEN':decodeURIComponent(document.cookie.split('; ').find(c=>c.startsWith('XSRF-TOKEN=')).slice(11))} }).then(r=>r.ok)`));
    await login(env('UI_MEMBER_EMAIL'), env('UI_MEMBER_PASSWORD'));
    check(`${count} collapsed preference survives logout/login`, await evaluate(`document.querySelector('button[aria-label="Show accounts"]')?.getAttribute('aria-expanded') === 'false'`));
    await act(`document.querySelector('button[aria-label="Show accounts"]').click()`);
    await ready(`!!document.querySelector('button[aria-label="Hide accounts"]:not(:disabled)')`);

    for (const width of [360, 768, 1440]) {
        const vp = {width, height: width < 768 ? 844 : 960};
        for (const theme of ['light', 'dark']) {
            await open('/dashboard' + selectedHash, vp);
            await evaluate(`document.documentElement.classList.toggle('dark', ${theme === 'dark'})`);
            if (width < 1024) await act(`__click('button', 'Open navigation')`);
            const scope = width < 1024 ? '[role=dialog] nav[aria-label=Accounts]' : 'nav[aria-label=Accounts]';
            await evaluate(`window.__rail = document.querySelector(${JSON.stringify(scope)}); true`);
            console.info('Rail before', count, width, theme, await evaluate(`JSON.stringify({expanded:__rail.querySelector('button[aria-expanded]').getAttribute('aria-expanded'),saved:JSON.parse(document.getElementById('app').dataset.page).props.preferences.accountRailCollapsed,connected:__rail.isConnected})`));
            const before = await evaluate(`({ hash: location.hash, active: __rail.querySelector('ul button[aria-current=true]')?.getAttribute('aria-label'), badges:[...__rail.querySelectorAll('ul span[aria-hidden=true]')].map(e=>e.textContent) })`);
            await shot(`rail-${count}-${theme}-${width}-expanded`, vp);
            await act(`__rail.querySelector('button[aria-expanded]').focus()`);
            await send('Input.dispatchKeyEvent', {type:'keyDown',key:'Enter',code:'Enter',text:'\r',unmodifiedText:'\r',windowsVirtualKeyCode:13});
            await send('Input.dispatchKeyEvent', {type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
            await ready(`__rail.querySelector('button[aria-expanded]').getAttribute('aria-expanded')==='false' && !__rail.querySelector('button[aria-expanded]').disabled`);
            await sleep(250);
            const geometry = await evaluate(`(() => { const b=__rail.querySelector('button[aria-expanded]'), p=document.getElementById(b.getAttribute('aria-controls')); return {expanded:b.getAttribute('aria-expanded'),title:b.title,inert:p.inert,hidden:p.getAttribute('aria-hidden'),height:p.getBoundingClientRect().height,connected:__rail.isConnected}; })()`);
            check(`${count}/${width}/${theme} collapse removes space and disables hidden account focus`, geometry.expanded==='false' && geometry.title==='Show accounts' && geometry.inert && geometry.hidden==='true' && geometry.height<=1, JSON.stringify(geometry));
            check(`${count}/${width}/${theme} selection and rail width unchanged`, await evaluate(`location.hash === ${JSON.stringify(before.hash)} && __rail.offsetWidth===76 && __rail.querySelector('ul button[aria-current=true]')?.getAttribute('aria-label')===${JSON.stringify(before.active)}`));
            check(`${count}/${width}/${theme} Add Account remains visible`, await evaluate(`(() => { const r=__rail.querySelector('button[aria-label="Add another Google account"]').getBoundingClientRect(); return r.height===44 && r.top>=0 && r.bottom<=innerHeight; })()`));
            await shot(`rail-${count}-${theme}-${width}-collapsed`, vp);
            await act(`__rail.querySelector('button[aria-expanded]').click()`);
            await ready(`__rail.querySelector('button[aria-expanded]').getAttribute('aria-expanded')==='true' && !__rail.querySelector('button[aria-expanded]').disabled`);
            await sleep(250);
            check(`${count}/${width}/${theme} order and badges restore`, await evaluate(`JSON.stringify([...__rail.querySelectorAll('ul button')].map(b=>b.getAttribute('aria-label').split(' · ').slice(0,2).join(' · ')))===${JSON.stringify(JSON.stringify(order))} && JSON.stringify([...__rail.querySelectorAll('ul span[aria-hidden=true]')].map(e=>e.textContent))===${JSON.stringify(JSON.stringify(before.badges))}`));
            check(`${count}/${width}/${theme} account list retains scrolling`, await evaluate(`(() => { const u=__rail.querySelector('ul'); u.scrollTop=u.scrollHeight; return (u.scrollHeight<=u.clientHeight || u.scrollTop>0) && getComputedStyle(u).overflowY==='auto'; })()`));
        }
    }
    await send('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    check(`${count} reduced motion disables transition`, await evaluate(`getComputedStyle(document.getElementById(__rail.querySelector('button[aria-expanded]').getAttribute('aria-controls'))).transitionProperty==='none'`));
    await send('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
    await act(`__rail.querySelector('button[aria-label="Hide accounts"]').click()`);
    await ready(`!__rail.querySelector('button[aria-expanded]').disabled`);
    check(`${count} normal motion retains a lightweight transition`, await evaluate(`getComputedStyle(document.getElementById(__rail.querySelector('button[aria-expanded]').getAttribute('aria-controls'))).transitionDuration.split(',').some(t=>parseFloat(t)>0)`));
    await act(`document.querySelector('button[aria-label^="Switch account"]').click()`);
    check(`${count} collapsed rail keeps every account in the switcher`, await evaluate(`document.querySelectorAll('[role=dialog] button[data-account-option]').length===${count + 1}`));
    await send('Input.dispatchKeyEvent', {type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await send('Input.dispatchKeyEvent', {type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await sleep(250);
    await act(`__rail.querySelector('button[aria-label="Add another Google account"]').click()`);
    check(`${count} Add Account still opens its dialog while collapsed`, await evaluate(`!!document.querySelector('[role=dialog]') && document.body.innerText.includes('Continue with Google')`));
}

async function phase10ScaleScenarios() {
    const count = Number(process.env.UI_ACCOUNT_COUNT);
    const viewport = { width: 1440, height: 1000 };
    await open('/settings/accounts', viewport);
    const ids = await evaluate(`[...document.querySelectorAll('ul[aria-label="Connected accounts"] > li')].map(li => li.dataset.accountId)`);
    check(`${count} synthetic accounts are isolated and rendered`, ids.length === count);
    let syncVersion = 'stable';
    gmail.syncPoll = () => ({ sync: { enabled: true, seconds: 60 }, available: false,
        accounts: ids.map(id => ({ id, health: 'connected', lastSyncedAt: null, error: null, unread: 999999, muted: false, version: syncVersion })),
        notifications: [], unseen: 0, latestId: 0, quiet: false });
    const start = performance.now();
    await open('/dashboard#/all', viewport);
    for (let i = 0; i < 40 && !(await evaluate(`document.querySelectorAll('ul[aria-label=Messages] > li').length`)); i++) await sleep(100);
    const ms = Math.round(performance.now() - start);
    check(`${count} accounts retain cached inbox rows`, await evaluate(`document.querySelectorAll('ul[aria-label=Messages] > li').length > 0`));
    check(`${count} accounts keep large unread badges bounded`, await evaluate(`document.title.startsWith('(999+)') && [...document.querySelectorAll('nav[aria-label=Accounts] span')].some(n=>n.textContent==='99+')`));
    if (count === 10) {
        await sleep(1500);
        const initialReads = gmail.reads;
        console.info('Checking disabled-sync idle window (61 seconds, local status polls only).');
        await sleep(61_000);
        syncVersion = 'changed-while-disabled';
        await act(`window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange'));`);
        await sleep(300);
        check('disabled sync makes no provider-view requests after idle, focus or changed local status', gmail.reads === initialReads);
    }
    await act(`const trigger=[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')?.startsWith('Switch account')); trigger.focus(); trigger.click();`);
    const ax = await send('Accessibility.getFullAXTree');
    check(`${count} account switcher has an accessible dialog`, ax.nodes.some(n => n.role?.value === 'dialog' && n.name?.value === 'Your accounts'));
    check(`${count} switcher traps focus inside modal`, await evaluate(`!!document.activeElement.closest('[role=dialog]')`));
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    check(`${count} keyboard Tab remains in switcher`, await evaluate(`!!document.activeElement.closest('[role=dialog]')`));
    await act(`__type('[role=dialog] input[aria-label="Search accounts"]', 'Mailbox ${String(count).padStart(2, '0')}')`);
    check(`${count} switcher search finds the last account`, await evaluate(`document.querySelectorAll('[role=dialog] button[data-account-option]').length === 1`));
    await shot(`p10-scale-${count}-1440`, viewport);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(200);
    check(`${count} Escape closes dialog and restores focus`, await evaluate(`!document.querySelector('[role=dialog]') && document.activeElement.getAttribute('aria-label')?.startsWith('Switch account')`));
    const metrics = await send('Performance.getMetrics');
    benchmarks.push({ synthetic: true, accounts: count, cachedNavigationMs: ms,
        jsHeapBytes: metrics.metrics.find(m => m.name === 'JSHeapUsedSize')?.value ?? null, externalRequestsAllowed: 0 });
    await open('/dashboard#/all', MOBILE);
    await act(`__click('button', 'Open navigation')`);
    await shot(`p10-scale-${count}-390`, MOBILE);
    check(`${count} mobile navigation exposes the account rail`, await evaluate(`document.querySelectorAll('[role=dialog] nav[aria-label=Accounts] button').length >= ${count}`));
    if (count === 100) await phase10ContrastScenarios();
    gmail.syncPoll = null;
}

await send('Performance.enable');
await send('Network.enable');
await send('Fetch.enable', {
    patterns: [
        { urlPattern: 'http://*', requestStage: 'Request' },
        { urlPattern: 'https://*', requestStage: 'Request' },
        { urlPattern: '*/mail/accounts/*', requestStage: 'Request' },
        { urlPattern: '*/mail/sync-status*', requestStage: 'Request' },
        { urlPattern: '*/mail/notifications/read', requestStage: 'Request' },
    ],
});
try {
if (MODE === 'rail') {
    await login(env('UI_MEMBER_EMAIL'), env('UI_MEMBER_PASSWORD'));
    await accountRailScenarios();
} else if (MODE === 'qa-scale') {
    await login(env('UI_MEMBER_EMAIL'), env('UI_MEMBER_PASSWORD'));
    await phase10ScaleScenarios();
} else if (MODE === 'settings') {
    await login(env('UI_MEMBER_EMAIL'), env('UI_MEMBER_PASSWORD'));
    await phase09Scenarios();
} else if (MODE === 'unified') {
    await login(env('UI_MEMBER_EMAIL'), env('UI_MEMBER_PASSWORD'));
    await phase07Scenarios(() => evaluate('document.body.innerText'));
} else if (MODE === 'sync') {
    await login(env('UI_MEMBER_EMAIL'), env('UI_MEMBER_PASSWORD'));
    await phase08Scenarios(() => evaluate('document.body.innerText'));
} else if (MODE === 'real') {
    await realScenarios();
    await signOut();
    await login(env('UI_MEMBER_EMAIL'), env('UI_MEMBER_PASSWORD'));
    await phase08Scenarios(() => evaluate('document.body.innerText'));
    await phase10SecurityScenarios();
} else await demoScenarios();

console.table(report);
const bad = report.filter((r) => r.overflow);
console.log(bad.length ? `HORIZONTAL OVERFLOW: ${bad.map((b) => b.name).join(', ')}` : 'No horizontal overflow in any screenshot.');
if (checks.length) console.table(checks);
const failed = checks.filter((c) => c.result !== 'pass');
writeFileSync(join(OUT, 'browser-results.json'), JSON.stringify({ mode: MODE, report, checks, benchmarks, network: { externalRequestsBlocked, externalRequestsAllowed: 0 } }, null, 2));
console.log(
    JSON.stringify({
        checks: checks.length,
        passed: checks.length - failed.length,
        failed: failed.length,
        screenshots: report.length,
        overflows: bad.length,
    }),
);

process.exitCode = bad.length || failed.length ? 1 : 0;
} finally {
    ws.close();
    chrome.kill();
}

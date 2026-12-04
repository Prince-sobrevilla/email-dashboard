import HeadingSmall from '@/components/heading-small';
import InputError from '@/components/input-error';
import { HEALTH_TEXT } from '@/components/mail/account-avatar';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import AppLayout from '@/layouts/app-layout';
import SettingsLayout from '@/layouts/settings/layout';
import { requestSync } from '@/lib/mail/background-sync';
import { useMailbox } from '@/lib/mail/context';
import { formatSyncTime } from '@/lib/mail/format';
import { canSendFrom, defaultAccount } from '@/lib/mail/selectors';
import type { Preferences, SharedData } from '@/types';
import type { SyncHealth } from '@/types/mail';
import { Head, Link, router, useForm, usePage } from '@inertiajs/react';
import { useMemo, useState } from 'react';

export default function MailSettings() {
    return (
        <AppLayout>
            <Head title="Mail preferences" />
            <SettingsLayout>
                <MailPreferences />
            </SettingsLayout>
        </AppLayout>
    );
}

const SYNC_OPTIONS: { value: Preferences['sync']['seconds']; label: string }[] = [
    { value: 30, label: 'Every 30 seconds' },
    { value: 60, label: 'Every minute' },
    { value: 120, label: 'Every 2 minutes' },
    { value: 300, label: 'Every 5 minutes' },
    { value: 900, label: 'Every 15 minutes' },
];

const HEALTH_TONE: Partial<Record<SyncHealth, string>> = {
    up_to_date: 'text-success',
    rate_limited: 'text-danger',
    temporary_error: 'text-danger',
    reconnect_required: 'text-danger',
};

/** Designed in the Figma visual language (no Figma frame exists for settings). */
function MailPreferences() {
    const { state, setDefaultAccount, updateAccount, isDemo } = useMailbox();
    const health = state.remote?.background?.accounts;
    const available = usePage<SharedData>().props.mailbox?.backgroundSync === true;
    const failed = health?.some((a) => a.health === 'rate_limited' || a.health === 'temporary_error') ?? false;
    const [syncMessage, setSyncMessage] = useState<string | null>(null);
    const [desktopMessage, setDesktopMessage] = useState<string | null>(null);
    const sync = (failedOnly: boolean) =>
        requestSync(failedOnly).then(
            (n) =>
                setSyncMessage(
                    n ? `Queued ${n} account${n === 1 ? '' : 's'}. Results appear here within a minute.` : 'No account can sync right now.',
                ),
            (e: Error) => setSyncMessage(e.message),
        );
    const selectable = state.accounts.filter((a) => a.status === 'connected' || a.status === 'error');
    const current = defaultAccount(state.accounts);
    const [signatureFor, setSignatureFor] = useState(current?.id ?? '');
    const signatureAccount = state.accounts.find((a) => a.id === signatureFor);
    const [signature, setSignature] = useState(signatureAccount?.signature ?? '');
    const [savedSignature, setSavedSignature] = useState(false);
    const [savingSignature, setSavingSignature] = useState(false);
    const [signatureError, setSignatureError] = useState<string | null>(null);

    // Saved per user on the server (user_preferences).
    const preferences = usePage<SharedData>().props.preferences!;
    const form = useForm({
        timezone: preferences.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
        notifications: preferences.notifications,
        privacy: preferences.privacy,
        sync: preferences.sync,
    });
    const zones = useMemo(
        () =>
            [
                ...new Set(
                    [
                        'UTC',
                        preferences.timezone,
                        Intl.DateTimeFormat().resolvedOptions().timeZone,
                        ...(typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []),
                    ].filter((v): v is string => !!v),
                ),
            ].sort(),
        [preferences.timezone],
    );

    return (
        <div className="space-y-12">
            <section className="space-y-4">
                <HeadingSmall
                    title="Default sending account"
                    description="Used for new messages from the All accounts view. Replies always start from the account that received the message."
                />
                <Select
                    value={selectable.some((a) => a.id === current?.id) ? current?.id : ''}
                    onValueChange={setDefaultAccount}
                    disabled={selectable.length === 0}
                >
                    <SelectTrigger className="max-w-md" aria-label="Default sending account">
                        <SelectValue placeholder={selectable.length ? 'Choose a connected account' : 'Reconnect an account'} />
                    </SelectTrigger>
                    <SelectContent>
                        {selectable.map((a) => (
                            <SelectItem key={a.id} value={a.id}>
                                {a.nickname} · {a.email}
                                {a.canModify === false ? ' (read-only)' : ''}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                {current && !canSendFrom(current) && (
                    <p className="text-warning text-xs">
                        The default account cannot send yet. Reconnect or upgrade its permissions, or choose another account.
                    </p>
                )}
            </section>

            <section className="space-y-4">
                <HeadingSmall title="Signatures" description="Each account has its own signature, added to new messages and replies." />
                <Select
                    value={signatureFor}
                    disabled={savingSignature}
                    onValueChange={(id) => {
                        setSignatureFor(id);
                        setSignature(state.accounts.find((a) => a.id === id)?.signature ?? '');
                        setSignatureError(null);
                        setSavedSignature(false);
                    }}
                >
                    <SelectTrigger className="max-w-md" aria-label="Account for signature">
                        <SelectValue placeholder="Choose an account" />
                    </SelectTrigger>
                    <SelectContent>
                        {state.accounts.map((a) => (
                            <SelectItem key={a.id} value={a.id}>
                                {a.nickname} · {a.email}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                <textarea
                    value={signature}
                    onChange={(e) => (setSignature(e.target.value), setSavedSignature(false))}
                    rows={4}
                    maxLength={2000}
                    disabled={savingSignature || !signatureAccount}
                    aria-label="Signature"
                    className="border-input bg-surface focus-visible:ring-ring block w-full max-w-md rounded-md border px-3 py-2 text-sm outline-none focus-visible:ring-2"
                />
                <div className="flex items-center gap-3">
                    <Button
                        disabled={savingSignature || !signatureAccount || signature === signatureAccount.signature}
                        onClick={() => {
                            if (isDemo) {
                                updateAccount(signatureFor, { signature });
                                setSavedSignature(true);
                                return;
                            }
                            setSavingSignature(true);
                            setSignatureError(null);
                            setSavedSignature(false);
                            router.patch(
                                `/email-accounts/${signatureFor}`,
                                { signature },
                                {
                                    preserveScroll: true,
                                    onSuccess: () => setSavedSignature(true),
                                    onError: (errors) => setSignatureError(Object.values(errors)[0] ?? 'Signature could not be saved.'),
                                    onFinish: () => setSavingSignature(false),
                                },
                            );
                        }}
                    >
                        {savingSignature ? 'Saving…' : 'Save signature'}
                    </Button>
                    {savedSignature && <span className="text-ink-muted text-xs">Saved{isDemo ? ' in this tab (demo)' : ''}.</span>}
                    {signatureError && (
                        <p role="alert" className="text-danger text-xs">
                            {signatureError}
                        </p>
                    )}
                </div>
            </section>

            <section className="space-y-5">
                <HeadingSmall
                    title="Sync, notifications and privacy"
                    description="How often accounts refresh, what alerts you, and how email content loads."
                />
                {!isDemo && !available && (
                    <p role="status" className="text-ink bg-danger-soft max-w-md rounded-[10px] px-3 py-2 text-[11px]">
                        Background sync is switched off on this server (EMAIL_BACKGROUND_SYNC_ENABLED=false). Your settings below are saved but
                        nothing syncs automatically; mail still loads when you open it or press Refresh.
                    </p>
                )}
                <p className="text-ink-muted bg-field-soft max-w-md rounded-[10px] px-3 py-2 text-[11px]">
                    Background sync runs on this computer while the app's queue worker and scheduler are running, even with the dashboard closed.
                    Nothing syncs while the computer is off; the next run catches up from where it stopped.
                </p>

                <fieldset className="space-y-3">
                    <legend className="text-sm font-medium">Sync</legend>
                    <label className="flex items-center gap-2 text-sm">
                        <Checkbox
                            checked={form.data.sync.enabled}
                            onCheckedChange={(c) => form.setData('sync', { ...form.data.sync, enabled: c === true })}
                        />
                        Check for new mail in the background
                    </label>
                    <div className="grid max-w-md gap-1.5">
                        <Label htmlFor="sync-interval">How often</Label>
                        <Select
                            value={String(form.data.sync.seconds)}
                            onValueChange={(v) => form.setData('sync', { ...form.data.sync, seconds: Number(v) as Preferences['sync']['seconds'] })}
                            disabled={!form.data.sync.enabled}
                        >
                            <SelectTrigger id="sync-interval">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {SYNC_OPTIONS.map((o) => (
                                    <SelectItem key={o.value} value={String(o.value)}>
                                        {o.label}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                        <span className="text-ink-muted text-xs">
                            Each account is checked on its own; a failing account waits longer between tries.
                        </span>
                    </div>
                    {!isDemo && (
                        <div className="flex flex-wrap items-center gap-2">
                            <Button variant="secondary" disabled={!available} onClick={() => void sync(false)}>
                                Sync now
                            </Button>
                            <Button variant="secondary" disabled={!available || !failed} onClick={() => void sync(true)}>
                                Retry failed accounts
                            </Button>
                            {syncMessage && (
                                <span className="text-ink-muted text-xs" role="status">
                                    {syncMessage}
                                </span>
                            )}
                        </div>
                    )}
                </fieldset>

                {!isDemo && state.accounts.length > 0 && (
                    <div className="max-w-xl space-y-2" aria-label="Account sync status">
                        <span className="text-sm font-medium">Accounts</span>
                        <ul className="divide-line-soft border-line divide-y rounded-[10px] border">
                            {state.accounts.map((a) => {
                                const h = health?.find((x) => x.id === a.id);
                                return (
                                    <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                                        <span className="min-w-0 flex-1 truncate">
                                            {a.nickname} <span className="text-ink-muted text-xs">· {a.email}</span>
                                        </span>
                                        <span className={`text-xs ${h ? (HEALTH_TONE[h.health] ?? 'text-ink-muted') : 'text-ink-muted'}`}>
                                            {h ? HEALTH_TEXT[h.health] : 'Checking…'} · {formatSyncTime(h?.lastSyncedAt ?? a.lastSyncedAt)}
                                        </span>
                                        <label className="text-ink-muted flex items-center gap-1.5 text-xs">
                                            <Checkbox
                                                checked={a.notificationsMuted ?? false}
                                                onCheckedChange={(c) => updateAccount(a.id, { notificationsMuted: c === true })}
                                                aria-label={`Mute notifications for ${a.nickname}`}
                                            />
                                            Mute
                                        </label>
                                        {h?.error && <span className="text-ink-muted w-full text-xs">{h.error}</span>}
                                    </li>
                                );
                            })}
                        </ul>
                    </div>
                )}

                <fieldset className="space-y-3">
                    <legend className="text-sm font-medium">Notifications</legend>
                    {(
                        [
                            ['newMail', 'Notify me about new mail'],
                            ['onlyPrimary', 'Only for the Primary category'],
                            ['sound', 'Play a sound'],
                        ] as const
                    ).map(([key, label]) => (
                        <label key={key} className="flex items-center gap-2 text-sm">
                            <Checkbox
                                checked={form.data.notifications[key]}
                                onCheckedChange={(c) => form.setData('notifications', { ...form.data.notifications, [key]: c === true })}
                            />
                            {label}
                        </label>
                    ))}
                    <label className="flex items-start gap-2 text-sm">
                        <Checkbox
                            checked={form.data.notifications.desktop}
                            className="mt-0.5"
                            onCheckedChange={async (c) => {
                                setDesktopMessage(null);
                                if (c !== true) return form.setData('notifications', { ...form.data.notifications, desktop: false });
                                if (!('Notification' in window)) return setDesktopMessage('This browser does not support desktop notifications.');
                                // Asked only here, after the user ticks the box.
                                const permission =
                                    Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
                                if (permission !== 'granted')
                                    return setDesktopMessage(
                                        'The browser blocked notifications for this site. Allow them in its site settings, then try again.',
                                    );
                                form.setData('notifications', { ...form.data.notifications, desktop: true });
                            }}
                        />
                        <span>
                            Desktop notifications
                            <span className="text-ink-muted block text-xs">
                                Shown when the dashboard tab is in the background. Your browser asks first.
                            </span>
                            {desktopMessage && <span className="text-danger block text-xs">{desktopMessage}</span>}
                        </span>
                    </label>
                    <label className="flex items-center gap-2 text-sm">
                        <Checkbox
                            checked={form.data.notifications.quietHours}
                            onCheckedChange={(c) => form.setData('notifications', { ...form.data.notifications, quietHours: c === true })}
                        />
                        Quiet hours (no sound or alerts)
                    </label>
                    <div className="flex items-center gap-2 pl-6 text-sm">
                        <Input
                            type="time"
                            aria-label="Quiet hours start"
                            className="w-32"
                            value={form.data.notifications.quietStart}
                            disabled={!form.data.notifications.quietHours}
                            onChange={(e) => form.setData('notifications', { ...form.data.notifications, quietStart: e.target.value })}
                        />
                        to
                        <Input
                            type="time"
                            aria-label="Quiet hours end"
                            className="w-32"
                            value={form.data.notifications.quietEnd}
                            disabled={!form.data.notifications.quietHours}
                            onChange={(e) => form.setData('notifications', { ...form.data.notifications, quietEnd: e.target.value })}
                        />
                    </div>
                    <InputError
                        message={form.errors['notifications.quietStart' as 'timezone'] ?? form.errors['notifications.quietEnd' as 'timezone']}
                    />
                    <span className="text-ink-muted block text-xs">Mail that arrives in quiet hours is still listed; it never alerts later.</span>
                </fieldset>

                <fieldset className="space-y-3">
                    <legend className="text-sm font-medium">Notification privacy</legend>
                    {(
                        [
                            ['hideSender', 'Hide the sender in notifications'],
                            ['hideSubject', 'Hide the subject in notifications'],
                        ] as const
                    ).map(([key, label]) => (
                        <label key={key} className="flex items-center gap-2 text-sm">
                            <Checkbox
                                checked={form.data.notifications[key]}
                                onCheckedChange={(c) => form.setData('notifications', { ...form.data.notifications, [key]: c === true })}
                            />
                            {label}
                        </label>
                    ))}
                    <span className="text-ink-muted block text-xs">The account a message arrived in is always shown.</span>
                </fieldset>

                <fieldset className="space-y-3">
                    <legend className="text-sm font-medium">Privacy</legend>
                    <label className="flex items-start gap-2 text-sm">
                        <Checkbox
                            checked={form.data.privacy.loadAccountAvatars !== false}
                            onCheckedChange={(c) => form.setData('privacy', { ...form.data.privacy, loadAccountAvatars: c === true })}
                            className="mt-0.5"
                        />
                        <span>
                            Load Google account photos
                            <span className="text-ink-muted block text-xs">
                                Turn off to use your chosen account icons and avoid photo requests to Google.
                            </span>
                        </span>
                    </label>
                    <label className="flex items-start gap-2 text-sm">
                        <Checkbox
                            checked={form.data.privacy.blockRemoteImages}
                            onCheckedChange={(c) => form.setData('privacy', { ...form.data.privacy, blockRemoteImages: c === true })}
                            className="mt-0.5"
                        />
                        <span>
                            Block remote images until I allow them
                            <span className="text-ink-muted block text-xs">Stops senders from tracking when you open a message.</span>
                        </span>
                    </label>
                </fieldset>

                <div className="grid max-w-md gap-1.5">
                    <Label htmlFor="timezone">Timezone</Label>
                    <Select value={form.data.timezone} onValueChange={(v) => form.setData('timezone', v)}>
                        <SelectTrigger id="timezone">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent className="max-h-72">
                            {zones.map((z) => (
                                <SelectItem key={z} value={z}>
                                    {z.replace(/_/g, ' ')}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                    <InputError message={form.errors.timezone} />
                </div>

                <div className="flex items-center gap-3">
                    <Button disabled={form.processing || !form.isDirty} onClick={() => form.patch('/settings/preferences', { preserveScroll: true })}>
                        Save preferences
                    </Button>
                    {form.recentlySuccessful && <span className="text-ink-muted text-xs">Saved.</span>}
                </div>
                {Object.keys(form.errors).length > 0 && (
                    <ul role="alert" className="text-danger text-xs">
                        {Object.entries(form.errors).map(([key, message]) => (
                            <li key={key}>{message}</li>
                        ))}
                    </ul>
                )}
            </section>

            <section className="space-y-3">
                <HeadingSmall title="Theme" description="Light, dark or follow your system." />
                <Button variant="secondary" asChild>
                    <Link href="/settings/appearance">Open appearance settings</Link>
                </Button>
            </section>
        </div>
    );
}

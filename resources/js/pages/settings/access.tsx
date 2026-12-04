import HeadingSmall from '@/components/heading-small';
import InputError from '@/components/input-error';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import AppLayout from '@/layouts/app-layout';
import SettingsLayout from '@/layouts/settings/layout';
import { formatFullDate } from '@/lib/mail/format';
import { cn } from '@/lib/utils';
import { Head, router, useForm, usePage } from '@inertiajs/react';
import { Check, Copy } from 'lucide-react';
import { type FormEvent, useState } from 'react';

interface PendingInvitation {
    id: number;
    email: string;
    createdAt: string;
    expiresAt: string;
}

interface AppUser {
    id: number;
    name: string;
    email: string;
    role: 'owner' | 'member';
    status: 'active' | 'disabled';
    createdAt: string | null;
    isSelf: boolean;
}

interface Props {
    invitations: PendingInvitation[];
    users: AppUser[];
    expiryDays: number[];
    inviteLink: string | null;
    mailConfigured: boolean;
}

/** Owner-only: who may use this app. Designed in the Figma visual language (no Figma frame exists). Never shows anyone's mail. */
export default function AccessSettings({ invitations, users, expiryDays, inviteLink, mailConfigured }: Props) {
    return (
        <AppLayout>
            <Head title="Access" />
            <SettingsLayout>
                <div className="space-y-12">
                    <InviteForm expiryDays={expiryDays} inviteLink={inviteLink} mailConfigured={mailConfigured} />
                    <PendingList invitations={invitations} />
                    <PeopleList users={users} />
                </div>
            </SettingsLayout>
        </AppLayout>
    );
}

function InviteForm({ expiryDays, inviteLink, mailConfigured }: Pick<Props, 'expiryDays' | 'inviteLink' | 'mailConfigured'>) {
    const form = useForm({ email: '', expires_in_days: '7' });
    const submit = (e: FormEvent) => {
        e.preventDefault();
        form.post('/settings/invitations', { preserveScroll: true, onSuccess: () => form.reset('email') });
    };

    return (
        <section className="space-y-4">
            <HeadingSmall
                title="Invite someone"
                description="Sign-up is by invitation only. Each link works once, for one email address, until it expires."
            />
            <form onSubmit={submit} className="grid max-w-xl gap-4 sm:grid-cols-[1fr_160px_auto] sm:items-end">
                <div className="grid gap-1.5">
                    <Label htmlFor="invite-email">Email address</Label>
                    <Input
                        id="invite-email"
                        type="email"
                        required
                        value={form.data.email}
                        onChange={(e) => form.setData('email', e.target.value)}
                        placeholder="name@example.com"
                    />
                </div>
                <div className="grid gap-1.5">
                    <Label htmlFor="invite-expiry">Expires after</Label>
                    <Select value={form.data.expires_in_days} onValueChange={(v) => form.setData('expires_in_days', v)}>
                        <SelectTrigger id="invite-expiry">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {expiryDays.map((d) => (
                                <SelectItem key={d} value={String(d)}>
                                    {d} day{d === 1 ? '' : 's'}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
                <Button type="submit" disabled={form.processing}>
                    Create invitation
                </Button>
            </form>
            <InputError message={form.errors.email ?? form.errors.expires_in_days} />
            {inviteLink && <InviteLink link={inviteLink} />}
            {!mailConfigured && (
                <p className="text-ink-muted max-w-xl text-[11px]">
                    Email delivery is not configured, so invitations are not emailed. Copy the link and send it to the person yourself.
                </p>
            )}
        </section>
    );
}

function InviteLink({ link }: { link: string }) {
    const [copied, setCopied] = useState(false);
    const copy = async () => {
        await navigator.clipboard.writeText(link);
        setCopied(true);
    };

    return (
        <div role="status" className="bg-brand-soft max-w-xl space-y-2 rounded-[14px] p-4">
            <p className="text-ink text-sm font-semibold">Invitation created</p>
            <p className="text-ink-muted text-xs">
                This link is shown only once. Anyone holding it can register with the invited address, so send it privately.
            </p>
            <div className="flex gap-2">
                <Input readOnly value={link} aria-label="Invitation link" onFocus={(e) => e.currentTarget.select()} className="bg-surface text-xs" />
                <Button type="button" variant="secondary" onClick={copy}>
                    {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
                    {copied ? 'Copied' : 'Copy'}
                </Button>
            </div>
        </div>
    );
}

function PendingList({ invitations }: { invitations: PendingInvitation[] }) {
    return (
        <section className="space-y-4">
            <HeadingSmall
                title="Pending invitations"
                description="Unused invitations that have not expired. Revoking one makes its link stop working."
            />
            <ul className="border-line divide-line max-w-xl divide-y overflow-hidden rounded-[16px] border" aria-label="Pending invitations">
                {invitations.map((i) => (
                    <li key={i.id} className="bg-surface flex flex-wrap items-center gap-3 px-4 py-3">
                        <div className="min-w-0 flex-1">
                            <p className="text-ink truncate text-sm font-medium">{i.email}</p>
                            <p className="text-ink-muted text-[11px]">Expires {formatFullDate(i.expiresAt)}</p>
                        </div>
                        <Button
                            variant="ghost"
                            size="sm"
                            className="text-danger hover:text-danger"
                            onClick={() => router.delete(`/settings/invitations/${i.id}`, { preserveScroll: true })}
                        >
                            Revoke
                        </Button>
                    </li>
                ))}
                {invitations.length === 0 && <li className="text-ink-muted px-4 py-6 text-center text-sm">No pending invitations.</li>}
            </ul>
        </section>
    );
}

function PeopleList({ users }: { users: AppUser[] }) {
    const { errors } = usePage().props as { errors: Record<string, string> };
    const setStatus = (u: AppUser, status: AppUser['status']) => router.patch(`/settings/users/${u.id}`, { status }, { preserveScroll: true });

    return (
        <section className="space-y-4">
            <HeadingSmall
                title="People with access"
                description="Turning someone off signs them out and blocks sign-in. You never see their connected accounts or mail."
            />
            <ul className="border-line divide-line max-w-xl divide-y overflow-hidden rounded-[16px] border" aria-label="People with access">
                {users.map((u) => (
                    <li key={u.id} className="bg-surface flex flex-wrap items-center gap-3 px-4 py-3">
                        <div className="min-w-0 flex-1">
                            <p className="text-ink flex items-center gap-2 text-sm font-medium">
                                <span className="truncate">{u.name}</span>
                                {u.role === 'owner' && (
                                    <span className="bg-brand-soft text-brand rounded px-1.5 py-0.5 text-[10px] font-medium">Owner</span>
                                )}
                                {u.isSelf && <span className="text-ink-muted text-[11px]">(you)</span>}
                            </p>
                            <p className="text-ink-muted truncate text-xs">{u.email}</p>
                            <p className={cn('text-[11px]', u.status === 'active' ? 'text-ink-muted' : 'text-warning')}>
                                {u.status === 'active' ? 'Active' : 'Access turned off'}
                            </p>
                        </div>
                        {u.role !== 'owner' &&
                            (u.status === 'active' ? (
                                <Button variant="outline" size="sm" onClick={() => setStatus(u, 'disabled')}>
                                    Turn off access
                                </Button>
                            ) : (
                                <Button variant="secondary" size="sm" onClick={() => setStatus(u, 'active')}>
                                    Turn access back on
                                </Button>
                            ))}
                    </li>
                ))}
            </ul>
            <InputError message={errors.status ?? errors.invitation} />
        </section>
    );
}

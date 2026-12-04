import { ACCOUNT_COLORS, ACCOUNT_ICONS, ICON_STROKE } from '@/lib/mail/appearance';
import { cn } from '@/lib/utils';
import type { SharedData } from '@/types';
import type { MailAccount, SyncHealth } from '@/types/mail';
import { usePage } from '@inertiajs/react';

export const HEALTH_TEXT: Record<SyncHealth, string> = {
    connected: 'Connected',
    up_to_date: 'Up to date',
    syncing: 'Syncing',
    rate_limited: 'Rate limited',
    temporary_error: 'Temporary error',
    reconnect_required: 'Reconnect required',
    disconnected: 'Disconnected',
};

const SIZES = {
    xs: { box: 'size-[18px] rounded-[5px]', icon: 11 },
    sm: { box: 'size-8 rounded-[9px]', icon: 16 },
    md: { box: 'size-11 rounded-[14px]', icon: 22 },
    lg: { box: 'size-[42px] rounded-[12px]', icon: 22 },
} as const;

const STATUS_DOT: Record<MailAccount['status'], string | null> = {
    connected: null,
    error: 'bg-danger',
    reauth_required: 'bg-warning',
    disconnected: 'bg-nav-icon',
};

export const STATUS_TEXT: Record<MailAccount['status'], string> = {
    connected: 'Connected',
    error: 'Sync problem',
    reauth_required: 'Reconnect required',
    disconnected: 'Disconnected',
};

interface Props {
    account: Pick<MailAccount, 'color' | 'icon' | 'avatarUrl' | 'nickname' | 'status'>;
    size?: keyof typeof SIZES;
    /** White tile, used for the selected account in the rail. */
    plain?: boolean;
    showStatus?: boolean;
    className?: string;
}

export function AccountAvatar({ account, size = 'md', plain = false, showStatus = false, className }: Props) {
    const loadPhotos = usePage<SharedData>().props.preferences?.privacy.loadAccountAvatars !== false;
    const { box, icon } = SIZES[size];
    const color = ACCOUNT_COLORS[account.color];
    const { Icon } = ACCOUNT_ICONS[account.icon];
    const dot = showStatus ? STATUS_DOT[account.status] : null;

    return (
        <span
            className={cn(
                'relative inline-flex shrink-0 items-center justify-center',
                box,
                plain ? 'bg-surface' : color.tint,
                color.fg,
                account.status === 'disconnected' && 'opacity-60',
                className,
            )}
            aria-hidden="true"
        >
            {account.avatarUrl && loadPhotos ? (
                <img src={account.avatarUrl} alt="" className="size-full rounded-[inherit] object-cover" referrerPolicy="no-referrer" />
            ) : (
                <Icon size={icon} strokeWidth={ICON_STROKE} />
            )}
            {dot && <span className={cn('ring-rail absolute -top-0.5 -right-0.5 size-2.5 rounded-full ring-2', dot)} />}
        </span>
    );
}

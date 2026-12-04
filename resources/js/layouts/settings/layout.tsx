import Heading from '@/components/heading';
import { useMailUi } from '@/components/mail/mail-ui';
import { ICON_STROKE } from '@/lib/mail/appearance';
import { cn } from '@/lib/utils';
import type { SharedData } from '@/types';
import { Link, usePage } from '@inertiajs/react';
import { ArrowLeft, KeyRound, LogOut, Palette, ShieldCheck, SlidersHorizontal, UserRound, Users, type LucideIcon } from 'lucide-react';

const ITEMS: { title: string; url: string; icon: LucideIcon }[] = [
    { title: 'Accounts', url: '/settings/accounts', icon: Users },
    { title: 'Mail preferences', url: '/settings/mail', icon: SlidersHorizontal },
    { title: 'Appearance', url: '/settings/appearance', icon: Palette },
    { title: 'Profile', url: '/settings/profile', icon: UserRound },
    { title: 'Password', url: '/settings/password', icon: KeyRound },
];

/** The Access page is listed for the owner only; the server enforces it too (can:manage-access). */
function useSettingsItems() {
    const isOwner = usePage<SharedData>().props.auth.user?.role === 'owner';
    return isOwner ? [...ITEMS, { title: 'Access', url: '/settings/access', icon: ShieldCheck }] : ITEMS;
}

const current = () => (typeof window === 'undefined' ? '' : window.location.pathname);

/** Settings menu shown in the navigation column of the mail shell. */
export function SettingsNav() {
    const ui = useMailUi();
    const path = current();
    const items = useSettingsItems();
    return (
        <div className="flex h-full flex-col px-3 pt-[25px] pb-5">
            <Link href="/dashboard" className="text-ink-muted hover:text-ink flex items-center gap-2 px-3 text-xs font-medium">
                <ArrowLeft size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
                Back to mail
            </Link>
            <p className="text-ink mt-5 px-3 text-base font-semibold">Settings</p>
            <nav aria-label="Settings" className="mt-5">
                <ul className="flex flex-col gap-1">
                    {items.map(({ title, url, icon: Icon }) => {
                        const active = path === url;
                        return (
                            <li key={url}>
                                <Link
                                    href={url}
                                    prefetch
                                    onClick={() => ui.setNavOpen(false)}
                                    aria-current={active ? 'page' : undefined}
                                    className={cn(
                                        'flex h-[39px] items-center gap-[13px] rounded-[10px] px-3.5 text-[13px] outline-none focus-visible:ring-2',
                                        active ? 'bg-brand-soft text-brand font-semibold' : 'text-nav hover:bg-rail font-medium',
                                    )}
                                >
                                    <Icon
                                        size={19}
                                        strokeWidth={ICON_STROKE}
                                        className={active ? 'text-brand' : 'text-nav-icon'}
                                        aria-hidden="true"
                                    />
                                    {title}
                                </Link>
                            </li>
                        );
                    })}
                </ul>
            </nav>
            <Link
                href="/logout"
                method="post"
                as="button"
                className="text-nav hover:bg-rail mt-auto flex h-[39px] items-center gap-[13px] rounded-[10px] px-3.5 text-[13px] font-medium"
            >
                <LogOut size={19} strokeWidth={ICON_STROKE} className="text-nav-icon" aria-hidden="true" />
                Log out
            </Link>
        </div>
    );
}

/** Content wrapper for settings pages. Below lg the menu is also shown inline as tabs. */
export default function SettingsLayout({ children }: { children: React.ReactNode }) {
    const path = current();
    const items = useSettingsItems();
    return (
        <div className="px-4 py-6 md:px-9 md:py-8">
            <Heading title="Settings" description="Connected accounts, preferences and your profile" />
            <nav aria-label="Settings sections" className="-mx-1 mb-8 flex gap-1 overflow-x-auto pb-1 lg:hidden">
                {items.map(({ title, url }) => (
                    <Link
                        key={url}
                        href={url}
                        className={cn(
                            'shrink-0 rounded-full px-3 py-1.5 text-xs',
                            path === url ? 'bg-brand-soft text-brand font-semibold' : 'text-ink-muted hover:bg-line-soft',
                        )}
                    >
                        {title}
                    </Link>
                ))}
            </nav>
            <section className="max-w-2xl space-y-12">{children}</section>
        </div>
    );
}

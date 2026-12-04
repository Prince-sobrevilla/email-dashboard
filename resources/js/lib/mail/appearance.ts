import type { AccountColor, AccountIcon } from '@/types/mail';
import { BookOpen, Briefcase, Globe, Heart, House, LayoutGrid, type LucideIcon, ShoppingBag, User } from 'lucide-react';

/** Full class names so Tailwind can see them. fg = icon/text colour, tint = soft background, solid = dot/indicator. */
export const ACCOUNT_COLORS: Record<AccountColor, { label: string; fg: string; tint: string; solid: string }> = {
    violet: { label: 'Violet', fg: 'text-acc-violet', tint: 'bg-acc-violet-tint', solid: 'bg-acc-violet' },
    sage: { label: 'Sage', fg: 'text-acc-sage', tint: 'bg-acc-sage-tint', solid: 'bg-acc-sage' },
    clay: { label: 'Clay', fg: 'text-acc-clay', tint: 'bg-acc-clay-tint', solid: 'bg-acc-clay' },
    amber: { label: 'Amber', fg: 'text-acc-amber', tint: 'bg-acc-amber-tint', solid: 'bg-acc-amber' },
    sky: { label: 'Sky', fg: 'text-acc-sky', tint: 'bg-acc-sky-tint', solid: 'bg-acc-sky' },
    teal: { label: 'Teal', fg: 'text-acc-teal', tint: 'bg-acc-teal-tint', solid: 'bg-acc-teal' },
    rose: { label: 'Rose', fg: 'text-acc-rose', tint: 'bg-acc-rose-tint', solid: 'bg-acc-rose' },
    slate: { label: 'Slate', fg: 'text-acc-slate', tint: 'bg-acc-slate-tint', solid: 'bg-acc-slate' },
};

export const ACCOUNT_ICONS: Record<AccountIcon, { label: string; Icon: LucideIcon }> = {
    briefcase: { label: 'Briefcase', Icon: Briefcase },
    home: { label: 'Home', Icon: House },
    grid: { label: 'Grid', Icon: LayoutGrid },
    user: { label: 'Person', Icon: User },
    globe: { label: 'Globe', Icon: Globe },
    book: { label: 'Book', Icon: BookOpen },
    heart: { label: 'Heart', Icon: Heart },
    bag: { label: 'Bag', Icon: ShoppingBag },
};

/** Figma icons are 1.6–1.7px line icons; Lucide at this weight matches them. */
export const ICON_STROKE = 1.7;

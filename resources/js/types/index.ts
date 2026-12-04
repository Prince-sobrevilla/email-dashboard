import { LucideIcon } from 'lucide-react';
import type { MailAccount } from './mail';

export interface Auth {
    user: User;
}

export interface BreadcrumbItem {
    title: string;
    href: string;
}

export interface NavGroup {
    title: string;
    items: NavItem[];
}

export interface NavItem {
    title: string;
    url: string;
    icon?: LucideIcon | null;
    isActive?: boolean;
}

export type Theme = 'light' | 'dark' | 'system';

/** Application preferences, stored per user (user_preferences). */
export interface Preferences {
    accountRailCollapsed?: boolean;
    theme: Theme;
    timezone: string | null;
    notifications: {
        newMail: boolean;
        onlyPrimary: boolean;
        sound: boolean;
        desktop: boolean;
        hideSender: boolean;
        hideSubject: boolean;
        quietHours: boolean;
        /** HH:MM in the user's timezone; the window may cross midnight. */
        quietStart: string;
        quietEnd: string;
    };
    privacy: { blockRemoteImages: boolean; loadAccountAvatars?: boolean };
    /** Background sync (Phase 08): seconds between checks per account. */
    sync: { enabled: boolean; seconds: 30 | 60 | 120 | 300 | 900 };
}

/** Outcome of the last Gmail connection attempt (flashed once by the server; never contains tokens). */
export interface ConnectionResult {
    status: 'connected' | 'reconnected' | 'already_connected' | 'error';
    reason?: string;
    message: string;
    accountId?: string;
}

export interface SharedData {
    name: string;
    quote: { message: string; author: string };
    auth: Auth;
    /** null for guests. demo = explicit development mode with in-browser sample data. */
    mailbox: {
        demo: boolean;
        googleConfigured: boolean;
        backgroundSync?: boolean;
        connection: ConnectionResult | null;
        accounts: MailAccount[];
    } | null;
    preferences: Preferences | null;
    [key: string]: unknown;
}

export interface User {
    id: number;
    name: string;
    email: string;
    role: 'owner' | 'member';
    avatar?: string;
    email_verified_at: string | null;
    created_at: string;
    updated_at: string;
    [key: string]: unknown; // This allows for additional properties...
}

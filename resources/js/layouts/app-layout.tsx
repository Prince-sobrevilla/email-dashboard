import EmailLayout from '@/layouts/email-layout';
import { SettingsNav } from '@/layouts/settings/layout';
import { type BreadcrumbItem } from '@/types';

interface AppLayoutProps {
    children: React.ReactNode;
    /** Kept for the starter-kit pages that still pass it; the mail shell does not show breadcrumbs. */
    breadcrumbs?: BreadcrumbItem[];
}

export default function AppLayout({ children }: AppLayoutProps) {
    return (
        <EmailLayout sidebar={<SettingsNav />}>
            <div className="h-full overflow-y-auto">{children}</div>
        </EmailLayout>
    );
}

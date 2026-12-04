import HeadingSmall from '@/components/heading-small';
import { AccountManager } from '@/components/mail/account-manager';
import AppLayout from '@/layouts/app-layout';
import SettingsLayout from '@/layouts/settings/layout';
import { Head } from '@inertiajs/react';

export default function AccountsSettings() {
    return (
        <AppLayout>
            <Head title="Accounts" />
            <SettingsLayout>
                <div className="space-y-6">
                    <HeadingSmall
                        title="Connected accounts"
                        description="Nicknames, colors, order and the default sending account. Disconnecting never deletes mail from Gmail."
                    />
                    <AccountManager />
                </div>
            </SettingsLayout>
        </AppLayout>
    );
}

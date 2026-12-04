import AppLogoIcon from '@/components/app-logo-icon';
import { Brand } from '@/components/mail/mail-header';

interface AuthLayoutProps {
    children: React.ReactNode;
    name?: string;
    title?: string;
    description?: string;
}

/** Sign-in and registration, in the Figma dialog style (card from "Connect a Gmail account", node 4:1449). */
export default function AuthSimpleLayout({ children, title, description }: AuthLayoutProps) {
    return (
        <div className="bg-background flex min-h-svh flex-col items-center justify-center p-4 sm:p-10">
            <div className="bg-surface w-full max-w-[440px] rounded-[18px] p-7 shadow-[var(--shadow-float)] sm:p-9">
                <div className="flex flex-col gap-8">
                    <div className="flex flex-col gap-7">
                        <div className="flex items-center gap-3">
                            <span className="bg-brand flex size-10 items-center justify-center rounded-[13px] text-white">
                                <AppLogoIcon className="size-[22px]" />
                            </span>
                            <Brand />
                        </div>
                        <div>
                            <h1 className="text-ink text-[26px] font-semibold">{title}</h1>
                            {description && <p className="text-ink-muted mt-2 text-[13px]">{description}</p>}
                        </div>
                    </div>
                    {children}
                </div>
            </div>
            <p className="text-ink-muted mt-6 max-w-[440px] text-center text-[11px]">
                This is your Email Dashboard login. Gmail accounts are connected separately after you sign in, and Google passwords are never
                collected here.
            </p>
        </div>
    );
}

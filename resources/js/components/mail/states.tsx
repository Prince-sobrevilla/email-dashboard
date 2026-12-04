import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { AlertTriangle, FlaskConical, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

/** Marks simulated behaviour so nobody mistakes the demo for a live mailbox. */
export function DemoNotice({ children, className }: { children: ReactNode; className?: string }) {
    return (
        <p className={cn('text-ink-muted inline-flex items-center gap-1.5 text-[10px]', className)}>
            <FlaskConical size={12} strokeWidth={1.7} aria-hidden="true" />
            {children}
        </p>
    );
}

interface EmptyProps {
    icon: LucideIcon;
    title: string;
    description?: ReactNode;
    action?: ReactNode;
    className?: string;
}

export function EmptyState({ icon: Icon, title, description, action, className }: EmptyProps) {
    return (
        <div className={cn('flex flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center', className)}>
            <span className="bg-brand-soft text-brand flex size-12 items-center justify-center rounded-[14px]">
                <Icon size={22} strokeWidth={1.7} aria-hidden="true" />
            </span>
            <h2 className="text-ink text-base font-semibold">{title}</h2>
            {description && <p className="text-ink-muted max-w-sm text-xs leading-5">{description}</p>}
            {action}
        </div>
    );
}

export function ErrorState({
    title,
    description,
    action,
    tone = 'danger',
}: {
    title: string;
    description?: ReactNode;
    action?: ReactNode;
    tone?: 'danger' | 'warning';
}) {
    return (
        <div
            role="alert"
            className={cn(
                'mx-4 my-3 flex flex-col gap-3 rounded-[12px] px-4 py-3 text-xs sm:flex-row sm:items-center md:mx-7',
                tone === 'danger' ? 'bg-danger-soft' : 'bg-warning-soft',
            )}
        >
            <AlertTriangle
                size={18}
                strokeWidth={1.7}
                className={cn('shrink-0', tone === 'danger' ? 'text-danger' : 'text-warning')}
                aria-hidden="true"
            />
            <div className="flex-1">
                <p className="text-ink font-semibold">{title}</p>
                {description && <p className="text-ink-muted mt-0.5">{description}</p>}
            </div>
            {action}
        </div>
    );
}

export function LoadingState({ rows = 10 }: { rows?: number }) {
    return (
        <div role="status" aria-label="Loading messages" className="flex flex-col">
            {Array.from({ length: rows }, (_, i) => (
                <div key={i} className="border-line-soft flex h-[41px] items-center gap-4 border-b px-7">
                    <Skeleton className="size-4 rounded" />
                    <Skeleton className="h-3 w-32" />
                    <Skeleton className="h-3 flex-1" style={{ maxWidth: `${40 + ((i * 17) % 45)}%` }} />
                    <Skeleton className="ml-auto h-3 w-12" />
                </div>
            ))}
        </div>
    );
}

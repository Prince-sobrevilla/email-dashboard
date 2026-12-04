import { useMailbox } from '@/lib/mail/context';
import { cn } from '@/lib/utils';
import type { SharedData } from '@/types';
import { usePage } from '@inertiajs/react';
import { CheckCircle2, TriangleAlert, X } from 'lucide-react';
import { useEffect, useState } from 'react';

/** Result of the last Google connection attempt, flashed once by the server after the OAuth callback. */
export function ConnectionNotice({ className }: { className?: string }) {
    const connection = usePage<SharedData>().props.mailbox?.connection ?? null;
    const { setView } = useMailbox();
    const [dismissed, setDismissed] = useState<typeof connection>(null);

    // Show the account that was just connected or reconnected.
    useEffect(() => {
        if (connection?.accountId) setView({ accountId: connection.accountId, folder: 'inbox', query: '' });
    }, [connection, setView]);

    if (!connection || dismissed === connection) return null;
    const failed = connection.status === 'error';

    return (
        <div
            role={failed ? 'alert' : 'status'}
            className={cn(
                'text-ink flex items-start gap-3 rounded-[12px] px-4 py-3 text-xs',
                failed ? 'bg-danger-soft' : 'bg-success-soft',
                className,
            )}
        >
            {failed ? (
                <TriangleAlert size={16} className="text-danger mt-px shrink-0" aria-hidden="true" />
            ) : (
                <CheckCircle2 size={16} className="text-success mt-px shrink-0" aria-hidden="true" />
            )}
            <p className="flex-1">{connection.message}</p>
            <button type="button" aria-label="Dismiss" onClick={() => setDismissed(connection)} className="text-ink-muted hover:text-ink">
                <X size={14} aria-hidden="true" />
            </button>
        </div>
    );
}

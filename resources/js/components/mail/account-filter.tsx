import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ACCOUNT_COLORS } from '@/lib/mail/appearance';
import { useMailbox } from '@/lib/mail/context';
import { filterAccounts } from '@/lib/mail/selectors';
import { useState } from 'react';

export function AccountFilter({ inline = false }: { inline?: boolean }) {
    const { state, setView } = useMailbox();
    const [open, setOpen] = useState(false);
    const [term, setTerm] = useState('');
    const selected = state.view.accountId ? [state.view.accountId] : state.view.accountIds;
    const choose = (ids?: string[]) => setView({ accountId: null, accountIds: ids, labelId: null });
    const content = (
        <div className="grid min-w-0 gap-3">
            <Input aria-label="Search account filters" placeholder="Search accounts" value={term} onChange={(e) => setTerm(e.target.value)} />
            <div className="flex gap-2">
                <Button type="button" size="sm" variant="secondary" onClick={() => choose()}>
                    All accounts
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => choose([])}>
                    Clear selections
                </Button>
            </div>
            <div className="max-h-60 space-y-2 overflow-y-auto">
                {filterAccounts(state.accounts, term).map((a) => (
                    <label key={a.id} className="flex min-w-0 items-center gap-2 text-xs">
                        <Checkbox
                            aria-label={`Include ${a.nickname}`}
                            checked={!selected || selected.includes(a.id)}
                            onCheckedChange={(checked) => {
                                const ids = selected ?? state.accounts.map((a) => a.id);
                                choose(checked ? [...new Set([...ids, a.id])] : ids.filter((id) => id !== a.id));
                            }}
                        />
                        <span className={`h-2 w-2 shrink-0 rounded-full ${ACCOUNT_COLORS[a.color].solid}`} />
                        <span className="min-w-0 truncate">
                            {a.nickname} · {a.email}
                        </span>
                    </label>
                ))}
            </div>
        </div>
    );
    if (inline) return content;
    return (
        <>
            <Button type="button" size="sm" variant="secondary" className="mx-4 mb-2 self-start md:mx-7" onClick={() => setOpen(true)}>
                Accounts · {selected ? selected.length : 'All'}
            </Button>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="rounded-[18px]">
                    <DialogHeader>
                        <DialogTitle>Filter accounts</DialogTitle>
                        <DialogDescription>
                            Choose which accounts contribute messages and counts. Saved in this browser for your user.
                        </DialogDescription>
                    </DialogHeader>
                    {content}
                    <Button type="button" onClick={() => setOpen(false)}>
                        Done
                    </Button>
                </DialogContent>
            </Dialog>
        </>
    );
}

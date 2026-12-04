import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ICON_STROKE } from '@/lib/mail/appearance';
import { useMailbox } from '@/lib/mail/context';
import { type AdvancedSearch, buildQuery, emptyAdvancedSearch } from '@/lib/mail/search';
import { cn } from '@/lib/utils';
import { router } from '@inertiajs/react';
import { Search, SlidersHorizontal, X } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { AccountFilter } from './account-filter';

const DEBOUNCE_MS = 300;
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** Figma "Search mail" (node 4:39). Debounced; Ctrl/⌘+K or "/" focuses it. */
export function MailSearch({ className, autoFocus }: { className?: string; autoFocus?: boolean }) {
    const { state, setView } = useMailbox();
    const [value, setValue] = useState(state.view.query);
    const [advancedOpen, setAdvancedOpen] = useState(false);
    const input = useRef<HTMLInputElement>(null);
    const committed = useRef(state.view.query);

    // Keep the box in sync when the query changes elsewhere (e.g. switching folders clears it).
    useEffect(() => {
        if (state.view.query !== committed.current) {
            committed.current = state.view.query;
            setValue(state.view.query);
        }
    }, [state.view.query]);

    const commit = (q: string) => {
        if (q.trim() === committed.current.trim()) return;
        committed.current = q;
        setView({ query: q });
        if (window.location.pathname !== '/dashboard') router.visit('/dashboard');
    };

    useEffect(() => {
        const id = setTimeout(() => commit(value), DEBOUNCE_MS);
        return () => clearTimeout(id);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [value]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const typing =
                e.target instanceof HTMLElement && (e.target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName));
            if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !typing)) {
                e.preventDefault();
                input.current?.focus();
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);

    const submit = (e: FormEvent) => {
        e.preventDefault();
        commit(value);
    };

    return (
        <>
            <form role="search" onSubmit={submit} className={cn('bg-field relative flex h-12 items-center rounded-[14px]', className)}>
                <Search size={21} strokeWidth={ICON_STROKE} className="text-nav-icon absolute left-[17px]" aria-hidden="true" />
                <input
                    ref={input}
                    type="search"
                    value={value}
                    autoFocus={autoFocus}
                    onChange={(e) => setValue(e.target.value)}
                    onKeyDown={(e) => e.key === 'Escape' && setValue('')}
                    placeholder="Search your mail"
                    aria-label="Search mail"
                    className="text-ink placeholder:text-ink-muted h-full min-w-0 flex-1 bg-transparent pr-2 pl-[50px] text-sm outline-none [&::-webkit-search-cancel-button]:hidden"
                />
                {value ? (
                    <button
                        type="button"
                        onClick={() => setValue('')}
                        aria-label="Clear search"
                        className="text-nav-icon hover:text-ink rounded-md p-1"
                    >
                        <X size={18} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    </button>
                ) : (
                    <kbd className="bg-kbd text-ink-muted hidden h-6 items-center rounded-[6px] px-[5px] font-sans text-[10px] sm:inline-flex">
                        {isMac ? '⌘ K' : 'Ctrl K'}
                    </kbd>
                )}
                <button
                    type="button"
                    onClick={() => setAdvancedOpen(true)}
                    aria-label="Advanced search"
                    title="Advanced search"
                    className="text-nav-icon hover:text-ink focus-visible:ring-ring mr-3 ml-3 rounded-md p-1 outline-none focus-visible:ring-2"
                >
                    <SlidersHorizontal size={20} strokeWidth={ICON_STROKE} aria-hidden="true" />
                </button>
            </form>
            <AdvancedSearchDialog
                open={advancedOpen}
                onOpenChange={setAdvancedOpen}
                onSearch={(q) => {
                    setValue(q);
                    commit(q);
                    setAdvancedOpen(false);
                }}
            />
        </>
    );
}

function AdvancedSearchDialog({
    open,
    onOpenChange,
    onSearch,
}: {
    open: boolean;
    onOpenChange: (o: boolean) => void;
    onSearch: (q: string) => void;
}) {
    const { setView } = useMailbox();
    const [form, setForm] = useState<AdvancedSearch>(emptyAdvancedSearch);
    const set = (patch: Partial<AdvancedSearch>) => setForm((f) => ({ ...f, ...patch }));
    const query = buildQuery(form);

    const text = (key: 'from' | 'to' | 'subject' | 'words' | 'exclude', label: string) => (
        <div className="grid gap-1.5">
            <Label htmlFor={`adv-${key}`}>{label}</Label>
            <Input id={`adv-${key}`} value={form[key] ?? ''} onChange={(e) => set({ [key]: e.target.value })} />
        </div>
    );
    const check = (key: 'hasAttachment' | 'unread' | 'starred', label: string) => (
        <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={form[key]} onCheckedChange={(c) => set({ [key]: c === true, ...(key === 'unread' ? { read: false } : {}) })} />
            {label}
        </label>
    );

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto rounded-[18px]">
                <DialogHeader>
                    <DialogTitle>Advanced search</DialogTitle>
                    <DialogDescription>
                        Builds a Gmail-style search. Search applies to the account selected in the rail, or to all accounts.
                    </DialogDescription>
                </DialogHeader>
                <form
                    className="grid gap-3"
                    onSubmit={(e) => {
                        e.preventDefault();
                        onSearch(query);
                    }}
                >
                    <div className="grid gap-3 sm:grid-cols-2">
                        {text('from', 'From')}
                        {text('to', 'To')}
                    </div>
                    {text('subject', 'Subject')}
                    {text('words', 'Has the words')}
                    {text('exclude', 'Does not contain')}
                    <div className="grid gap-3 sm:grid-cols-2">
                        <div className="grid gap-1.5">
                            <Label htmlFor="adv-after">After</Label>
                            <Input id="adv-after" type="date" value={form.after} onChange={(e) => set({ after: e.target.value })} />
                        </div>
                        <div className="grid gap-1.5">
                            <Label htmlFor="adv-before">Before</Label>
                            <Input id="adv-before" type="date" value={form.before} onChange={(e) => set({ before: e.target.value })} />
                        </div>
                    </div>
                    <div className="flex flex-wrap gap-4 pt-1">
                        {check('hasAttachment', 'Has attachment')}
                        {check('unread', 'Unread')}
                        {check('starred', 'Starred')}
                    </div>
                    <label className="flex items-center gap-2 text-sm">
                        <Checkbox checked={!!form.read} onCheckedChange={(c) => set({ read: c === true, unread: false })} />
                        Read
                    </label>
                    <fieldset className="flex flex-wrap gap-3 text-xs">
                        <legend className="mb-2">Folders (optional)</legend>
                        {['inbox', 'sent', 'drafts', 'spam', 'trash', 'anywhere'].map((folder) => (
                            <label key={folder} className="flex items-center gap-1">
                                <Checkbox
                                    checked={form.folders?.includes(folder) ?? false}
                                    onCheckedChange={(c) =>
                                        set({ folders: c ? [...(form.folders ?? []), folder] : form.folders?.filter((f) => f !== folder) })
                                    }
                                />
                                {folder}
                            </label>
                        ))}
                    </fieldset>
                    <AccountFilter inline />
                    <p className="bg-field-soft text-ink-muted rounded-lg px-3 py-2 font-mono text-xs break-all">
                        {query || 'Fill in a field to build a query'}
                    </p>
                    <DialogFooter className="gap-2">
                        <Button
                            type="button"
                            variant="ghost"
                            onClick={() => {
                                setForm(emptyAdvancedSearch);
                                setView({ accountId: null, accountIds: undefined, query: '' });
                            }}
                        >
                            Reset
                        </Button>
                        <Button type="submit" disabled={!query}>
                            Search
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

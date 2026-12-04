/**
 * Dates are shown in the user's saved timezone (Settings → Preferences), or the browser's when none is saved.
 * Timestamps from the server are ISO 8601 in UTC; only the display changes.
 */
let timeZone: string | undefined;

/** Called once the preferences prop is known; an unknown zone falls back to the browser's. */
export function setDisplayTimeZone(zone: string | null | undefined) {
    try {
        timeZone = zone ? new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone : undefined;
    } catch {
        timeZone = undefined;
    }
}

const dayKey = (d: Date) => d.toLocaleDateString('en-CA', { timeZone });
const yearOf = (d: Date) => d.toLocaleDateString('en-US', { timeZone, year: 'numeric' });
const time = (d: Date) => d.toLocaleTimeString('en-US', { timeZone, hour: 'numeric', minute: '2-digit' });

/** Inbox list date: time today, "Yesterday", "Nov 30" this year, otherwise "Nov 30, 2024". */
export function formatListDate(iso: string, now = new Date()): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    if (dayKey(d) === dayKey(now)) return time(d);
    if (dayKey(d) === dayKey(new Date(now.getTime() - 86_400_000))) return 'Yesterday';
    return d.toLocaleDateString('en-US', { timeZone, month: 'short', day: 'numeric', ...(yearOf(d) !== yearOf(now) ? { year: 'numeric' } : {}) });
}

/** Reader date, e.g. "10:42 AM · Today" (Figma 05 · Read email). */
export function formatReaderDate(iso: string, now = new Date()): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return dayKey(d) === dayKey(now) ? `${time(d)} · Today` : `${time(d)} · ${formatListDate(iso, now)}`;
}

export const formatFullDate = (iso: string) =>
    new Date(iso).toLocaleString('en-US', {
        timeZone,
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZoneName: 'short',
    });

export function formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function fileKind(mimeType: string, filename: string): string {
    if (mimeType === 'application/pdf') return 'PDF document';
    if (mimeType.startsWith('image/')) return `${mimeType.slice(6).toUpperCase()} image`;
    if (mimeType.includes('zip')) return 'ZIP archive';
    if (mimeType.includes('word')) return 'Word document';
    const ext = filename.split('.').pop();
    return ext && ext !== filename ? `${ext.toUpperCase()} file` : 'File';
}

export function formatSyncTime(iso: string | null, now = new Date()): string {
    if (!iso) return 'Never synced';
    const mins = Math.round((now.getTime() - new Date(iso).getTime()) / 60000);
    if (mins < 1) return 'Synced just now';
    if (mins < 60) return `Synced ${mins} min ago`;
    return `Synced ${formatListDate(iso, now)}`;
}

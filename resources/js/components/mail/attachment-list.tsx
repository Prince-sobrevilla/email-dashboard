import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { fileKind, formatSize } from '@/lib/mail/format';
import { cn } from '@/lib/utils';
import type { Attachment } from '@/types/mail';
import { FileArchive, FileImage, FileText, type LucideIcon, X } from 'lucide-react';
import { useState } from 'react';

const iconFor = (mime: string): LucideIcon => (mime.startsWith('image/') ? FileImage : mime.includes('zip') ? FileArchive : FileText);

interface Props {
    attachments: Attachment[];
    /** Composer mode: shows a remove button instead of opening a preview. */
    onRemove?: (id: string) => void;
    isDemo?: boolean;
    /** Real mode: authenticated download URL (inline=true only works for PNG, JPEG, GIF and WebP). */
    downloadUrl?: (attachment: Attachment, inline?: boolean) => string;
    className?: string;
}

const PREVIEWABLE = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

/** Figma "Website overview attachment" card (node 4:1805): 278×67, soft tint. */
export function AttachmentList({ attachments, onRemove, isDemo, downloadUrl, className }: Props) {
    const [preview, setPreview] = useState<Attachment | null>(null);
    if (attachments.length === 0) return null;

    return (
        <>
            <ul className={cn('flex flex-wrap gap-3', className)} aria-label="Attachments">
                {attachments.map((a) => {
                    const Icon = iconFor(a.mimeType);
                    const body = (
                        <>
                            <Icon size={24} strokeWidth={1.5} className="text-acc-violet shrink-0" aria-hidden="true" />
                            <span className="min-w-0 flex-1">
                                <span className="text-ink-muted block truncate text-xs font-medium">{a.filename}</span>
                                <span className="text-ink-muted mt-1 block text-[10px]">
                                    {formatSize(a.size)} · {fileKind(a.mimeType, a.filename)}
                                </span>
                            </span>
                        </>
                    );
                    return (
                        <li key={a.id} className="w-full sm:w-[278px]">
                            {onRemove ? (
                                <div className="bg-attachment flex h-[56px] items-center gap-3 rounded-[10px] pr-2 pl-4">
                                    {body}
                                    <button
                                        type="button"
                                        onClick={() => onRemove(a.id)}
                                        aria-label={`Remove ${a.filename}`}
                                        className="text-nav-icon hover:text-ink rounded-md p-1.5"
                                    >
                                        <X size={16} aria-hidden="true" />
                                    </button>
                                </div>
                            ) : (
                                <button
                                    type="button"
                                    onClick={() => setPreview(a)}
                                    className="bg-attachment hover:ring-line focus-visible:ring-ring flex h-[67px] w-full items-center gap-3 rounded-[10px] px-[17px] text-left outline-none hover:ring-1 focus-visible:ring-2"
                                >
                                    {body}
                                </button>
                            )}
                        </li>
                    );
                })}
            </ul>

            <Dialog open={!!preview} onOpenChange={(o) => !o && setPreview(null)}>
                <DialogContent className="max-w-md rounded-[18px]">
                    {preview && (
                        <>
                            <DialogHeader>
                                <DialogTitle className="break-all">{preview.filename}</DialogTitle>
                                <DialogDescription>
                                    {formatSize(preview.size)} · {fileKind(preview.mimeType, preview.filename)}
                                </DialogDescription>
                            </DialogHeader>
                            {downloadUrl && PREVIEWABLE.includes(preview.mimeType) ? (
                                // Fetched only when this preview opens; the server sends safe image types inline and nothing else.
                                <img
                                    src={downloadUrl(preview, true)}
                                    alt={preview.filename}
                                    referrerPolicy="no-referrer"
                                    className="bg-attachment max-h-80 w-full rounded-[12px] object-contain"
                                />
                            ) : (
                                <div className="bg-attachment text-ink-muted flex h-40 flex-col items-center justify-center gap-2 rounded-[12px] text-center text-xs">
                                    {(() => {
                                        const Icon = iconFor(preview.mimeType);
                                        return <Icon size={36} strokeWidth={1.3} className="text-acc-violet" aria-hidden="true" />;
                                    })()}
                                    {isDemo ? 'Demo attachment: there is no file behind this preview.' : 'Preview not available for this file type.'}
                                </div>
                            )}
                            {downloadUrl ? (
                                <>
                                    <Button asChild>
                                        <a href={downloadUrl(preview)} download={preview.filename} rel="noopener noreferrer">
                                            Download
                                        </a>
                                    </Button>
                                    <p className="text-ink-muted text-[10px] leading-4">
                                        Downloaded straight from Gmail and not kept by this app. Open files only from senders you trust.
                                    </p>
                                </>
                            ) : (
                                <Button disabled title={isDemo ? 'Demo attachments have no file content' : undefined}>
                                    Download
                                </Button>
                            )}
                        </>
                    )}
                </DialogContent>
            </Dialog>
        </>
    );
}
